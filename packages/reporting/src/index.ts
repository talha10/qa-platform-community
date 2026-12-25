import { redactText, redactUrl } from '@qa/evidence';

export {
  buildSecuritySarif,
  exportSecuritySarif,
  type SarifLog,
  type SarifScanMeta,
  type SarifSecurityFinding,
} from './sarif.js';

export interface RunReportFinding {
  id: string;
  ruleId: string;
  engineId?: string;
  category: string;
  severity: string;
  confidence: string;
  lifecycle: string;
  verificationStatus?: string;
  regressionStatus?: string;
  title: string;
  description: string;
  remediation: string;
  affectedUrls: string[];
  browserOrDevice?: string;
  environment?: string;
  preconditions?: string[];
  reproductionSteps?: string[];
  expectedResult?: string;
  actualResult?: string;
  evidenceRefs?: string[];
  relatedTestCase?: string;
  retestHistory?: Array<{ retestedAt: string; outcome: string; notes?: string }>;
  reproductionCount: number;
}

export interface RunReportData {
  runId: string;
  projectName: string;
  environmentName: string;
  baseUrl: string;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  scopeMode: string;
  modules: string[];
  coverage: {
    discovered: number;
    eligible: number;
    excluded: number;
    unreachable: number;
    pendingBudget: number;
    jobsTotal: number;
    jobsSucceeded: number;
    jobsFailed: number;
  };
  findings: RunReportFinding[];
  selection?: { mode: 'full' | 'view'; projectId: string; environmentId: string; pageId?: string; profileId?: string; browser?: string; device?: string };
  records?: RunReportRecord[];
  limitations: string[];
}

export interface RunReportRecord {
  type: 'page' | 'execution' | 'measurement' | 'evidence' | 'retest';
  label: string;
  value?: string | number | null;
  unit?: string;
  url?: string | null;
  profile?: string | null;
  engine?: string | null;
  source?: string | null;
  artifactId?: string | null;
}

export function reportDevice(profile: { id: string; name?: string; isMobile?: boolean }): 'desktop' | 'tablet' | 'mobile' {
  if (/tablet/i.test(`${profile.id} ${profile.name ?? ''}`)) return 'tablet';
  return profile.isMobile || /mobile|phone/i.test(`${profile.id} ${profile.name ?? ''}`) ? 'mobile' : 'desktop';
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function csvCell(str: string): string {
  const scrubbed = redactText(str);
  const safe = (/^\s*[=+@-]/.test(scrubbed) ? `'${scrubbed}` : scrubbed).replace(/"/g, '""');
  return `"${safe}"`;
}

export function sanitizeReportData(data: RunReportData): RunReportData {
  return {
    ...data,
    baseUrl: redactUrl(data.baseUrl),
    records: data.records?.map((row) => ({
      ...row, url: row.url ? redactUrl(row.url) : row.url, label: redactText(row.label),
      value: typeof row.value === 'string' ? redactText(row.value) : row.value,
      profile: row.profile ? redactText(row.profile) : row.profile,
      source: row.source ? redactText(row.source) : row.source,
    })),
    findings: data.findings.map((f) => ({
      ...f,
      title: redactText(f.title),
      description: redactText(f.description),
      remediation: redactText(f.remediation),
      affectedUrls: f.affectedUrls.map(redactUrl),
      preconditions: f.preconditions?.map(redactText),
      reproductionSteps: f.reproductionSteps?.map(redactText),
      expectedResult: f.expectedResult ? redactText(f.expectedResult) : undefined,
      actualResult: f.actualResult ? redactText(f.actualResult) : undefined,
      evidenceRefs: f.evidenceRefs?.map(redactText),
      retestHistory: f.retestHistory?.map((h) => ({
        ...h,
        notes: h.notes ? redactText(h.notes) : undefined,
      })),
    })),
  };
}

export function exportRunJson(data: RunReportData): string {
  return JSON.stringify(sanitizeReportData(data), null, 2);
}

export function exportRunCsv(data: RunReportData): string {
  const clean = sanitizeReportData(data);
  const header = ['Finding ID', 'Severity', 'Confidence', 'Lifecycle', 'Category', 'Rule ID', 'Title', 'Affected URLs', 'Occurrences', 'Remediation', 'Run ID', 'Run Status', 'Scope',
    'Export Selection', 'Record Type', 'Record Label', 'Value', 'Page URL', 'Browser Profile', 'Engine', 'Source', 'Evidence ID', 'Unit'].join(',');
  const provenance = [csvCell(clean.runId), csvCell(clean.status), csvCell(clean.scopeMode)];
  const selection = csvCell(selectionLabel(clean));
  const rows = clean.findings.map((f) =>
    [
      csvCell(f.id),
      csvCell(f.severity),
      csvCell(f.confidence),
      csvCell(f.lifecycle),
      csvCell(f.category),
      csvCell(f.ruleId),
      csvCell(f.title),
      csvCell(f.affectedUrls.join('; ')),
      String(f.reproductionCount),
      csvCell(f.remediation),
      ...provenance,
      selection, 'finding', '', '', '', csvCell(f.browserOrDevice ?? ''), csvCell(f.engineId ?? ''), '', csvCell(f.evidenceRefs?.join(' ') ?? ''), '',
    ].join(','),
  );
  const records = (clean.records ?? []).map((record) => [
    ...Array(10).fill(''), ...provenance, selection, csvCell(record.type), csvCell(record.label),
    csvCell(String(record.value ?? '')), csvCell(record.url ?? ''), csvCell(record.profile ?? ''),
    csvCell(record.engine ?? ''), csvCell(record.source ?? ''), csvCell(record.artifactId ?? ''), csvCell(record.unit ?? ''),
  ].join(','));
  return [header, ...(rows.length || records.length ? [...rows, ...records] : [[...Array(10).fill(''), ...provenance, selection, ...Array(9).fill('')].join(',')])].join('\n');
}

function selectionLabel(data: RunReportData): string {
  const scope = data.selection;
  if (!scope || scope.mode === 'full') return 'Full run';
  const conditions = [scope.pageId && `page ${scope.pageId}`, scope.profileId && `profile ${scope.profileId}`,
    scope.browser && `browser ${scope.browser}`, scope.device && `device ${scope.device}`].filter(Boolean);
  return `Filtered view${conditions.length ? ` · ${conditions.join(' · ')}` : ''}`;
}

function recordText(record: RunReportRecord): string {
  return [record.type, record.label, record.value, record.unit, record.url, record.profile, record.engine,
    record.source, record.artifactId && `evidence ${record.artifactId}`].filter((part) => part != null && part !== '').join(' · ');
}

function appendRecords(lines: string[], data: RunReportData) {
  if (data.records?.length) lines.push('', '## Execution, measurements and evidence', ...data.records.map((row) => `- ${escapeHtml(recordText(row))}`), '');
}

export function exportRunMarkdown(data: RunReportData): string {
  const clean = sanitizeReportData(data);
  const lines: string[] = [
    `# QA Platform Run Report — ${clean.projectName} (${clean.environmentName})`,
    '',
    `- **Run ID**: \`${clean.runId}\``,
    `- **Target**: ${clean.baseUrl}`,
    `- **Status**: \`${clean.status}\``,
    `- **Scope Mode**: \`${clean.scopeMode}\``,
    `- **Export Selection**: ${escapeHtml(selectionLabel(clean))}`,
    `- **Modules**: ${clean.modules.join(', ')}`,
    `- **Started**: ${clean.startedAt ?? 'N/A'} | **Ended**: ${clean.endedAt ?? 'N/A'}`,
    '',
    '## Coverage Summary',
    `- Discovered: ${clean.coverage.discovered}`,
    `- Eligible: ${clean.coverage.eligible}`,
    `- Excluded: ${clean.coverage.excluded}`,
    `- Unreachable / Error: ${clean.coverage.unreachable}`,
    `- Pending Budget: ${clean.coverage.pendingBudget}`,
    `- Jobs: ${clean.coverage.jobsSucceeded}/${clean.coverage.jobsTotal} succeeded (${clean.coverage.jobsFailed} failed)`,
    '',
    `## Findings (${clean.findings.length})`,
  ];

  if (clean.findings.length === 0) {
    lines.push('No findings recorded for executed checks.');
  } else {
    for (const f of clean.findings) {
      lines.push(
        `### [${f.severity.toUpperCase()}] ${f.title}`,
        `- **ID**: \`${f.id}\` | **Rule**: \`${f.ruleId}\` | **Lifecycle**: \`${f.lifecycle}\` | **Confidence**: \`${f.confidence}\``,
        `- **Affected URLs**: ${f.affectedUrls.join(', ')}`,
        `- **Browser profile and evidence**: ${escapeHtml([f.browserOrDevice, ...(f.evidenceRefs ?? [])].filter(Boolean).join(' · '))}`,
        `- **Description**: ${f.description}`,
        `- **Remediation**: ${f.remediation}`,
        '',
      );
    }
  }

  appendRecords(lines, clean);
  if (clean.limitations.length > 0) {
    lines.push('## Limitations & Notes');
    for (const l of clean.limitations) {
      lines.push(`- ${l}`);
    }
  }

  return lines.join('\n');
}

export function exportRunHtml(data: RunReportData): string {
  const clean = sanitizeReportData(data);
  const rows = clean.findings
    .map(
      (f) => `<tr>
        <td>${escapeHtml(f.severity)}</td>
        <td>${escapeHtml(f.category)}</td>
        <td><code>${escapeHtml(f.ruleId)}</code></td>
        <td><strong>${escapeHtml(f.title)}</strong><br/><small>${escapeHtml(f.description)}</small></td>
        <td>${escapeHtml(f.lifecycle)}</td>
        <td>${f.affectedUrls.map((u) => `<code>${escapeHtml(u)}</code>`).join('<br/>')}</td>
      </tr>`,
    )
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>QA Report - ${escapeHtml(clean.projectName)}</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 2rem; color: #111; }
    table { width: 100%; border-collapse: collapse; margin-top: 1rem; }
    th, td { border: 1px solid #ddd; padding: 0.5rem; text-align: left; vertical-align: top; }
    th { background: #f4f4f5; }
    .meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 0.75rem; background: #f8fafc; padding: 1rem; border: 1px solid #e2e8f0; border-radius: 6px; }
  </style>
</head>
<body>
  <h1>QA Platform Run Report: ${escapeHtml(clean.projectName)} (${escapeHtml(clean.environmentName)})</h1>
  <div class="meta">
    <div><strong>Run ID:</strong> ${escapeHtml(clean.runId)}</div>
    <div><strong>Status:</strong> ${escapeHtml(clean.status)}</div>
    <div><strong>Scope:</strong> ${escapeHtml(clean.scopeMode)}</div>
    <div><strong>Export Selection:</strong> ${escapeHtml(selectionLabel(clean))}</div>
    <div><strong>Eligible Pages:</strong> ${clean.coverage.eligible} / ${clean.coverage.discovered}</div>
    <div><strong>Jobs:</strong> ${clean.coverage.jobsSucceeded} / ${clean.coverage.jobsTotal}</div>
  </div>
  <h2>Findings (${clean.findings.length})</h2>
  <table>
    <thead><tr><th>Severity</th><th>Category</th><th>Rule</th><th>Title &amp; Details</th><th>Lifecycle</th><th>Affected URLs</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="6">No findings recorded.</td></tr>'}</tbody>
  </table>
  ${clean.records?.length ? `<h2>Execution, measurements and evidence</h2><ul>${clean.records.map((row) => `<li>${escapeHtml(recordText(row))}</li>`).join('')}</ul>` : ''}
</body>
</html>`;
}

/**
 * Generates an AI Coding Agent report optimized for Antigravity, Codex, and Claude.
 * Communicates confirmed issues, reproduction evidence, expected behavior, acceptance criteria,
 * and retest requirements without inventing source-code locations or root causes.
 */
export function exportAiCodingAgentReport(data: RunReportData): string {
  const clean = sanitizeReportData(data);
  const confirmed = clean.findings.filter((finding) => finding.confidence === 'confirmed');
  const lines: string[] = [
    `# AI Coding Agent QA Handoff — ${clean.projectName} (${clean.environmentName})`,
    '',
    '## Agent Instructions',
    '- Fix only the confirmed issues documented below using the observed reproduction evidence.',
    '- Do NOT invent source-code file paths, symbol names, or unverified root causes not present in this report.',
    '- After implementing fixes, re-run the targeted QA retest for each finding ID.',
    '',
    '## Run Context',
    `- Run ID: \`${clean.runId}\``,
    `- Base URL: ${clean.baseUrl}`,
    `- Scope: \`${clean.scopeMode}\` | Status: \`${clean.status}\``,
    `- Export selection: ${escapeHtml(selectionLabel(clean))}`,
    `- Coverage: ${clean.coverage.eligible} eligible / ${clean.coverage.discovered} discovered (${clean.coverage.unreachable} unreachable, ${clean.coverage.excluded} excluded, ${clean.coverage.pendingBudget} pending budget)`,
    '',
    `## Confirmed Issues & Acceptance Criteria (${confirmed.length})`,
  ];

  if (confirmed.length === 0) {
    lines.push('No confirmed issues require remediation in this run.');
  } else {
    for (const f of confirmed) {
      lines.push(
        `### ${f.id}: [${f.severity.toUpperCase()}] ${f.title}`,
        `- **Engine / Rule**: \`${f.engineId ?? 'qa-engine'}\` / \`${f.ruleId}\``,
        `- **Verification / Regression**: \`${f.verificationStatus ?? f.lifecycle}\` / \`${f.regressionStatus ?? 'open'}\` (Confidence: \`${f.confidence}\`)`,
        `- **Affected URLs / Screens**: ${f.affectedUrls.join(', ') || 'N/A'}`,
        `- **Browser / Device / Environment**: ${f.browserOrDevice ?? 'Default'} (${f.environment ?? clean.environmentName})`,
        `- **Observed Issue**: ${f.description}`,
      );
      if (f.preconditions && f.preconditions.length > 0) {
        lines.push(`- **Preconditions**: ${f.preconditions.join('; ')}`);
      }
      if (f.reproductionSteps && f.reproductionSteps.length > 0) {
        lines.push(`- **Reproduction Steps**: ${f.reproductionSteps.map((s, i) => `${i + 1}. ${s}`).join(' ')}`);
      }
      lines.push(
        `- **Expected Behavior**: ${f.expectedResult ?? f.remediation}`,
        `- **Actual Behavior**: ${f.actualResult ?? f.description}`,
        `- **Acceptance Criteria**: Issue \`${f.ruleId}\` no longer reproduces on affected URLs and passes targeted retest without regressing adjacent flows.`,
        `- **Retest Requirement**: Run targeted finding retest for \`${f.id}\` (${f.relatedTestCase ? `related test case: ${f.relatedTestCase}` : 'verify original evidence'}).`,
      );
      if (f.evidenceRefs && f.evidenceRefs.length > 0) {
        lines.push(`- **Evidence Artifacts**: ${f.evidenceRefs.join(', ')}`);
      }
      lines.push('');
    }
  }

  appendRecords(lines, clean);
  if (clean.limitations.length > 0) {
    lines.push('## Scope Limitations');
    for (const l of clean.limitations) {
      lines.push(`- ${l}`);
    }
  }

  return lines.join('\n');
}
export { assembleAuditMeasurements, summarizeLighthouse, type AuditResultRecord, type AuditArtifactRecord } from './audit-detail.js';
export { reportExecutionOutcome } from './execution-outcome.js';
