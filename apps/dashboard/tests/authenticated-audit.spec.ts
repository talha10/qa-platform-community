import { expect, test } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { createIsolatedFixtureProject, signInToIsolatedWorkspace } from './isolated-workspace';

const api = 'http://127.0.0.1:14000/api/v1';
const target = 'http://127.0.0.1:13100';

test('discovers a hash-approved rendered link and rotates a verified fixture role', async ({ page }) => {
  await signInToIsolatedWorkspace(page);
  const fixture = await page.context().newPage();
  const issueSession = async (username: 'testviewer' | 'testuser') => {
    await fixture.goto(`${target}/login`);
    await fixture.getByLabel('Username').fill(username);
    await fixture.getByLabel('Password').fill(process.env.QA_FIXTURE_INPUT!);
    await fixture.getByRole('button', { name: 'Log in' }).click();
    await fixture.waitForURL(`${target}/account`);
    const cookie = (await fixture.context().cookies(target)).find((candidate) => candidate.name === 'qa_fixture_sid')?.value;
    expect(Boolean(cookie)).toBe(true);
    return cookie!;
  };
  const original = await issueSession('testviewer');
  const member = await issueSession('testuser');
  const replacement = await issueSession('testviewer');
  await fixture.close();
  const { project, environment } = await createIsolatedFixtureProject(page, 'rendered-protected-v1', 'Rendered fixture');
  const script = `document.querySelector("#fixture-menu").innerHTML = '<a href="/account/rendered/help">Rendered help</a>';`;
  const stored = await page.request.post(`${api}/auth-profiles`, { data: {
    projectId: project.id, environmentId: environment.id, name: 'Rendered fixture viewer', origin: target,
    approvedPages: ['/account/rendered', '/account/rendered/help'], verificationUrl: `${target}/account/rendered`,
    marker: '[data-testid=logged-in-user][data-role=viewer]', cookieName: 'qa_fixture_sid', cookieValue: original,
    inlineScriptSha256: createHash('sha256').update(script).digest('base64'), expiresAt: new Date(Date.now() + 300000).toISOString(),
  } });
  expect(stored.status()).toBe(201);
  const { profile } = await stored.json();
  const invalidRole = await page.request.post(`${api}/auth-profiles/${profile.id}/rotate`, { data: {
    cookieValue: member, expiresAt: new Date(Date.now() + 300000).toISOString(),
  } });
  expect(invalidRole.status()).toBe(422);

  await page.reload();
  await page.getByRole('button', { name: 'Website Audits', exact: true }).click();
  await page.getByLabel('Project', { exact: true }).selectOption(project.id);
  await page.getByRole('button', { name: 'Rotate authentication session' }).click();
  await page.getByLabel('Profile to rotate').selectOption(profile.id);
  await page.getByLabel('Replacement session cookie').fill(replacement);
  const rotated = page.waitForResponse((response) => response.url().endsWith(`/auth-profiles/${profile.id}/rotate`));
  await page.getByRole('button', { name: 'Verify and rotate session' }).click();
  expect((await rotated).status()).toBe(200);
  await expect(page.getByLabel('Replacement session cookie')).toHaveCount(0);

  const plan = { projectId: project.id, environmentId: environment.id, modules: ['axe_a11y'], scope: {
    mode: 'AUTHENTICATED', seeds: [`${target}/account/rendered`], allowedOrigins: [target], roleContextRef: profile.id, maxPages: 6,
  } };
  const ticket = await (await page.request.post(`${api}/runs/preflight`, { data: plan })).json();
  expect(ticket.valid, JSON.stringify(ticket.issues)).toBe(true);
  const launched = await page.request.post(`${api}/runs`, { data: { ...plan, preflightToken: ticket.preflightToken } });
  expect(launched.status()).toBe(201);
  const { run } = await launched.json();
  const report = async () => (await page.request.get(`${api}/runs/${run.id}/report-detail`)).json();
  await expect.poll(async () => (await report()).run.status, { timeout: 35000 }).toBe('completed');
  expect((await report()).pages.map(({ requested_url }: { requested_url: string }) => requested_url).sort()).toEqual([
    `${target}/account/rendered`, `${target}/account/rendered/help`,
  ]);
  const suite = await page.request.post(`${api}/test-suites`, { data: { projectId: project.id, environmentId: environment.id, name: 'Rendered role fixture' } });
  expect(suite.status()).toBe(201);
  const { suite: { id: suiteId } } = await suite.json();
  const response = await page.request.post(`${api}/test-suites/${suiteId}/cases`, { data: { title: 'Approved inline script only',
    steps: [{ action: 'goto', target: '/account/rendered' }], assertions: [
      { type: 'text_visible', expected: 'Rendered help' }, { type: 'element_visible', expected: 'h1', target: 'h1:text-is("Rendered account")' },
    ],
  } });
  expect(response.status()).toBe(201);
  const { testCase } = await response.json();
  const execution = await page.request.post(`${api}/test-cases/${testCase.id}/run`, { data: { authProfileId: profile.id } });
  expect(execution.status()).toBe(200);
  expect((await execution.json()).execution).toMatchObject({ status: 'passed', auth_profile_id: profile.id, evidence_ids: [] });
  expect((await page.request.post(`${api}/auth-profiles/${profile.id}/revoke`)).status()).toBe(200);
});

test('leases and audits approved protected pages, exports the current view and reruns the original finding', async ({ page }, testInfo) => {
  await signInToIsolatedWorkspace(page);
  const { project, environment } = await createIsolatedFixtureProject(page, 'protected-audit-v1', 'Protected fixture');
  const rejectedLogin = await page.request.post(`${target}/login`, {
    form: { username: 'testuser', password: 'incorrect-fixture-password' }, maxRedirects: 0,
  });
  expect(rejectedLogin.status()).toBe(401);
  const issued = await page.request.post(`${target}/login`, {
    form: { username: 'testuser', password: process.env.QA_FIXTURE_INPUT! }, maxRedirects: 0,
  });
  expect(issued.status()).toBe(302);
  const cookie = issued.headers()['set-cookie']?.match(/^qa_fixture_sid=([^;]+)/)?.[1];
  expect(Boolean(cookie), 'The fixture issued its own test session').toBe(true);

  await page.reload();
  await page.getByRole('button', { name: 'Website Audits', exact: true }).click();
  await page.getByLabel('Project', { exact: true }).selectOption(project.id);
  await expect(page.getByLabel('Authorized Environment')).toHaveValue(environment.id);
  await page.getByRole('button', { name: 'Add authentication profile' }).click();
  await page.getByLabel('Profile name').fill('Protected fixture reader');
  await page.getByLabel('Approved pages').fill('/account\n/account/details');
  await page.getByLabel('Verification path').fill('/account');
  await page.getByLabel('Logged-in marker selector').fill('[data-testid=logged-in-user]');
  await page.getByLabel('Session cookie name').fill('qa_fixture_sid');
  await page.getByLabel('Session cookie value').fill(cookie!);
  const saved = page.waitForResponse((response) => response.status() === 201 && response.url().endsWith('/auth-profiles'));
  await page.getByRole('button', { name: 'Save authentication profile' }).click();
  const profileResponse = await (await saved).json();
  expect(JSON.stringify(profileResponse).includes(cookie!), 'The profile response contains metadata only').toBe(false);

  for (let step = 0; step < 3; step++) await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Chromium Mobile Emulation 390x844' }).check();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('button', { name: 'Run Preflight Check' }).click();
  await expect(page.getByRole('button', { name: 'Start Audit Run' })).toBeEnabled();
  const launched = page.waitForResponse((response) => response.status() === 201 && response.url().endsWith('/runs'));
  await page.getByRole('button', { name: 'Start Audit Run' }).click();
  const { run } = await (await launched).json();
  const getReport = async () => (await page.request.get(`${api}/runs/${run.id}/report-detail`)).json();
  await expect.poll(async () => (await getReport()).run.status, { timeout: 40000 }).toBe('completed');
  const report = await getReport();
  expect(report.pages.map((record: { requested_url: string }) => record.requested_url).sort()).toEqual([`${target}/account`, `${target}/account/details`]);
  expect(report.pages.every((record: { disposition: string }) => record.disposition === 'eligible')).toBe(true);
  expect(report.engineResults).toHaveLength(4);
  const desktop = report.run.browser_profiles.find((profile: { device: string }) => profile.device === 'desktop');
  const mobile = report.run.browser_profiles.find((profile: { device: string }) => profile.device === 'mobile');
  const occurrence = report.occurrences.find((row: { rule_id: string; profile_id: string }) => row.rule_id === 'axe-image-alt' && row.profile_id === desktop.id);
  expect(occurrence.page_url).toBe(`${target}/account/details`);
  const mcp = async (name: string, args: Record<string, unknown>, allowWrite = false) => {
    const response = await page.request.post(`${api}/mcp/rpc`, { headers: allowWrite ? { 'x-mcp-allow-write': 'true' } : {}, data: {
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
    } });
    expect(response.status()).toBe(200);
    return response.json();
  };
  expect((await mcp('get_run_summary', { runId: run.id })).result.structuredContent.run).toMatchObject({ status: 'completed' });
  const evidence = (await mcp('get_sanitized_evidence', { runId: run.id })).result.structuredContent.artifacts;
  expect(evidence.map((artifact: { id: string }) => artifact.id).sort()).toEqual(report.artifacts.map((artifact: { id: string }) => artifact.id).sort());
  expect(evidence.every((artifact: Record<string, unknown>) => !('object_key' in artifact))).toBe(true);
  const request = { findingId: occurrence.finding_id, approved: true, reason: 'Isolated fixture verification' };
  expect((await mcp('request_approved_retest', request)).error.code).toBe(-32003);
  expect((await mcp('request_approved_retest', { ...request, approved: false }, true)).error.code).toBe(-32003);
  expect((await mcp('request_approved_retest', request, true)).result.structuredContent.status).toBe('requested');
  expect(JSON.stringify(report).includes(cookie!), 'Protected run results contain no session cookie').toBe(false);
  for (const artifact of report.artifacts) {
    const download = await page.request.get(`${api}/artifacts/${artifact.id}/download`);
    expect(download.status()).toBe(200);
    expect((await download.text()).includes(cookie!)).toBe(false);
  }
  const protectedPage = report.pages.find((record: { requested_url: string }) => record.requested_url === `${target}/account/details`);
  const profileId = occurrence.profile_id;
  const device = report.run.browser_profiles.find((profile: { id: string }) => profile.id === profileId).device;
  const selection = { mode: 'view', pageId: protectedPage.id, profileId, browser: 'chromium', device };
  await page.getByRole('tab', { name: 'Accessibility', exact: true }).click();
  const ruleRows = page.getByRole('row').filter({ hasText: 'axe-image-alt' });
  await expect(ruleRows).toHaveCount(2);
  for (const profile of [desktop, mobile]) {
    const row = ruleRows.filter({ hasText: profile.name });
    await expect(row).toHaveCount(1);
    await expect(row.getByText(`${target}/account/details`, { exact: true })).toBeVisible();
  }
  await page.getByLabel('Report page').selectOption(protectedPage.id);
  await page.getByLabel('Browser profile').selectOption(profileId);
  await page.getByLabel('Report browser').selectOption('chromium');
  await page.getByLabel('Report device').selectOption(device);
  const tabs = page.getByRole('tablist', { name: 'Audit Report Tabs' }).getByRole('tab');
  await expect(tabs).toHaveCount(11);
  for (let index = 0; index < 11; index++) {
    await tabs.nth(index).click();
    await expect(tabs.nth(index)).toHaveAttribute('aria-selected', 'true');
  }
  const exports = [
    ['json', 'Export JSON'], ['csv', 'Export CSV'], ['md', 'Export Markdown'], ['html', 'Export HTML'], ['ai_agent', 'Export AI-Agent Report'],
  ];
  for (const [format, label] of exports) {
    const href = await page.getByRole('link', { name: label, exact: true }).getAttribute('href');
    expect(Object.fromEntries(new URL(href!).searchParams)).toEqual({ format, ...selection });
    const response = await page.request.get(href!);
    expect(response.status()).toBe(200);
    const content = await response.text();
    expect(content).toContain(run.id);
    expect(content).toContain('axe-image-alt');
    expect(content).toContain(`${target}/account/details`);
    expect(content).toContain(occurrence.evidence_ids[0]);
    expect(content).toContain('axe_violations');
    expect(content).not.toContain(mobile.id);
    expect(content.includes(cookie!)).toBe(false);
    expect(content.replaceAll(`${target}/account/details`, '')).not.toContain(`${target}/account`);
    if (format === 'json') {
      const document = JSON.parse(content);
      expect(document.selection).toMatchObject({ ...selection, projectId: project.id });
      expect(document.coverage.eligible).toBe(1);
      expect(document.records.filter((row: { type: string }) => row.type === 'page')).toHaveLength(1);
    }
  }
  await page.getByLabel('Download scope').selectOption('full');
  const fullUrl = await page.getByRole('link', { name: 'Export JSON', exact: true }).getAttribute('href');
  const full = await (await page.request.get(fullUrl!)).json();
  expect(full.selection.mode).toBe('full');
  expect(full.coverage.eligible).toBe(2);
  expect(full.findings.some((finding: { browserOrDevice: string }) => finding.browserOrDevice.includes('mobile'))).toBe(true);
  await page.evaluate(() => {
    window.print = () => {
      const clone = document.documentElement.cloneNode(true) as HTMLElement;
      for (const script of clone.querySelectorAll('script')) script.remove();
      document.documentElement.dataset.qaPrintedHtml = clone.outerHTML;
    };
  });
  await page.getByRole('button', { name: 'Print to PDF' }).first().click();
  const printHtml = await page.locator('html').getAttribute('data-qa-printed-html');
  expect(printHtml).toBeTruthy();
  const printPage = await page.context().newPage();
  await printPage.goto('/');
  await printPage.setContent(printHtml!);
  await printPage.emulateMedia({ media: 'print' });
  const printText = await printPage.locator('main').innerText();
  expect(printText).toContain('Filtered view');
  expect(printText).toContain('axe-image-alt');
  expect(printText.replaceAll(`${target}/account/details`, '')).not.toContain(`${target}/account`);
  const pdf = await printPage.pdf({ path: testInfo.outputPath('protected-filtered-report.pdf'), format: 'A4' });
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  expect(pdf.toString('latin1')).toMatch(/\/Type\s*\/Page\b/);
  await printPage.close();

  const unauthorizedRunner = await page.request.post('http://127.0.0.1:14000/internal/runner/auth-session', { data: {
    orgId: process.env.QA_E2E_ORG_ID, jobId: report.jobs[0].id, runnerId: randomUUID(), leaseToken: randomUUID(),
  } });
  expect(unauthorizedRunner.status()).toBe(403);

  const retest = await page.request.post(`${api}/findings/retest`, { data: { findingIds: [occurrence.finding_id] } });
  expect(retest.status()).toBe(201);
  const retestId = (await retest.json()).run.id;
  await expect.poll(async () => {
    const response = await page.request.get(`${api}/findings/${occurrence.finding_id}`);
    return (await response.json()).retests.find((row: { run_id: string }) => row.run_id === retestId)?.outcome;
  }, { timeout: 30000 }).toBe('reopened');
  const updatedExport = await (await page.request.get(fullUrl!)).json();
  expect(updatedExport.findings.find((finding: { id: string }) => finding.id === occurrence.finding_id).retestHistory)
    .toContainEqual(expect.objectContaining({ outcome: 'reopened', notes: retestId }));

  const suite = await page.request.post(`${api}/test-suites`, { data: { projectId: project.id, environmentId: environment.id, name: 'Authorized functional fixture' } });
  expect(suite.status()).toBe(201);
  const { suite: { id: suiteId } } = await suite.json();
  const functionalCase = await page.request.post(`${api}/test-suites/${suiteId}/cases`, { data: { title: 'Protected account page',
    steps: [{ action: 'goto', target: '/account/details' }], assertions: [{ type: 'text_visible', expected: 'Account details' }, { type: 'status_ok', expected: '2xx' }],
  } });
  expect(functionalCase.status()).toBe(201);
  const { testCase } = await functionalCase.json();
  const execution = await page.request.post(`${api}/test-cases/${testCase.id}/run`, { data: { authProfileId: profileResponse.profile.id } });
  expect(execution.status()).toBe(200);
  expect((await execution.json()).execution).toMatchObject({ status: 'passed', auth_profile_id: profileResponse.profile.id, evidence_ids: [] });

  const invalid = await page.request.post(`${api}/auth-profiles`, { data: {
    projectId: project.id, environmentId: environment.id, name: 'Invalid fixture session', origin: target,
    approvedPages: ['/account', '/account/details'], verificationUrl: `${target}/account`, marker: '[data-testid=logged-in-user]',
    cookieName: 'qa_fixture_sid', cookieValue: 'invalid-fixture-session', expiresAt: new Date(Date.now() + 300000).toISOString(),
  } });
  expect(invalid.status()).toBe(201);
  const invalidExecution = await page.request.post(`${api}/test-cases/${testCase.id}/run`, { data: { authProfileId: (await invalid.json()).profile.id } });
  expect(invalidExecution.status()).toBe(200);
  expect((await invalidExecution.json()).execution).toMatchObject({ status: 'error', step_results: [], evidence_ids: [] });

  const revoked = await page.request.post(`${api}/auth-profiles/${profileResponse.profile.id}/revoke`);
  expect(revoked.status()).toBe(200);
  expect((await page.request.post(`${api}/findings/retest`, { data: { findingIds: [occurrence.finding_id] } })).status()).toBe(409);
});
