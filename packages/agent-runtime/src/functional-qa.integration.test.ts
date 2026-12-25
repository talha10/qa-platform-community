import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestAssertion, TestStep } from '@qa/contracts';
import type { EgressPolicy } from '@qa/discovery';
import { LocalEvidenceStore } from '@qa/evidence';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  executeFunctionalCase,
  planDeterministicCases,
  proposeLocatorHeal,
  runBoundedExplorer,
} from './index.js';

type OrderAppState = 'buggy' | 'fixed' | 'relocated' | 'regression';

describe('@qa/agent-runtime Phase 7C functional QA lifecycle qualification', () => {
  let server: http.Server;
  let baseUrl = '';
  let evidenceDir = '';
  let store: LocalEvidenceStore;
  let egressPolicy: EgressPolicy;
  let orderState: OrderAppState = 'buggy';

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');

      if (url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
  <head><title>Controlled QA Target Home</title></head>
  <body>
    <h1>QA Target Storefront</h1>
    <nav>
      <a href="/login">Sign In</a>
      <a href="/order">Order Checkout</a>
    </nav>
  </body>
</html>`);
        return;
      }

      if (url.pathname === '/login') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
  <head><title>Login - Controlled QA Target</title></head>
  <body>
    <h1>Sign In</h1>
    <form id="login-form" method="post" action="/login" onsubmit="return handleLogin(event)">
      <input id="username" name="username" type="text" placeholder="Username" />
      <input id="password" name="password" type="password" placeholder="Password" />
      <button id="login-submit" type="submit">Log in</button>
    </form>
    <div id="login-status"></div>
    <script>
      function handleLogin(e) {
        e.preventDefault();
        var u = document.getElementById('username').value;
        var p = document.getElementById('password').value;
        var status = document.getElementById('login-status');
        if (u === 'qa-user' && p === 'qa-pass-123') {
          status.textContent = 'Welcome, qa-user';
        } else {
          status.textContent = 'Invalid credentials';
        }
        return false;
      }
    </script>
  </body>
</html>`);
        return;
      }

      if (url.pathname === '/order') {
        const buttonHtml =
          orderState === 'relocated' || orderState === 'regression'
            ? '<button type="button" data-testid="submit-order" onclick="submitOrder()">Place Order</button>'
            : '<button id="submit-btn" type="button" onclick="submitOrder()">Place Order</button>';

        // Controlled defect modes:
        // - buggy: multiplies by 12.5 instead of 15 (2 * 12.5 = $25 instead of $30)
        // - fixed / relocated: correct calculation (2 * 15 = $30)
        // - regression: button exists & is clicked, but calculation regresses to $999
        const unitPriceExpr =
          orderState === 'buggy' ? '12.5' : orderState === 'regression' ? '499.5' : '15';

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
  <head><title>Order Checkout - Controlled QA Target</title></head>
  <body>
    <h1>Order Checkout</h1>
    <label for="qty">Quantity</label>
    <input id="qty" name="qty" type="text" value="1" />
    ${buttonHtml}
    <div id="order-result">Pending</div>
    <script>
      function submitOrder() {
        var qty = Number(document.getElementById('qty').value || '0');
        var total = qty * ${unitPriceExpr};
        document.getElementById('order-result').textContent = 'Total: $' + total;
      }
    </script>
  </body>
</html>`);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><head><title>Not Found</title></head><body>404</body></html>');
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    egressPolicy = {
      allowedOrigins: [baseUrl],
      allowPrivateTargets: true,
      allowedLocalOrigins: [baseUrl], allowedPathGroups: [['/']],
    };

    evidenceDir = await mkdtemp(join(tmpdir(), 'qa-func-7c-'));
    store = new LocalEvidenceStore(evidenceDir);
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await rm(evidenceDir, { recursive: true, force: true });
  });

  it('generates deterministic scenarios and executes positive & negative form validation', async () => {
    const graph = await runBoundedExplorer({
      seedUrl: `${baseUrl}/`,
      egressPolicy,
      maxStates: 6,
      timeoutMs: 8000,
    });
    expect(graph.states.length).toBeGreaterThanOrEqual(2);
    expect(graph.states.some((s) => s.url.endsWith('/login'))).toBe(true);

    const planned = planDeterministicCases(graph);
    expect(planned.length).toBeGreaterThan(0);
    expect(planned.every((c) => c.provenance === 'deterministic_planned')).toBe(true);
    expect(planned.some((c) => c.caseType === 'negative')).toBe(true);

    const positiveLogin = await executeFunctionalCase({
      orgId: 'org-7c',
      runId: 'run-pos-login',
      baseUrl,
      egressPolicy,
      evidenceStore: store,
      timeoutMs: 8000,
      steps: [
        { action: 'goto', target: '/login', value: '', description: 'Open login page' },
        { action: 'fill', target: '#username', value: 'qa-user', description: 'Enter valid username' },
        { action: 'fill', target: '#password', value: 'qa-pass-123', description: 'Enter valid password' },
        { action: 'click', target: '#login-submit', value: '', description: 'Submit login form' },
      ],
      assertions: [{ type: 'text_visible', target: '', expected: 'Welcome, qa-user' }],
    });
    expect(positiveLogin.status).toBe('passed');
    expect(positiveLogin.errorMessage).toBeNull();

    const negativeLogin = await executeFunctionalCase({
      orgId: 'org-7c',
      runId: 'run-neg-login',
      baseUrl,
      egressPolicy,
      evidenceStore: store,
      timeoutMs: 8000,
      steps: [
        { action: 'goto', target: '/login', value: '', description: 'Open login page' },
        { action: 'fill', target: '#username', value: 'wrong-user', description: 'Enter invalid username' },
        { action: 'fill', target: '#password', value: 'bad-pass', description: 'Enter invalid password' },
        { action: 'click', target: '#login-submit', value: '', description: 'Submit login form' },
      ],
      assertions: [{ type: 'text_visible', target: '', expected: 'Invalid credentials' }],
    });
    expect(negativeLogin.status).toBe('passed');
    expect(negativeLogin.errorMessage).toBeNull();
  }, 30000);

  it('detects controlled defect, passes targeted retest after fix, heals locator change, and blocks assertion weakening on regression', async () => {
    const originalSteps: TestStep[] = [
      { action: 'goto', target: '/order', value: '', description: 'Open order checkout' },
      { action: 'fill', target: '#qty', value: '2', description: 'Set order quantity to 2' },
      { action: 'click', target: '#submit-btn', value: '', description: 'Click place order button' },
    ];
    const originalAssertions: TestAssertion[] = [
      { type: 'title_contains', target: '', expected: 'Order Checkout' },
      { type: 'text_visible', target: '', expected: 'Total: $30' },
    ];

    // 1. Controlled defect detection (buggy calculation: $25 instead of $30)
    orderState = 'buggy';
    const buggyRun = await executeFunctionalCase({
      orgId: 'org-7c',
      runId: 'run-order-buggy',
      baseUrl,
      egressPolicy,
      evidenceStore: store,
      timeoutMs: 5000,
      steps: originalSteps,
      assertions: originalAssertions,
    });
    expect(buggyRun.status).toBe('failed');
    expect(buggyRun.failedLocator).toBeUndefined();
    expect(buggyRun.errorMessage).toContain('Assertion failed:');

    // 2. Fixed page -> targeted retest passes with exact same steps & assertions
    orderState = 'fixed';
    const fixedRetest = await executeFunctionalCase({
      orgId: 'org-7c',
      runId: 'run-order-fixed',
      baseUrl,
      egressPolicy,
      evidenceStore: store,
      timeoutMs: 5000,
      steps: originalSteps,
      assertions: originalAssertions,
    });
    expect(fixedRetest.status).toBe('passed');
    expect(fixedRetest.errorMessage).toBeNull();

    // 3. Intentional locator change (#submit-btn -> [data-testid="submit-order"])
    orderState = 'relocated';
    const brokenLocatorRun = await executeFunctionalCase({
      orgId: 'org-7c',
      runId: 'run-order-relocated',
      baseUrl,
      egressPolicy,
      evidenceStore: store,
      timeoutMs: 2000,
      steps: originalSteps,
      assertions: originalAssertions,
    });
    expect(brokenLocatorRun.status).toBe('failed');
    expect(brokenLocatorRun.failedLocator).toBeDefined();
    expect(brokenLocatorRun.failedLocator?.stepIndex).toBe(2);
    expect(brokenLocatorRun.failedLocator?.locator).toBe('#submit-btn');

    const proposal = proposeLocatorHeal({
      oldLocator: brokenLocatorRun.failedLocator!.locator,
      pageHtml: brokenLocatorRun.failedLocator!.pageHtmlSample ?? '',
      stepDescription: originalSteps[2]!.description,
    });
    expect(proposal).not.toBeNull();
    expect(proposal?.proposedLocator).toBe('[data-testid="submit-order"]');
    expect(proposal?.assertionPreserved).toBe(true);

    // Apply locator heal while strictly preserving original assertions
    const healedSteps = originalSteps.map((step, idx) =>
      idx === brokenLocatorRun.failedLocator!.stepIndex
        ? { ...step, target: proposal!.proposedLocator }
        : { ...step },
    );
    const preservedAssertions = originalAssertions.map((a) => ({ ...a }));
    expect(preservedAssertions).toEqual(originalAssertions);

    const healedRun = await executeFunctionalCase({
      orgId: 'org-7c',
      runId: 'run-order-healed',
      baseUrl,
      egressPolicy,
      evidenceStore: store,
      timeoutMs: 5000,
      steps: healedSteps,
      assertions: preservedAssertions,
    });
    expect(healedRun.status).toBe('passed');
    expect(healedRun.errorMessage).toBeNull();

    // 4. Real application regression: button exists & is clicked, but calculation is wrong ($999)
    //    Healer MUST NOT weaken assertions or mark passing!
    orderState = 'regression';
    const regressionRun = await executeFunctionalCase({
      orgId: 'org-7c',
      runId: 'run-order-regression',
      baseUrl,
      egressPolicy,
      evidenceStore: store,
      timeoutMs: 5000,
      steps: healedSteps,
      assertions: preservedAssertions,
    });
    expect(regressionRun.status).toBe('failed');
    expect(regressionRun.failedLocator).toBeUndefined();
    expect(regressionRun.errorMessage).toContain('Assertion failed:');
    expect(preservedAssertions).toEqual(originalAssertions);
  }, 30000);
});
