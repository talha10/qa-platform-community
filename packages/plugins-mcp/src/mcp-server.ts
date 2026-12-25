import { z } from 'zod';
import { type Role } from '@qa/contracts';
import { type Pool, withTenantTx } from '@qa/db';
import { redactText, redactUrl } from '@qa/evidence';

export interface McpAuthContext {
  orgId: string;
  userId: string | null;
  role?: Role;
  readOnly: boolean;
  allowedTools?: string[];
}

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcSuccessResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result: unknown;
}

export interface JsonRpcErrorResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

export const MCP_TOOL_NAMES = [
  'list_projects',
  'list_findings',
  'get_finding',
  'get_run_summary',
  'get_sanitized_evidence',
  'preview_retest',
  'request_approved_retest',
] as const;

export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

export interface McpToolDefinition {
  name: McpToolName;
  description: string;
  readOnly: boolean;
  inputSchema: Record<string, unknown>;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
  };
}

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'list_projects',
    description: 'List QA Platform projects scoped to the authenticated organization.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'list_findings',
    description: 'List QA findings scoped to the authenticated organization.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', format: 'uuid' },
        lifecycle: { type: 'string' },
        severity: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'get_finding',
    description: 'Get details of a specific finding in the authenticated organization.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      required: ['findingId'],
      properties: {
        findingId: { type: 'string', format: 'uuid' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'get_run_summary',
    description: 'Get run status and coverage summary scoped to the authenticated organization.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      required: ['runId'],
      properties: {
        runId: { type: 'string', format: 'uuid' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'get_sanitized_evidence',
    description: 'Get redacted artifact metadata for a run or artifact in the authenticated organization.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', format: 'uuid' },
        artifactId: { type: 'string', format: 'uuid' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'preview_retest',
    description: 'Preview retest eligibility and sanitized recipe for a finding without mutating state.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      required: ['findingId'],
      properties: {
        findingId: { type: 'string', format: 'uuid' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'request_approved_retest',
    description: 'Request an approved retest for a finding. Requires readOnly=false and explicit approval.',
    readOnly: false,
    inputSchema: {
      type: 'object',
      required: ['findingId', 'approved'],
      properties: {
        findingId: { type: 'string', format: 'uuid' },
        approved: { type: 'boolean' },
        reason: { type: 'string', maxLength: 500 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
] as const;

const TOOL_BY_NAME = new Map<string, McpToolDefinition>(MCP_TOOLS.map((t) => [t.name, t]));

const UuidSchema = z.string().uuid();

const JsonRpcRequestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});

const ListProjectsArgsSchema = z.object({
  limit: z.number().int().min(1).max(100).default(25),
});

const ListFindingsArgsSchema = z.object({
  projectId: z.string().uuid().optional(),
  lifecycle: z.string().min(1).max(64).optional(),
  severity: z.string().min(1).max(32).optional(),
  limit: z.number().int().min(1).max(100).default(25),
});

const FindingIdArgsSchema = z.object({
  findingId: z.string().uuid(),
});

const RunIdArgsSchema = z.object({
  runId: z.string().uuid(),
});

const SanitizedEvidenceArgsSchema = z
  .object({
    runId: z.string().uuid().optional(),
    artifactId: z.string().uuid().optional(),
    limit: z.number().int().min(1).max(100).default(25),
  })
  .refine((v) => v.runId !== undefined || v.artifactId !== undefined, {
    message: 'Either runId or artifactId is required',
  });

const RequestApprovedRetestArgsSchema = z.object({
  findingId: z.string().uuid(),
  approved: z.boolean(),
  reason: z.string().max(500).optional(),
});

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcErrorResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: data !== undefined ? { code, message, data } : { code, message },
  };
}

function rpcSuccess(id: string | number | null, result: unknown): JsonRpcSuccessResponse {
  return {
    jsonrpc: '2.0',
    id,
    result,
  };
}

function sanitizeJsonValue(value: unknown): unknown {
  if (typeof value === 'string') {
    const withRedactedUrls = value.replace(/https?:\/\/[^\s"'<>]+/gi, (m) => redactUrl(m));
    return redactText(withRedactedUrls);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonValue(item));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const lower = k.toLowerCase();
      if (
        lower.includes('secret') ||
        lower.includes('password') ||
        lower.includes('token') ||
        lower === 'authorization' ||
        lower === 'cookie'
      ) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeJsonValue(v);
      }
    }
    return out;
  }
  return value;
}

function toolTextResult(payload: unknown): { content: Array<{ type: 'text'; text: string }>; structuredContent: unknown } {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

export async function handleMcpJsonRpc(
  pool: Pool,
  authContext: McpAuthContext,
  reqBody: unknown,
): Promise<JsonRpcResponse> {
  const rawId =
    reqBody !== null &&
    typeof reqBody === 'object' &&
    'id' in reqBody &&
    (typeof reqBody.id === 'string' || typeof reqBody.id === 'number' || reqBody.id === null)
      ? reqBody.id
      : null;

  const parsedReq = JsonRpcRequestSchema.safeParse(reqBody);
  if (!parsedReq.success) {
    return rpcError(rawId, -32600, 'Invalid Request', parsedReq.error.issues);
  }

  const req = parsedReq.data;
  const id = req.id ?? null;

  if (!UuidSchema.safeParse(authContext.orgId).success) {
    return rpcError(id, -32001, 'Unauthorized: valid tenant orgId is required');
  }

  if (req.method === 'initialize') {
    return rpcSuccess(id, {
      protocolVersion: '2024-11-05',
      serverInfo: {
        name: 'qa-platform-mcp',
        version: '0.1.0',
      },
      capabilities: {
        tools: {
          listChanged: false,
        },
      },
    });
  }

  if (req.method === 'tools/list') {
    const allowedSet =
      authContext.allowedTools && authContext.allowedTools.length > 0
        ? new Set(authContext.allowedTools)
        : null;

    const tools = MCP_TOOLS.filter((tool) => {
      if (authContext.readOnly && !tool.readOnly) return false;
      if (allowedSet && !allowedSet.has(tool.name)) return false;
      return true;
    }).map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: tool.annotations,
    }));

    return rpcSuccess(id, { tools });
  }

  if (req.method !== 'tools/call') {
    return rpcError(id, -32601, `Method not found: ${req.method}`);
  }

  const params = req.params ?? {};
  const toolName = typeof params.name === 'string' ? params.name : '';
  const toolArgs =
    params.arguments !== undefined && params.arguments !== null && typeof params.arguments === 'object'
      ? params.arguments
      : {};

  const toolDef = TOOL_BY_NAME.get(toolName);
  if (!toolDef) {
    return rpcError(id, -32602, `Unknown tool: ${toolName}`);
  }

  if (authContext.allowedTools && authContext.allowedTools.length > 0) {
    if (!authContext.allowedTools.includes(toolDef.name)) {
      return rpcError(id, -32003, `Tool "${toolDef.name}" is not in allowedTools`, {
        reason: 'tool_not_allowed',
        tool: toolDef.name,
      });
    }
  }

  if (authContext.readOnly && !toolDef.readOnly) {
    return rpcError(
      id,
      -32003,
      `Forbidden: mutation tool "${toolDef.name}" is denied under readOnly policy`,
      {
        reason: 'read_only_policy_denied',
        tool: toolDef.name,
      },
    );
  }

  if (toolDef.name === 'request_approved_retest' && authContext.role === 'viewer') {
    return rpcError(id, -32003, 'Forbidden: viewer role cannot request retests', {
      reason: 'insufficient_role',
      tool: toolDef.name,
    });
  }

  switch (toolDef.name) {
    case 'list_projects': {
      const parsedArgs = ListProjectsArgsSchema.safeParse(toolArgs);
      if (!parsedArgs.success) {
        return rpcError(id, -32602, 'Invalid params', parsedArgs.error.issues);
      }
      const rows = await withTenantTx(pool, authContext.orgId, authContext.userId, async (client) => {
        const res = await client.query(
          `SELECT id, name, type, description, tags, created_at
           FROM projects
           WHERE org_id = $1
           ORDER BY created_at DESC
           LIMIT $2`,
          [authContext.orgId, parsedArgs.data.limit],
        );
        return res.rows;
      });
      return rpcSuccess(id, toolTextResult({ orgId: authContext.orgId, projects: rows }));
    }

    case 'list_findings': {
      const parsedArgs = ListFindingsArgsSchema.safeParse(toolArgs);
      if (!parsedArgs.success) {
        return rpcError(id, -32602, 'Invalid params', parsedArgs.error.issues);
      }
      const { projectId, lifecycle, severity, limit } = parsedArgs.data;
      const rows = await withTenantTx(pool, authContext.orgId, authContext.userId, async (client) => {
        const conditions: string[] = ['org_id = $1'];
        const values: unknown[] = [authContext.orgId];
        if (projectId) {
          values.push(projectId);
          conditions.push(`project_id = $${values.length}`);
        }
        if (lifecycle) {
          values.push(lifecycle);
          conditions.push(`lifecycle = $${values.length}`);
        }
        if (severity) {
          values.push(severity);
          conditions.push(`severity = $${values.length}`);
        }
        values.push(limit);
        const sql = `SELECT id, project_id, environment_id, rule_id, category, severity, confidence, lifecycle, title, affected_urls, reproduction_count, created_at, updated_at
                     FROM findings
                     WHERE ${conditions.join(' AND ')}
                     ORDER BY created_at DESC
                     LIMIT $${values.length}`;
        const res = await client.query(sql, values);
        return res.rows.map((r) => sanitizeJsonValue(r));
      });
      return rpcSuccess(id, toolTextResult({ orgId: authContext.orgId, findings: rows }));
    }

    case 'get_finding': {
      const parsedArgs = FindingIdArgsSchema.safeParse(toolArgs);
      if (!parsedArgs.success) {
        return rpcError(id, -32602, 'Invalid params', parsedArgs.error.issues);
      }
      const finding = await withTenantTx(pool, authContext.orgId, authContext.userId, async (client) => {
        const res = await client.query(
          `SELECT id, project_id, environment_id, fingerprint, rule_id, category, severity, confidence, lifecycle, title, description, remediation, tool_reference, affected_urls, reproduction_count, first_seen_run_id, last_seen_run_id, created_at, updated_at
           FROM findings
           WHERE org_id = $1 AND id = $2`,
          [authContext.orgId, parsedArgs.data.findingId],
        );
        return res.rows[0] ? sanitizeJsonValue(res.rows[0]) : null;
      });
      if (!finding) {
        return rpcError(id, -32004, 'Finding not found in organization scope');
      }
      return rpcSuccess(id, toolTextResult({ orgId: authContext.orgId, finding }));
    }

    case 'get_run_summary': {
      const parsedArgs = RunIdArgsSchema.safeParse(toolArgs);
      if (!parsedArgs.success) {
        return rpcError(id, -32602, 'Invalid params', parsedArgs.error.issues);
      }
      const run = await withTenantTx(pool, authContext.orgId, authContext.userId, async (client) => {
        const res = await client.query(
          `SELECT id, project_id, environment_id, status, is_retest, coverage_summary, error_summary, started_at, ended_at, created_at
           FROM runs
           WHERE org_id = $1 AND id = $2`,
          [authContext.orgId, parsedArgs.data.runId],
        );
        return res.rows[0] ? sanitizeJsonValue(res.rows[0]) : null;
      });
      if (!run) {
        return rpcError(id, -32004, 'Run not found in organization scope');
      }
      return rpcSuccess(id, toolTextResult({ orgId: authContext.orgId, run }));
    }

    case 'get_sanitized_evidence': {
      const parsedArgs = SanitizedEvidenceArgsSchema.safeParse(toolArgs);
      if (!parsedArgs.success) {
        return rpcError(id, -32602, 'Invalid params', parsedArgs.error.issues);
      }
      const { runId, artifactId, limit } = parsedArgs.data;
      const artifacts = await withTenantTx(pool, authContext.orgId, authContext.userId, async (client) => {
        const conditions = ['org_id = $1', 'redacted = true', '(expires_at IS NULL OR expires_at > now())'];
        const values: unknown[] = [authContext.orgId];
        if (runId) {
          values.push(runId);
          conditions.push(`run_id = $${values.length}`);
        }
        if (artifactId) {
          values.push(artifactId);
          conditions.push(`id = $${values.length}`);
        }
        values.push(limit);
        const res = await client.query(
          `SELECT id, run_id, job_id, kind, sha256, mime_type, byte_size, redacted, created_at
           FROM artifacts
           WHERE ${conditions.join(' AND ')}
           ORDER BY created_at DESC
           LIMIT $${values.length}`,
          values,
        );
        return res.rows.map((row) => ({
          ...(sanitizeJsonValue(row) as Record<string, unknown>),
          sanitized: true,
        }));
      });
      return rpcSuccess(id, toolTextResult({ orgId: authContext.orgId, artifacts }));
    }

    case 'preview_retest': {
      const parsedArgs = FindingIdArgsSchema.safeParse(toolArgs);
      if (!parsedArgs.success) {
        return rpcError(id, -32602, 'Invalid params', parsedArgs.error.issues);
      }
      const preview = await withTenantTx(pool, authContext.orgId, authContext.userId, async (client) => {
        const res = await client.query(
          `SELECT id, lifecycle, title, affected_urls, retest_recipe
           FROM findings
           WHERE org_id = $1 AND id = $2`,
          [authContext.orgId, parsedArgs.data.findingId],
        );
        const row = res.rows[0] as
          | {
              id: string;
              lifecycle: string;
              title: string;
              affected_urls: unknown;
              retest_recipe: unknown;
            }
          | undefined;
        if (!row) return null;
        const eligibleLifecycles = new Set([
          'verified_open',
          'ready_for_retest',
          'reopened',
          'inconclusive',
        ]);
        return {
          findingId: row.id,
          lifecycle: row.lifecycle,
          title: redactText(row.title),
          eligible: eligibleLifecycles.has(row.lifecycle),
          affectedUrls: sanitizeJsonValue(row.affected_urls),
          retestRecipe: sanitizeJsonValue(row.retest_recipe),
        };
      });
      if (!preview) {
        return rpcError(id, -32004, 'Finding not found in organization scope');
      }
      return rpcSuccess(id, toolTextResult({ orgId: authContext.orgId, preview }));
    }

    case 'request_approved_retest': {
      const parsedArgs = RequestApprovedRetestArgsSchema.safeParse(toolArgs);
      if (!parsedArgs.success) {
        return rpcError(id, -32602, 'Invalid params', parsedArgs.error.issues);
      }
      if (!parsedArgs.data.approved) {
        return rpcError(id, -32003, 'Explicit approval (approved: true) is required to request a retest', {
          reason: 'approval_required',
        });
      }

      const result = await withTenantTx(pool, authContext.orgId, authContext.userId, async (client) => {
        const existing = await client.query(
          `SELECT id, lifecycle FROM findings WHERE org_id = $1 AND id = $2`,
          [authContext.orgId, parsedArgs.data.findingId],
        );
        const finding = existing.rows[0] as { id: string; lifecycle: string } | undefined;
        if (!finding) {
          return null;
        }

        await client.query(
          `INSERT INTO audit_events (org_id, actor_id, action, resource_type, resource_id, metadata)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
          [
            authContext.orgId,
            authContext.userId,
            'mcp.request_approved_retest',
            'finding',
            finding.id,
            JSON.stringify({
              approved: true,
              reason: redactText(parsedArgs.data.reason ?? ''),
              previousLifecycle: finding.lifecycle,
            }),
          ],
        );

        return {
          status: 'requested',
          findingId: finding.id,
          orgId: authContext.orgId,
          previousLifecycle: finding.lifecycle,
        };
      });

      if (!result) {
        return rpcError(id, -32004, 'Finding not found in organization scope');
      }
      return rpcSuccess(id, toolTextResult(result));
    }
  }
}
