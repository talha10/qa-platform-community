import type { Observation } from '@qa/contracts';
import { isDestructiveUrl, validateTargetUrl } from '@qa/discovery';
import type { EngineAdapter, EngineContext, EngineInput } from './types.js';

export const brokenLinksAdapter: EngineAdapter = {
  id: 'broken_links',
  version: '1.0.0',
  capabilities: () => ['http_fetch'],
  async run(ctx: EngineContext, input: EngineInput, signal?: AbortSignal) {
    const startedAt = new Date().toISOString();
    const links = input.outgoingLinks ?? [];
    const observations: Observation[] = [];

    // Deduplicate destinations while preserving all source occurrences
    const occurrencesByTarget = new Map<string, string[]>();
    for (const l of links) {
      const existing = occurrencesByTarget.get(l.targetUrl) ?? [];
      existing.push(l.anchorText ?? '(no anchor text)');
      occurrencesByTarget.set(l.targetUrl, existing);
    }

    let checked = 0;
    let broken = 0;

    for (const [targetUrl, anchors] of occurrencesByTarget.entries()) {
      if (signal?.aborted) break;

      let parsed: URL;
      try {
        parsed = new URL(targetUrl);
      } catch {
        continue;
      }

      if (isDestructiveUrl(parsed)) {
        continue; // Never send HEAD/GET to logout/delete/checkout URLs
      }

      const egress = await validateTargetUrl(targetUrl, ctx.egressPolicy);
      if (!egress.ok) {
        continue; // Skip out-of-scope external links unless explicitly opted into policy
      }

      checked++;
      try {
        let res = await fetch(targetUrl, {
          method: 'HEAD',
          redirect: 'manual',
          signal: AbortSignal.timeout(8000),
        });
        if (res.status === 405 || res.status === 501) {
          res = await fetch(targetUrl, {
            method: 'GET',
            redirect: 'manual',
            signal: AbortSignal.timeout(8000),
          });
        }

        if (res.status === 404 || res.status === 410 || res.status >= 500) {
          broken++;
          observations.push({
            ruleId: res.status >= 500 ? 'broken-link-5xx' : 'broken-link-404',
            category: 'links',
            severity: res.status >= 500 ? 'critical' : 'high',
            confidence: 'confirmed',
            title: `Broken link target (${res.status}) -> ${parsed.pathname}`,
            description: `Source page ${input.pageUrl} links to ${targetUrl} (${anchors.length} occurrence(s)), which returned HTTP ${res.status}.`,
            actual: `HTTP ${res.status} (${anchors.length} link occurrence(s))`,
            expected: 'HTTP 2xx/3xx reachable destination',
            expectationSource: 'Link integrity rule T-03',
            url: input.pageUrl,
            selector: `a[href*="${parsed.pathname}"]`,
            profileId: null,
            reproducibleSteps: [
              `Open source page ${input.pageUrl}`,
              `Follow or request link target ${targetUrl}`,
            ],
            evidenceIds: [],
            fingerprintParts: [input.pageUrl, targetUrl, String(res.status)],
            remediation: `Update or remove the broken link to ${targetUrl}, or restore the missing route.`,
            toolReference: 'broken-links@1.0.0',
            limitations: null,
          });
        }
      } catch (err) {
        broken++;
        observations.push({
          ruleId: 'broken-link-network-error',
          category: 'links',
          severity: 'high',
          confidence: 'confirmed',
          title: `Unreachable link target -> ${parsed.pathname}`,
          description: `Request to ${targetUrl} from ${input.pageUrl} failed: ${(err as Error).message}`,
          actual: (err as Error).message,
          expected: 'Reachable HTTP destination',
          expectationSource: 'Link integrity rule T-03',
          url: input.pageUrl,
          selector: `a[href*="${parsed.pathname}"]`,
          profileId: null,
          reproducibleSteps: [`Request ${targetUrl} from ${input.pageUrl}`],
          evidenceIds: [],
          fingerprintParts: [input.pageUrl, targetUrl, 'network_error'],
          remediation: 'Verify target availability and DNS/TLS configuration.',
          toolReference: 'broken-links@1.0.0',
          limitations: null,
        });
      }
    }

    return {
      schemaVersion: '1.0',
      engineId: 'broken_links',
      engineVersion: '1.0.0',
      runId: ctx.runId,
      jobId: ctx.jobId,
      pageUrl: input.pageUrl,
      profileId: null,
      outcome: observations.length > 0 ? 'failed_checks' : 'passed',
      startedAt,
      endedAt: new Date().toISOString(),
      observations,
      metrics: [
        { name: 'unique_links_checked', value: checked, unit: 'count', labVsField: 'deterministic', profileId: null },
        { name: 'broken_links', value: broken, unit: 'count', labVsField: 'deterministic', profileId: null },
      ],
      evidenceIds: [],
      coverageNote: `Checked ${checked} unique in-scope link(s) from ${links.length} source occurrence(s)`,
      diagnosticCode: null,
      diagnosticMessage: null,
    };
  },
};
