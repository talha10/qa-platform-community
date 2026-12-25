import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createIsolatedFixtureProject, signInToIsolatedWorkspace } from './isolated-workspace';

test('Phase 1 E2E: Login, Preflight, Start Audit Run, Inspect Inventory & Findings', async ({ page }, testInfo) => {
  page.on('pageerror', (err) => console.error('E2E_PAGEERROR:', err.stack ?? err.message));
  await signInToIsolatedWorkspace(page);

  // 2. Overview loaded
  await expect(page.getByRole('heading', { name: 'Quality Engineering Overview', exact: true })).toBeVisible({ timeout: 15000 });

  // 3. Runners & Engines shows live capability registry
  await page.getByRole('button', { name: 'Runners & Engines' }).click();
  await expect(page.getByText('Playwright Page & Browser Health').first()).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('HTTP API requests (local adapter)', { exact: true })).toBeVisible();
  await expect(page.getByText(/Newman|Appium|Maestro|Android SDK/i)).toHaveCount(0);

  // 4. Create authorized project & run 5-Step Website Audits (Run Builder)
  await page.getByLabel('Workspace navigation').getByRole('button', { name: /^Projects/ }).click();
  const projectName = `E2E Fixture Site ${randomUUID().slice(0, 8)}`;
  await page.getByLabel('Project Name').fill(projectName);
  const createProject = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/api/v1/projects'));
  await page.getByRole('button', { name: 'Create Project' }).click();
  const createResult = await createProject;
  expect(createResult.status()).toBe(201);
  const { project, environment } = await createResult.json() as { project: { id: string }; environment: { id: string } };
  const created = page.getByRole('article').filter({ has: page.getByRole('heading', { name: projectName, exact: true }) });
  await expect(created.locator(`[title="${project.id}"]`)).toBeVisible({ timeout: 10000 });

  await page.getByLabel('Workspace navigation').getByRole('button', { name: 'Website Audits', exact: true }).click();
  await expect(page.getByText('Target & Project').first()).toBeVisible({ timeout: 10000 });
  const projSelect = page.getByLabel('Project');
  await projSelect.selectOption(project.id);
  await expect(page.getByLabel('Authorized Environment')).toHaveValue(environment.id, { timeout: 10000 });
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: /Exact URL/i }).click();
  await page.getByLabel('Seed URL').fill('http://127.0.0.1:13100/products');
  await page.getByRole('button', { name: 'Next' }).click();

  const lhCheckbox = page.getByLabel('Lighthouse Local Lab');
  if (await lhCheckbox.isChecked()) {
    await lhCheckbox.uncheck();
  }
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Next' }).click();

  const preflightRequest = page.waitForRequest((request) => request.url().endsWith('/api/v1/runs/preflight'));
  await page.getByRole('button', { name: 'Run Preflight Check' }).click();
  expect((await preflightRequest).postDataJSON()).toMatchObject({ projectId: project.id, environmentId: environment.id });
  await expect(page.getByRole('button', { name: 'Start Audit Run' })).toBeEnabled({ timeout: 10000 });
  await page.getByRole('button', { name: 'Start Audit Run' }).click();

  // 5. Runs & Reports (11-Tab Audit Report): wait for run to complete
  await expect(page.getByRole('tab', { name: 'Evidence' })).toBeVisible({ timeout: 45000 });
  await expect(page.getByRole('tab', { name: 'Summary' })).toBeVisible({ timeout: 10000 });
  await expect(page.getByRole('tab', { name: 'Performance' })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText(/^Ended:/)).toBeVisible({ timeout: 45000 });
  const reportTabs = page.getByRole('tablist', { name: 'Audit Report Tabs' });
  await expect(reportTabs.getByRole('tab')).toHaveCount(11);
  for (const [name, heading] of [
    ['SEO', 'SEO Rules & Indexability'], ['Accessibility', 'Accessibility (axe-core)'],
    ['Links & Assets', 'Links & Assets'], ['Browser Health', 'Browser Health (Console, Page Errors & Network)'],
    ['Responsive', 'Responsive DOM & Viewport Gallery'], ['Visual Regression', 'Visual Regression'],
    ['Security', 'Passive Security Observations'], ['Page Inventory', /^Page Inventory \(1 \/ 1\)$/],
  ] as const) {
    await reportTabs.getByRole('tab', { name, exact: true }).click();
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    if (name === 'Accessibility') {
      await expect(page.getByText('axe-image-alt', { exact: true })).toBeVisible();
      await expect(page.getByRole('row').filter({ hasText: 'axe-image-alt' }).getByText('http://127.0.0.1:13100/products', { exact: true })).toBeVisible();
    }
    if (name === 'Responsive' || name === 'Visual Regression' || name === 'Security') {
      await expect(page.getByText('Not selected', { exact: true })).toBeVisible();
    }
  }
  await page.getByRole('searchbox', { name: 'Search Page Inventory' }).fill('unmatched-path');
  await expect(page.getByRole('heading', { name: 'Page Inventory (0 / 1)' })).toBeVisible();
  await reportTabs.getByRole('tab', { name: 'Evidence' }).click();
  await expect(page.getByText('axe_summary', { exact: true })).toBeVisible();
  const evidenceLink = page.getByRole('row').filter({ hasText: 'axe_summary' }).getByRole('link', { name: 'Evidence link' }).first();
  await expect(evidenceLink).toHaveAttribute('href', /^\/#runs\?run=.*&evidence=/);
  const runId = new URLSearchParams((await evidenceLink.getAttribute('href'))!.split('?')[1]).get('run');
  expect(runId).toMatch(/^[a-f0-9-]{36}$/);
  const exported = await page.request.get('http://127.0.0.1:14000/api/v1/runs/' + runId + '/export?format=json');
  expect(exported.ok()).toBe(true);
  const report = await exported.json();
  expect(report.runId).toBe(runId);
  expect(report.selection).toMatchObject({ projectId: project.id, environmentId: environment.id });
  const examples = report.findings.filter((row: {ruleId: string}) => row.ruleId === 'axe-image-alt');
  expect(examples).toHaveLength(1);
  const [example] = examples;
  expect(example.id).toMatch(/^[a-f0-9-]{36}$/);
  expect(example.affectedUrls).toContain('http://127.0.0.1:13100/products');
  const { ruleId, category, severity, title, remediation, affectedUrls } = example;
  const { scopeMode, modules, status } = report;
  // Explicit projection. Never copy raw sessions, identifiers, evidence or full exports into docs.
  await writeFile(testInfo.outputPath('fixture-report.json'), JSON.stringify({
    source: 'Synthetic products page, one finding from the JSON export', scopeMode, modules, status,
    finding: { ruleId, category, severity, title, remediation, affectedUrls },
  }, null, 2) + '\n');
  await evidenceLink.click();
  await expect(reportTabs.getByRole('tab', { name: 'Evidence' })).toHaveAttribute('aria-selected', 'true');
  await reportTabs.getByRole('tab', { name: 'Performance' }).click();
  await expect(page.getByText('Not measured', { exact: true }).first()).toBeVisible();
  await reportTabs.getByRole('tab', { name: 'Summary' }).click();
  const history = page.getByRole('region', { name: 'Run history' });
  await history.getByRole('textbox', { name: 'Search runs' }).fill('no-matching-run-9ab5');
  await expect(history.getByText('No runs match these filters.')).toBeVisible();
  await history.getByRole('textbox', { name: 'Search runs' }).fill('/products');
  await expect(history.getByRole('button', { name: new RegExp(`${projectName}.*products.*${runId!.slice(0, 8)}`) })).toBeVisible();

  // 6. A previous audit may have found the same rule. Require this run's finding.
  const freshFindings = page.waitForResponse((response) =>
    response.request().method() === 'GET' && response.url().endsWith('/api/v1/findings'),
  { timeout: 10000 });
  await page.getByLabel('Workspace navigation').getByRole('button', { name: /^Findings & Retests/ }).click();
  const row = page.locator(`tr[data-finding-id="${example.id}"]`);
  const [list] = await Promise.all([freshFindings, expect(row).toBeVisible({ timeout: 10000 })]);
  expect(list.ok()).toBe(true);
  expect((await list.json()).findings).toContainEqual(expect.objectContaining({
    id: example.id, project_id: project.id, environment_id: environment.id, last_seen_run_id: runId,
    project_name: projectName, rule_id: example.ruleId, affected_urls: example.affectedUrls,
  }));
  await expect(row).toContainText(projectName);
  await expect(row).toContainText(example.ruleId);
  await expect(row.getByText(example.affectedUrls[0], { exact: true })).toBeVisible();
  await row.getByRole('button', { name: 'Details', exact: true }).click();
  const details = page.getByRole('region', { name: 'Finding details', exact: true });
  for (const rendered of [row, details]) {
    await expect(rendered).toHaveAttribute('data-finding-id', example.id);
    await expect(rendered).toHaveAttribute('data-project-id', project.id);
    await expect(rendered).toHaveAttribute('data-environment-id', environment.id);
    await expect(rendered).toHaveAttribute('data-run-id', runId!);
    await expect(rendered).toHaveAttribute('data-rule-id', example.ruleId);
  }
  for (const value of [project.id, environment.id, runId, example.id, example.ruleId]) {
    await expect(details.getByText(value, { exact: true })).toBeVisible();
  }
  await expect(details.getByRole('list', { name: 'Affected URLs' }).getByRole('listitem')).toHaveText(example.affectedUrls);
  const occurrence = details.locator(`details[data-run-id="${runId}"]`);
  await expect(occurrence.locator('summary')).toContainText(example.affectedUrls[0]);
  await occurrence.locator('summary').click();
  await expect(occurrence.getByRole('link', { name: 'Open source run' })).toHaveAttribute('href', `/#runs?run=${runId}`);

  await page.getByRole('button', { name: 'Functional Tests', exact: true }).click();
  const suiteName = `Fixture assertions ${project.id.slice(0, 8)}`;
  await page.getByPlaceholder('New Suite Name').fill(suiteName);
  await page.getByRole('button', { name: 'Create Suite' }).click();
  await page.getByRole('button', { name: new RegExp(suiteName) }).click();
  await page.getByLabel('Case title').fill('About page title');
  await page.getByLabel('Page path').fill('/about');
  await page.getByRole('combobox', { name: /^Assertion\b/ }).selectOption('title_contains', { timeout: 10000 });
  await page.getByLabel('Expected value').fill('About');
  await page.getByRole('button', { name: 'Save case' }).click();
  await expect(page.getByText('About page title', { exact: true })).toBeVisible();
  // The endpoint runs a browser before returning the persisted execution.
  const executionResponse = page.waitForResponse((response) =>
    response.request().method() === 'POST' &&
    /^\/api\/v1\/test-cases\/[a-f0-9-]{36}\/run$/.test(new URL(response.url()).pathname));
  await page.getByRole('button', { name: 'Execute', exact: true }).click();
  const execution = await executionResponse;
  expect(execution.ok()).toBe(true);
  expect((await execution.json()).execution).toMatchObject({ status: 'passed' });
  await expect(page.getByText('Case execution: passed')).toBeVisible();
  await page.getByRole('button', { name: 'Case history' }).click();
  await expect(page.getByRole('region', { name: 'Test case history' }).getByText(/passed · revision 1/)).toBeVisible();

  // 7. Verify local uptime scheduling and notification controls
  await page.getByLabel('Workspace navigation').getByRole('button', { name: 'Monitoring', exact: true }).click();
  await page.getByPlaceholder('Schedule / Uptime Name').fill('Fixture Uptime');
  const scheduleCreated = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/api/v1/schedules'));
  await page.getByRole('button', { name: 'Add Schedule' }).click();
  const { schedule } = await (await scheduleCreated).json();
  await expect(page.getByText('Fixture Uptime').first()).toBeVisible({ timeout: 10000 });
  await expect(page.getByText(/Every 5 min/).first()).toBeVisible();
  await page.getByText(new RegExp(schedule.id.slice(0, 8))).locator('..').locator('..').getByRole('button', { name: 'Check history' }).click();
  await expect(page.getByRole('region', { name: 'Uptime check history' })).toBeVisible();

  await expect(page.getByRole('heading', { name: /^Notifications \(\d+\)$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create Webhook' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'GitHub Actions YAML' })).toHaveCount(0);

  // 8. API & Database + Security (named engines, no undefined!)
  await page.getByLabel('Workspace navigation').getByRole('button', { name: 'API & Database', exact: true }).click();
  const collectionName = `Fixture API ${project.id.slice(0, 8)}`;
  await page.getByRole('textbox', { name: 'Collection name' }).fill(collectionName);
  await page.getByRole('textbox', { name: 'API specification', exact: true }).fill(JSON.stringify({
    openapi: '3.0.0', info: { title: 'Fixture API', version: '1.0' },
    paths: { '/api/health': { get: { summary: 'Fixture health' } } },
  }));
  await page.getByRole('button', { name: 'Import Spec' }).click();
  const collection = page.getByRole('button', { name: new RegExp(collectionName) });
  await expect(collection).toBeVisible({ timeout: 10000 });
  await collection.click();
  await expect(page.getByText('/api/health').first()).toBeVisible({ timeout: 10000 });
  await page.getByRole('button', { name: 'Run', exact: true }).first().click();
  await expect(page.getByText('HTTP 200').first()).toBeVisible({ timeout: 10000 });
  await page.getByText('Sanitized response', { exact: true }).click();
  await expect(page.getByText(/"ok":\s*true/).last()).toBeVisible();
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
  const requestEditor = page.getByRole('form', { name: 'API request editor' });
  await requestEditor.getByLabel('Request name').fill('Fixture items');
  await requestEditor.getByLabel('Request path or URL').fill('/api/items');
  await requestEditor.getByLabel('Headers (JSON)').fill('{"Accept":"application/json"}');
  await requestEditor.getByRole('button', { name: 'Save API request' }).click();
  await expect(page.getByText('/api/items', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Run', exact: true }).first().click();
  await expect(page.getByText(/Last Execution: GET \/api\/items/)).toBeVisible();
  await page.getByRole('button', { name: 'History', exact: true }).first().click();
  const requestHistory = page.getByRole('region', { name: 'API execution history' });
  await expect(requestHistory.getByRole('button', { name: /passed.*HTTP 200/ })).toHaveCount(2);

  await page.getByLabel('Workspace navigation').getByRole('button', { name: 'Security', exact: true }).click();
  await page.getByLabel('Workspace project').selectOption(project.id);
  await expect(page.getByLabel('Workspace environment')).toHaveValue(environment.id);
  await expect(page.getByText('undefined')).toHaveCount(0);
  const scanCreated = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/api/v1/security/scans'));
  await page.getByRole('button', { name: 'Run Passive Baseline' }).click();
  const { scan, findingCount } = await (await scanCreated).json();
  expect(scan).toMatchObject({ project_id: project.id, environment_id: environment.id, profile: 'passive_baseline', status: 'completed' });
  expect(findingCount).toBeGreaterThan(0);
  await expect(page.getByText('passive_baseline').first()).toBeVisible({ timeout: 10000 });
  const sarifLink = page.getByRole('link', { name: 'SARIF' }).and(page.locator(`[href$="/${scan.id}/sarif"]`));
  await expect(sarifLink).toBeVisible();
  await page.getByRole('combobox', { name: /^Scan/ }).selectOption(scan.id);
  await expect(page.getByRole('heading', { name: `Security observations (${findingCount})` })).toBeVisible();
  const sarif = await page.request.get((await sarifLink.getAttribute('href'))!);
  expect(sarif.ok()).toBeTruthy();
  const sarifResults = (await sarif.json()).runs.flatMap((run: { results: unknown[] }) => run.results);
  expect(sarifResults).toHaveLength(findingCount);
  expect(new URL(sarifResults[0].locations[0].physicalLocation.artifactLocation.uri).href).toBe(new URL(scan.target_url).href);
  await page.getByRole('combobox', { name: /^Severity/ }).selectOption('critical');
  await expect(page.getByText('No stored observations match these filters.')).toBeVisible();

  // 9. Light and dark theme toggle and responsive layout
  await page.getByRole('button', { name: /Switch theme/i }).click();
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(page.getByRole('button', { name: 'Open navigation' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: 'Open navigation' })).toBeVisible();
});

test('selects the correct environment for two same-name fixture projects and reuses their identities', async ({ page }) => {
  await signInToIsolatedWorkspace(page);
  const name = 'Project identity fixture';
  const first = await createIsolatedFixtureProject(page, 'identity-root', name);
  const second = await createIsolatedFixtureProject(page, 'identity-about', name, 'http://127.0.0.1:13100/about');
  expect(first.project.id).not.toBe(second.project.id);
  const replay = await createIsolatedFixtureProject(page, 'identity-about', name, 'http://127.0.0.1:13100/about');
  expect(replay.project.id).toBe(second.project.id);
  expect(replay.environment.id).toBe(second.environment.id);
  // Hold a real response until the user attempts to open the builder. No response is mocked.
  const path = '**/api/v1/projects/' + second.project.id + '/environments';
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route(path, async (route) => {
    await gate;
    await route.continue();
  }, { times: 1 });
  const projects = page.getByLabel('Project', { exact: true });
  try {
    const pending = page.waitForRequest(path);
    await page.reload();
    await pending;
    await page.getByLabel('Workspace navigation').getByRole('button', { name: 'Website Audits', exact: true }).click();
    await expect(page.getByText('Loading projects and authorized environments…', { exact: true })).toBeVisible();
    await expect(projects).toHaveCount(0);
  } finally {
    release();
  }
  for (const { project, environment } of [first, second, first]) {
    await projects.selectOption(project.id);
    await expect(projects).toHaveValue(project.id);
    await expect(projects.locator('option:checked')).toHaveText(new RegExp(`${name}.*${project.id.slice(0, 8)}.*Fixture`));
    await expect(page.getByLabel('Authorized Environment')).toHaveValue(environment.id);
    await expect(page.getByLabel('Authorized Environment').locator('option:checked')).toContainText(environment.base_url);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.getByLabel('Seed URL')).toHaveValue(environment.base_url);
    await page.getByRole('button', { name: 'Previous', exact: true }).click();
  }
});
