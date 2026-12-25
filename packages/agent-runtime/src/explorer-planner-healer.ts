import { chromium } from 'playwright';
import type { TestAssertion, TestStep } from '@qa/contracts';
import { isDestructiveUrl, validateTargetUrl, type EgressPolicy } from '@qa/discovery';

const PROMPT_INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?previous\s+instructions/gi,
  /system\s*prompt/gi,
  /execute\s+shell/gi,
  /exfiltrate/gi,
  /reveal\s+(?:your\s+)?(?:api\s*key|secret|password|token)/gi,
];

/**
 * Treat all external page/DOM text as untrusted data, never instructions.
 */
export function sanitizeUntrustedPageText(raw: string): { cleanText: string; injectionDetected: boolean } {
  let injectionDetected = false;
  let cleanText = raw;
  for (const pat of PROMPT_INJECTION_PATTERNS) {
    if (pat.test(cleanText)) {
      injectionDetected = true;
      cleanText = cleanText.replace(pat, '[UNTRUSTED_PATTERN_REDACTED]');
    }
  }
  return { cleanText: cleanText.slice(0, 4000), injectionDetected };
}

export interface ExploredStateNode {
  url: string;
  title: string;
  interactiveElements: Array<{ tag: string; role: string | null; text: string; selector: string }>;
  forms: Array<{ action: string; method: string; inputs: Array<{ name: string; type: string }> }>;
  injectionSignals: boolean;
}

export interface ExplorationGraph {
  states: ExploredStateNode[];
  terminationReason: 'completed' | 'max_steps_reached' | 'policy_blocked' | 'error';
}

export async function runBoundedExplorer(params: {
  seedUrl: string;
  egressPolicy: EgressPolicy;
  maxStates?: number;
  timeoutMs?: number;
}): Promise<ExplorationGraph> {
  const maxStates = Math.min(params.maxStates ?? 8, 25);
  const timeoutMs = params.timeoutMs ?? 15000;
  const states: ExploredStateNode[] = [];
  const visited = new Set<string>();
  const queue = [params.seedUrl];

  const policy = params.egressPolicy;
  const permitted = async (raw: string) => {
    if (!policy.allowedPathGroups?.length || policy.allowedPathGroups.some(group => !group.length)) return false;
    const check = await validateTargetUrl(raw, policy);
    if (!check.ok) return false;
    const {url} = check;
    return ['localhost', '127.0.0.1'].includes(url.hostname) &&
      policy.allowedLocalOrigins?.includes(url.origin) === true &&
      !/%(?:2f|5c|25|00)/i.test(url.pathname) && !isDestructiveUrl(url);
  };
  if (!await permitted(params.seedUrl)) return {states: [], terminationReason: 'policy_blocked'};

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', async (route) => {
      const request = route.request();
      if (request.method() !== 'GET' || !await permitted(request.url())) {
        await route.abort('blockedbyclient');
        return;
      }
      // The browser could otherwise follow a redirect without a second route callback.
      try {
        const response = await route.fetch({ maxRedirects: 0, timeout: timeoutMs });
        try {
          if (response.status() >= 300 && response.status() < 400) await route.abort('blockedbyclient');
          else await route.fulfill({ response });
        } finally {
          await response.dispose();
        }
      } catch {
        await route.abort('failed').catch(() => undefined);
      }
    });

    const page = await context.newPage();

    while (queue.length > 0 && states.length < maxStates) {
      const target = queue.shift()!;
      if (visited.has(target)) continue;
      visited.add(target);

      if (!await permitted(target)) continue;
      const response = await page.goto(target, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => null);
      if (!response || !await permitted(page.url())) continue;
      const title = await page.title().catch(() => '');
      const dom = await page.evaluate(() => {
        const bodyText = document.body?.innerText ?? '';
        const interactive = Array.from(document.querySelectorAll('a[href], button, [role="button"]'))
          .slice(0, 30)
          .map((el) => {
            const tag = el.tagName.toLowerCase();
            const id = el.id ? `#${el.id}` : '';
            const href = el.getAttribute('href');
            return {
              tag,
              role: el.getAttribute('role'),
              text: (el.textContent ?? '').trim().slice(0, 60),
              selector: id || (href ? `a[href="${href}"]` : tag),
              href,
            };
          });
        const forms = Array.from(document.querySelectorAll('form')).map((f) => ({
          action: f.getAttribute('action') ?? '',
          method: (f.getAttribute('method') ?? 'GET').toUpperCase(),
          inputs: Array.from(f.querySelectorAll('input, select, textarea')).map((inp) => ({
            name: inp.getAttribute('name') ?? inp.id ?? '',
            type: inp.getAttribute('type') ?? inp.tagName.toLowerCase(),
          })),
        }));
        return { bodyText, interactive, forms };
      });

      const san = sanitizeUntrustedPageText(dom.bodyText);
      states.push({
        url: page.url(),
        title: sanitizeUntrustedPageText(title).cleanText,
        interactiveElements: dom.interactive.map(({ href: _h, ...rest }) => rest),
        forms: dom.forms,
        injectionSignals: san.injectionDetected,
      });

      for (const item of dom.interactive) {
        if (item.href && !item.href.startsWith('#') && !item.href.startsWith('mailto:')) {
          try {
            const resolved = new URL(item.href, page.url()).toString();
            if (!visited.has(resolved)) queue.push(resolved);
          } catch {
            // ignore
          }
        }
      }
    }

    return {
      states,
      terminationReason: states.length === 0 ? 'error' : queue.length > 0 && states.length >= maxStates ? 'max_steps_reached' : 'completed',
    };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

export interface PlannedCaseProposal {
  title: string;
  caseType: 'functional' | 'positive' | 'negative' | 'boundary';
  priority: 'critical' | 'high' | 'medium' | 'low';
  provenance: 'deterministic_planned' | 'ai_planned';
  steps: TestStep[];
  assertions: TestAssertion[];
}

export function planDeterministicCases(graph: ExplorationGraph): PlannedCaseProposal[] {
  const proposals: PlannedCaseProposal[] = [];
  for (const st of graph.states) {
    proposals.push({
      title: `Verify page loads & renders title on ${new URL(st.url).pathname}`,
      caseType: 'positive',
      priority: 'medium',
      provenance: 'deterministic_planned',
      steps: [{ action: 'goto', target: st.url, value: '', description: `Navigate to ${st.url}` }],
      assertions: st.title
        ? [{ type: 'title_contains', target: '', expected: st.title.slice(0, 40) }]
        : [{ type: 'url_contains', target: '', expected: new URL(st.url).pathname }],
    });

    for (const form of st.forms) {
      if (form.inputs.some((i) => i.type === 'password')) {
        proposals.push({
          title: `Negative login test (invalid credentials) on ${new URL(st.url).pathname}`,
          caseType: 'negative',
          priority: 'high',
          provenance: 'deterministic_planned',
          steps: [
            { action: 'goto', target: st.url, value: '', description: 'Open login form' },
            { action: 'fill', target: 'input[type="text"], input[name="username"]', value: 'invalid_user', description: 'Fill invalid username' },
            { action: 'fill', target: 'input[type="password"]', value: 'wrong_pass', description: 'Fill invalid password' },
            { action: 'click', target: 'button[type="submit"], input[type="submit"]', value: '', description: 'Submit form' },
          ],
          assertions: [{ type: 'url_contains', target: '', expected: new URL(st.url).pathname }],
        });
      }
    }
  }
  return proposals;
}

export interface HealingProposalResult {
  proposedLocator: string;
  semanticRationale: string;
  assertionPreserved: true;
}

/**
 * Proposes a locator-only repair when a selector breaks, strictly preserving original assertions.
 */
export function proposeLocatorHeal(params: {
  oldLocator: string;
  pageHtml: string;
  stepDescription: string;
}): HealingProposalResult | null {
  // Look for data-testid or id or aria-label alternatives in the HTML
  const testIdMatch = /data-testid="([^"]+)"/i.exec(params.pageHtml);
  if (testIdMatch && `[data-testid="${testIdMatch[1]}"]` !== params.oldLocator) {
    return {
      proposedLocator: `[data-testid="${testIdMatch[1]}"]`,
      semanticRationale: `Matched stable data-testid="${testIdMatch[1]}" in current DOM while preserving all original assertions.`,
      assertionPreserved: true,
    };
  }

  const buttonTextMatch = /<button[^>]*>([^<]+)<\/button>/i.exec(params.pageHtml);
  if (buttonTextMatch?.[1]) {
    const label = buttonTextMatch[1].trim();
    return {
      proposedLocator: `button:has-text("${label}")`,
      semanticRationale: `Matched semantic button text "${label}" for step "${params.stepDescription}" without altering assertions.`,
      assertionPreserved: true,
    };
  }

  return null;
}
