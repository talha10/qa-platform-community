import { createPool, type Pool } from '@qa/db';
import { redactText } from '@qa/evidence';

const FORBIDDEN_SQL_KEYWORDS = [
  'INSERT',
  'UPDATE',
  'DELETE',
  'DROP',
  'ALTER',
  'TRUNCATE',
  'CREATE',
  'GRANT',
  'REVOKE',
  'COPY',
  'CALL',
  'DO',
  'PG_SLEEP',
  'MERGE',
  'EXECUTE',
  'VACUUM',
  'LOCK',
  'PG_READ_FILE',
  'PG_READ_BINARY_FILE',
  'PG_LS_DIR',
  'PG_STAT_FILE',
  'PG_TERMINATE_BACKEND',
  'PG_CANCEL_BACKEND',
  'PG_RELOAD_CONF',
  'SET_CONFIG',
  'DBLINK',
  'LO_IMPORT',
  'LO_EXPORT',
] as const;

const FORBIDDEN_KEYWORD_RE = new RegExp(
  `\\b(${FORBIDDEN_SQL_KEYWORDS.join('|')})\\b`,
  'i',
);

const SENSITIVE_COLUMN_RE = /(password|secret|token|api_?key|encrypted|hash|salt|ssn|credit_card)/i;

export interface ValidateReadOnlySqlResult {
  ok: boolean;
  sql?: string;
  reason?: string;
}

export interface ReadOnlyDbAssertion {
  minRows?: number;
  maxRows?: number;
  exactRows?: number;
}

export interface ExecuteReadOnlyDbCheckOptions {
  maxRowsLimit?: number;
  statementTimeoutMs?: number;
  sampleLimit?: number;
}

export interface ExecuteReadOnlyDbCheckResult {
  status: 'passed' | 'failed' | 'error' | 'blocked';
  rowCount: number | null;
  sanitizedSample: Array<Record<string, unknown>>;
  durationMs: number;
  errorMessage: string | null;
}

function stripSingleQuotedLiterals(sql: string): string {
  // Replace '...' (including escaped '') with empty string literal ''
  return sql.replace(/'(?:[^']|'')*'/g, "''");
}

export function validateReadOnlySql(sql: string): ValidateReadOnlySqlResult {
  if (typeof sql !== 'string' || !sql.trim()) {
    return { ok: false, reason: 'SQL query is empty' };
  }

  const trimmed = sql.trim();

  // Reject SQL comments that could hide writes or bypass checks
  if (/--/.test(trimmed) || /\/\*/.test(trimmed) || /\*\//.test(trimmed)) {
    return { ok: false, reason: 'SQL comments (-- or /* */) are not permitted in read-only checks' };
  }

  const withoutLiterals = stripSingleQuotedLiterals(trimmed);

  // Allow at most a single trailing semicolon; reject any other semicolons (multi-statements)
  const withoutTrailingSemi = withoutLiterals.replace(/;\s*$/, '');
  if (withoutTrailingSemi.includes(';')) {
    return { ok: false, reason: 'Multi-statement SQL (;) is not permitted' };
  }

  // Must start with SELECT or WITH
  if (!/^(SELECT|WITH)\b/i.test(withoutTrailingSemi)) {
    return { ok: false, reason: 'Only SELECT or WITH read-only queries are permitted' };
  }

  // Reject forbidden write/DDL/admin/sleep keywords
  const forbiddenMatch = FORBIDDEN_KEYWORD_RE.exec(withoutTrailingSemi);
  if (forbiddenMatch) {
    return {
      ok: false,
      reason: `Forbidden SQL keyword detected: ${forbiddenMatch[1]!.toUpperCase()}`,
    };
  }

  // Reject SELECT ... INTO which creates tables in PostgreSQL
  if (/\bSELECT\b[\s\S]*\bINTO\b/i.test(withoutTrailingSemi)) {
    return { ok: false, reason: 'SELECT ... INTO is not permitted in read-only checks' };
  }

  const normalizedSql = trimmed.replace(/;\s*$/, '').trim();
  return { ok: true, sql: normalizedSql };
}

function sanitizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (SENSITIVE_COLUMN_RE.test(key)) {
      out[key] = '[REDACTED]';
    } else if (typeof value === 'string') {
      out[key] = redactText(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function evaluateRowAssertion(
  rowCount: number,
  assertion: ReadOnlyDbAssertion,
): { passed: boolean; message: string | null } {
  if (assertion.exactRows !== undefined && rowCount !== assertion.exactRows) {
    return {
      passed: false,
      message: `Expected exactRows=${assertion.exactRows}, got ${rowCount}`,
    };
  }
  if (assertion.minRows !== undefined && rowCount < assertion.minRows) {
    return {
      passed: false,
      message: `Expected minRows=${assertion.minRows}, got ${rowCount}`,
    };
  }
  if (assertion.maxRows !== undefined && rowCount > assertion.maxRows) {
    return {
      passed: false,
      message: `Expected maxRows=${assertion.maxRows}, got ${rowCount}`,
    };
  }
  return { passed: true, message: null };
}

export async function executeReadOnlyDbCheck(
  poolOrDsn: Pool | string,
  sql: string,
  assertion: ReadOnlyDbAssertion,
  options?: ExecuteReadOnlyDbCheckOptions,
): Promise<ExecuteReadOnlyDbCheckResult> {
  const validation = validateReadOnlySql(sql);
  if (!validation.ok || !validation.sql) {
    return {
      status: 'blocked',
      rowCount: null,
      sanitizedSample: [],
      durationMs: 0,
      errorMessage: validation.reason ?? 'SQL validation failed',
    };
  }

  const maxRowsLimit = Math.max(1, Math.min(options?.maxRowsLimit ?? 1000, 10000));
  const statementTimeoutMs = Math.max(100, Math.min(options?.statementTimeoutMs ?? 5000, 30000));
  const sampleLimit = Math.max(1, Math.min(options?.sampleLimit ?? 20, 100));

  const ownsPool = typeof poolOrDsn === 'string';
  const pool = ownsPool ? createPool(poolOrDsn) : poolOrDsn;
  const startedAt = Date.now();

  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query(`SET LOCAL statement_timeout = '${statementTimeoutMs}ms'`);

      const boundedSql = `SELECT * FROM (${validation.sql}) AS _qa_ro_sub LIMIT ${maxRowsLimit + 1}`;
      const res = await client.query<Record<string, unknown>>(boundedSql);
      const durationMs = Date.now() - startedAt;

      if (res.rows.length > maxRowsLimit) {
        return {
          status: 'failed',
          rowCount: res.rows.length,
          sanitizedSample: res.rows.slice(0, sampleLimit).map(sanitizeRow),
          durationMs,
          errorMessage: `Query exceeded maxRowsLimit (${maxRowsLimit})`,
        };
      }

      const rowCount = res.rows.length;
      const evalResult = evaluateRowAssertion(rowCount, assertion);
      return {
        status: evalResult.passed ? 'passed' : 'failed',
        rowCount,
        sanitizedSample: res.rows.slice(0, sampleLimit).map(sanitizeRow),
        durationMs,
        errorMessage: evalResult.message,
      };
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      return {
        status: 'error',
        rowCount: null,
        sanitizedSample: [],
        durationMs,
        errorMessage: redactText(err instanceof Error ? err.message : String(err)),
      };
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  } catch (err) {
    return {
      status: 'error',
      rowCount: null,
      sanitizedSample: [],
      durationMs: Date.now() - startedAt,
      errorMessage: redactText(err instanceof Error ? err.message : String(err)),
    };
  } finally {
    if (ownsPool) {
      await pool.end().catch(() => undefined);
    }
  }
}
