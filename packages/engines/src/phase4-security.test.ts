import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EgressPolicy } from '@qa/discovery';
import { createFixtureServer } from '@qa/fixture-site';
import { exportSecuritySarif, type SarifLog } from '../../reporting/dist/index.js';
import {
  PASSIVE_BASELINE_LIMITATION,
  detectSecurityTools,
  runActiveOrRepoSecurityScan,
  runPassiveSecurityBaseline,
} from './security-scanner.js';

describe('@qa/engines Phase 4 security scanner & SARIF reporting', () => {
  const fixture = createFixtureServer();
  let baseUrl = '';
  let egressPolicy: EgressPolicy;

  beforeAll(async () => {
    const started = await fixture.start(0);
    baseUrl = started.url;
    const origin = new URL(baseUrl).origin;
    egressPolicy = {
      allowedOrigins: [origin],
      allowPrivateTargets: true,
      allowedLocalOrigins: [origin],
    };
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it('detectSecurityTools checks all 6 security tools without fabricating availability', async () => {
    const tools = await detectSecurityTools(2000);
    const names = tools.map((t) => t.tool);
    expect(names).toEqual(['zap', 'nuclei', 'trivy', 'gitleaks', 'semgrep', 'testssl.sh']);
    for (const t of tools) {
      expect(typeof t.available).toBe('boolean');
      expect(t.installPrerequisite.length).toBeGreaterThan(10);
      if (!t.available) {
        expect(t.version).toBeNull();
        expect(t.reason).toBeTruthy();
      }
    }
  });

  it('runPassiveSecurityBaseline detects HTTP and missing security headers against @qa/fixture-site', async () => {
    const result = await runPassiveSecurityBaseline(`${baseUrl}/`, egressPolicy);
    expect(result.status).toBe('completed');
    expect(result.statusCode).toBe(200);
    expect(result.limitation).toBe(PASSIVE_BASELINE_LIMITATION);

    const ruleIds = result.findings.map((f) => f.ruleId);
    expect(ruleIds).toContain('passive-insecure-http');
    expect(ruleIds).toContain('passive-missing-hsts');
    expect(ruleIds).toContain('passive-missing-csp');
    expect(ruleIds).toContain('passive-missing-x-content-type-options');
    expect(ruleIds).toContain('passive-missing-clickjacking-protection');
    expect(ruleIds).toContain('passive-missing-referrer-policy');

    for (const f of result.findings) {
      expect(f.confidence).toBe('scanner_observation');
      expect(f.limitation).toBe(PASSIVE_BASELINE_LIMITATION);
      expect(f.cweId).toMatch(/^CWE-\d+$/);
    }
  });

  it('runPassiveSecurityBaseline detects insecure Set-Cookie, wildcard CORS, and Server/X-Powered-By disclosure', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/plain',
        'Set-Cookie': ['session=supersecret123; Path=/'],
        'Access-Control-Allow-Origin': '*',
        Server: 'nginx/1.24.0',
        'X-Powered-By': 'Express',
      });
      res.end('ok');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      server.close();
      throw new Error('Failed to bind test HTTP server');
    }
    const testUrl = `http://127.0.0.1:${addr.port}/`;
    const testOrigin = new URL(testUrl).origin;
    const testPolicy: EgressPolicy = {
      allowedOrigins: [testOrigin],
      allowPrivateTargets: true,
      allowedLocalOrigins: [testOrigin],
    };

    try {
      const result = await runPassiveSecurityBaseline(testUrl, testPolicy);
      expect(result.status).toBe('completed');

      const byRule = new Map(result.findings.map((f) => [f.ruleId, f]));
      expect(byRule.get('passive-insecure-cookie')?.cweId).toBe('CWE-614');
      // Must never leak raw cookie secret value
      expect(byRule.get('passive-insecure-cookie')?.evidence).not.toContain('supersecret123');
      expect(byRule.get('passive-wildcard-cors')?.cweId).toBe('CWE-942');
      expect(byRule.get('passive-server-version-disclosure')?.cweId).toBe('CWE-200');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('runActiveOrRepoSecurityScan blocks dynamic_active by default and reports unavailable when CLI is absent', async () => {
    const blocked = await runActiveOrRepoSecurityScan('dynamic_active', {
      targetUrl: `${baseUrl}/`,
      egressPolicy,
    });
    expect(blocked.status).toBe('blocked_unauthorized');
    expect(blocked.reason).toContain('allowActiveSecurity === true');

    const blockedFalse = await runActiveOrRepoSecurityScan('dynamic_active', {
      targetUrl: `${baseUrl}/`,
      egressPolicy,
      allowActiveSecurity: false,
    });
    expect(blockedFalse.status).toBe('blocked_unauthorized');

    const tools = await detectSecurityTools(2000);
    const unavailableTool = tools.find((t) => !t.available && (t.tool === 'nuclei' || t.tool === 'zap'));
    if (unavailableTool) {
      const res = await runActiveOrRepoSecurityScan('dynamic_active', {
        targetUrl: `${baseUrl}/`,
        egressPolicy,
        allowActiveSecurity: true,
        tool: unavailableTool.tool,
      });
      expect(res.status).toBe('unavailable');
      expect(res.installPrerequisite).toBe(unavailableTool.installPrerequisite);
    }
  });

  it('exportSecuritySarif produces valid SARIF v2.1.0 JSON from passive baseline findings', async () => {
    const baseline = await runPassiveSecurityBaseline(`${baseUrl}/?token=secret999`, egressPolicy);
    const sarifJson = exportSecuritySarif(
      {
        toolName: 'qa-platform-security-passive',
        toolVersion: '1.0.0',
        startedAt: baseline.checkedAt,
        executionSuccessful: true,
      },
      baseline.findings,
    );

    const parsed = JSON.parse(sarifJson) as SarifLog;
    expect(parsed.version).toBe('2.1.0');
    expect(parsed.$schema).toContain('sarif-schema-2.1.0.json');
    expect(parsed.runs).toHaveLength(1);

    const run = parsed.runs[0]!;
    expect(run.tool.driver.name).toBe('qa-platform-security-passive');
    expect(run.tool.driver.rules.length).toBeGreaterThan(0);
    expect(run.results.length).toBe(baseline.findings.length);

    for (const r of run.results) {
      expect(r.ruleId).toBeTruthy();
      expect(['error', 'warning', 'note']).toContain(r.level);
      expect(r.message.text.length).toBeGreaterThan(0);
      expect(r.locations.length).toBeGreaterThan(0);
      expect(r.properties.cweId).toMatch(/^CWE-\d+$/);
    }

    // Secret query parameter must be redacted in SARIF output
    expect(sarifJson).not.toContain('secret999');
  });
});
