import { chromium } from 'playwright';
import type { TestAssertion, TestStep } from '@qa/contracts';
import { bindReadOnlySession, isDestructiveUrl, validateTargetUrl, verifyReadOnlySession, type AuthorizedReadOnlySession, type EgressPolicy } from '@qa/discovery';
import type { LocalEvidenceStore } from '@qa/evidence';

export interface StepExecutionResult {
  stepIndex: number;
  action: string;
  target: string;
  status: 'passed' | 'failed';
  error?: string;
  durationMs: number;
}

export interface TestCaseExecutionOutput {
  status: 'passed' | 'failed' | 'error';
  durationMs: number;
  stepResults: StepExecutionResult[];
  failedLocator?: { stepIndex: number; locator: string; pageHtmlSample?: string };
  errorMessage: string | null;
  evidenceIds: string[];
}

export async function executeFunctionalCase(params: {
  orgId: string;
  runId: string;
  baseUrl: string;
  steps: TestStep[];
  assertions: TestAssertion[];
  egressPolicy: EgressPolicy;
  evidenceStore: LocalEvidenceStore;
  readOnlySession?: AuthorizedReadOnlySession;
  timeoutMs?: number;
}): Promise<TestCaseExecutionOutput> {
  const start = Date.now();
  const stepResults: StepExecutionResult[] = [];
  const evidenceIds: string[] = [];
  const timeoutMs = params.timeoutMs ?? 15000;

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 },
      ...(params.readOnlySession && { javaScriptEnabled: Boolean(params.readOnlySession.inlineScriptSha256), serviceWorkers: 'block' }) });
    if (params.readOnlySession) {
      if (params.steps.some((step) => step.action !== 'goto') || !await verifyReadOnlySession(params.readOnlySession, params.egressPolicy)) {
        throw new Error('Protected navigation or session unavailable.');
      }
      await bindReadOnlySession(context, params.readOnlySession, params.egressPolicy, params.steps.length);
    } else await context.route('**/*', async (route) => {
      const reqUrl = route.request().url();
      if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) {
        await route.continue();
        return;
      }
      const check = await validateTargetUrl(reqUrl, params.egressPolicy);
      if (!check.ok) {
        await route.abort('blockedbyclient');
        return;
      }
      await route.continue();
    });

    const page = await context.newPage();

    let lastNavigationOk = false;
    for (let i = 0; i < params.steps.length; i++) {
      const step = params.steps[i]!;
      const stepStart = Date.now();
      try {
        if (step.action === 'goto') {
          const dest = new URL(step.target || '/', params.baseUrl);
          if (isDestructiveUrl(dest)) {
            throw new Error(`Blocked destructive navigation: ${dest.pathname}`);
          }
          const chk = await validateTargetUrl(dest.toString(), params.egressPolicy);
          if (!chk.ok) throw new Error(`Policy blocked: ${chk.reason}`);
          const response = await page.goto(dest.toString(), { waitUntil: 'domcontentloaded', timeout: timeoutMs });
          lastNavigationOk = response?.ok() ?? false;
          if (params.readOnlySession && (!response?.ok() || page.url() !== dest.href)) throw new Error('Approved protected page unavailable.');
        } else if (step.action === 'click') {
          await page.locator(step.target).first().click({ timeout: Math.min(timeoutMs, 5000) });
        } else if (step.action === 'fill') {
          await page.locator(step.target).first().fill(step.value, { timeout: Math.min(timeoutMs, 5000) });
        } else if (step.action === 'select') {
          await page.locator(step.target).first().selectOption(step.value, { timeout: Math.min(timeoutMs, 5000) });
        } else if (step.action === 'wait') {
          await page.waitForTimeout(Math.min(Number(step.value) || 500, 5000));
        } else if (step.action === 'screenshot') {
          const buf = await page.screenshot({ type: 'png' });
          const art = await params.evidenceStore.put({
            orgId: params.orgId,
            runId: params.runId,
            ext: 'png',
            mimeType: 'image/png',
            data: buf,
          });
          evidenceIds.push(art.id);
        }

        stepResults.push({
          stepIndex: i,
          action: step.action,
          target: step.target,
          status: 'passed',
          durationMs: Date.now() - stepStart,
        });
      } catch (err) {
        const msg = params.readOnlySession ? 'Protected navigation did not complete.' : (err as Error).message;
        stepResults.push({
          stepIndex: i,
          action: step.action,
          target: step.target,
          status: 'failed',
          error: msg.slice(0, 300),
          durationMs: Date.now() - stepStart,
        });
        const failShot = params.readOnlySession ? null : await page.screenshot({ type: 'png' }).catch(() => null);
        if (failShot) {
          const art = await params.evidenceStore.put({
            orgId: params.orgId,
            runId: params.runId,
            ext: 'png',
            mimeType: 'image/png',
            data: failShot,
          });
          evidenceIds.push(art.id);
        }
        const htmlSample = params.readOnlySession ? '' : await page.content().catch(() => '');
        return {
          status: 'failed',
          durationMs: Date.now() - start,
          stepResults,
          failedLocator: step.target ? { stepIndex: i, locator: step.target, pageHtmlSample: htmlSample } : undefined,
          errorMessage: msg.slice(0, 300),
          evidenceIds,
        };
      }
    }

    // Evaluate assertions
    for (const asrt of params.assertions) {
      if (asrt.type === 'status_ok' && !lastNavigationOk) {
        return { status: 'failed', durationMs: Date.now() - start, stepResults, errorMessage: 'The last navigation did not return a successful HTTP status.', evidenceIds };
      }
      if (asrt.type === 'url_contains') {
        if (!page.url().includes(asrt.expected)) {
          return {
            status: 'failed',
            durationMs: Date.now() - start,
            stepResults,
              errorMessage: params.readOnlySession ? 'Protected page URL did not match the assertion.' : `Assertion failed: URL "${page.url()}" does not contain "${asrt.expected}"`,
            evidenceIds,
          };
        }
      } else if (asrt.type === 'title_contains') {
        const title = await page.title();
        if (!title.includes(asrt.expected)) {
          return {
            status: 'failed',
            durationMs: Date.now() - start,
            stepResults,
            errorMessage: params.readOnlySession ? 'Protected page title did not match the assertion.' : `Assertion failed: Title "${title}" does not contain "${asrt.expected}"`,
            evidenceIds,
          };
        }
      } else if (asrt.type === 'text_visible') {
        const visible = await page.getByText(asrt.expected).first().isVisible().catch(() => false);
        if (!visible) {
          return {
            status: 'failed',
            durationMs: Date.now() - start,
            stepResults,
              errorMessage: params.readOnlySession ? 'Expected protected page text was not visible.' : `Assertion failed: Text "${asrt.expected}" not visible`,
            evidenceIds,
          };
        }
      } else if (asrt.type === 'element_visible') {
        const visible = await page.locator(asrt.target || asrt.expected).first().isVisible().catch(() => false);
        if (!visible) {
          return {
            status: 'failed',
            durationMs: Date.now() - start,
            stepResults,
              errorMessage: params.readOnlySession ? 'Expected protected page element was not visible.' : `Assertion failed: Element "${asrt.target || asrt.expected}" not visible`,
            evidenceIds,
          };
        }
      }
    }

    return {
      status: 'passed',
      durationMs: Date.now() - start,
      stepResults,
      errorMessage: null,
      evidenceIds,
    };
  } catch (err) {
    return {
      status: 'error',
      durationMs: Date.now() - start,
      stepResults,
      errorMessage: params.readOnlySession ? 'Protected functional execution could not verify the session or steps.' : (err as Error).message.slice(0, 300),
      evidenceIds,
    };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

export function generatePlaywrightSpec(params: {
  suiteName: string;
  caseTitle: string;
  baseUrl: string;
  steps: TestStep[];
  assertions: TestAssertion[];
}): string {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r/g, '\\r').replace(/\n/g, '\\n');
  const lines: string[] = [
    `import { test, expect } from '@playwright/test';`,
    ``,
    `test('${esc(params.suiteName)} — ${esc(params.caseTitle)}', async ({ page }) => {`,
  ];
  const assertsStatus = params.assertions.some((assertion) => assertion.type === 'status_ok');
  if (assertsStatus) lines.push(`  let lastNavigationOk = false;`);

  for (const s of params.steps) {
    if (s.action === 'goto') {
      const target = s.target.startsWith('http') ? s.target : `${params.baseUrl.replace(/\/$/, '')}${s.target.startsWith('/') ? '' : '/'}${s.target}`;
      const navigate = `await page.goto('${esc(target)}')`;
      lines.push(assertsStatus ? `  lastNavigationOk = (${navigate})?.ok() ?? false;` : `  ${navigate};`);
    } else if (s.action === 'click') {
      lines.push(`  await page.locator('${esc(s.target)}').first().click();`);
    } else if (s.action === 'fill') {
      lines.push(`  await page.locator('${esc(s.target)}').first().fill('${esc(s.value)}');`);
    } else if (s.action === 'select') {
      lines.push(`  await page.locator('${esc(s.target)}').first().selectOption('${esc(s.value)}');`);
    } else if (s.action === 'wait') {
      lines.push(`  await page.waitForTimeout(${Math.min(Number(s.value) || 500, 5000)});`);
    } else if (s.action === 'screenshot') {
      lines.push(`  await page.screenshot({ fullPage: false });`);
    }
  }

  for (const a of params.assertions) {
    if (a.type === 'status_ok') {
      lines.push(`  expect(lastNavigationOk).toBe(true);`);
    } else if (a.type === 'url_contains') {
      lines.push(`  expect(page.url()).toContain(${JSON.stringify(a.expected)});`);
    } else if (a.type === 'title_contains') {
      lines.push(`  expect(await page.title()).toContain(${JSON.stringify(a.expected)});`);
    } else if (a.type === 'text_visible') {
      lines.push(`  await expect(page.getByText('${esc(a.expected)}').first()).toBeVisible();`);
    } else if (a.type === 'element_visible') {
      lines.push(`  await expect(page.locator('${esc(a.target || a.expected)}').first()).toBeVisible();`);
    }
  }

  lines.push(`});`);
  return lines.join('\n');
}
