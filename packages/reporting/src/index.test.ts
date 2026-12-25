import { describe, expect, it } from 'vitest';
import {
  exportAiCodingAgentReport,
  exportRunCsv,
  exportRunHtml,
  exportRunJson,
  exportRunMarkdown,
  type RunReportData,
} from './index.js';

const sample: RunReportData = {
  runId: 'run-1',
  projectName: 'Test <script>alert(1)</script>',
  environmentName: 'local',
  baseUrl: 'http://127.0.0.1:13100/?token=secret123',
  status: 'partial',
  startedAt: '2026-12-14T10:00:00Z',
  endedAt: '2026-12-14T10:01:00Z',
  scopeMode: 'FULL_SITE',
  modules: ['html_seo', 'broken_links'],
  coverage: {
    discovered: 10,
    eligible: 8,
    excluded: 1,
    unreachable: 1,
    pendingBudget: 0,
    jobsTotal: 16,
    jobsSucceeded: 15,
    jobsFailed: 1,
  },
  findings: [
    {
      id: 'f-1',
      ruleId: 'broken-link-404',
      category: 'links',
      severity: 'high',
      confidence: 'confirmed',
      lifecycle: 'verified_open',
      title: 'Broken link /missing',
      description: 'Bearer secretTokenXYZ leaked in text',
      remediation: 'Fix link',
      affectedUrls: ['http://127.0.0.1:13100/?api_key=abc'],
      reproductionCount: 2,
    },
  ],
  limitations: ['Local lab only'],
};

describe('@qa/reporting', () => {
  it('escapes HTML and redacts secrets in JSON/CSV/MD/HTML exports', () => {
    const html = exportRunHtml(sample);
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('secret123');
    expect(html).not.toContain('secretTokenXYZ');

    expect(exportRunJson(sample)).not.toContain('secretTokenXYZ');
    expect(exportRunCsv(sample)).toContain('broken-link-404');
    expect(exportRunCsv(sample)).toContain('"run-1","partial","FULL_SITE"');
    expect(exportRunCsv({ ...sample, findings: [] })).toContain('"run-1","partial","FULL_SITE"');
    expect(exportRunMarkdown(sample)).toContain('## Coverage Summary');

    const agentReport = exportAiCodingAgentReport(sample);
    expect(agentReport).toContain('AI Coding Agent QA Handoff');
    expect(agentReport).toContain('Acceptance Criteria');
    expect(agentReport).toContain('Retest Requirement');
    expect(agentReport).not.toContain('secretTokenXYZ');
    expect(agentReport).not.toContain('secret123');
  });
});
