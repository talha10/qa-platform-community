import { expect, test, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { createIsolatedFixtureProject, signInToIsolatedWorkspace } from './isolated-workspace';

const api = 'http://127.0.0.1:14000/api/v1';
const products = 'http://127.0.0.1:13100/products';
const rule = 'axe-image-alt';
const nav = (page: Page) => page.getByLabel('Workspace navigation');
const findingsTab = (page: Page) => nav(page).getByRole('button', { name: /^Findings & Retests/ });
const row = (page: Page, id: string) => page.locator(`tr[data-finding-id="${id}"]`);
const drawer = (page: Page) => page.getByRole('region', { name: 'Finding details', exact: true });

type Finding = {
  id: string;
  project_id: string;
  environment_id: string;
  last_seen_run_id: string;
  project_name: string;
  rule_id: string;
  lifecycle: string;
  affected_urls: string[];
  reproduction_count: number;
};

async function workspace(page: Page) {
  const response = await page.request.get(`${api}/findings`);
  expect(response.status()).toBe(200);
  const { findings } = await response.json() as { findings: Finding[] };
  expect(new Set(findings.map(f => f.id)).size).toBe(findings.length);
  return findings;
}

function openCount(findings: Finding[]) {
  return findings.filter(f => ['verified_open', 'reopened', 'candidate'].includes(f.lifecycle)).length;
}

async function overview(page: Page, count: number) {
  const card = page.getByRole('button', { name: /^Open Findings\b/ });
  await expect(card.getByText(String(count), { exact: true })).toBeVisible();
  await expect(findingsTab(page).getByText(String(count), { exact: true })).toBeVisible();
  await expect(page.getByLabel(`Severity distribution across ${count} open findings`)).toBeVisible();
}

async function table(page: Page, expected: Finding[]) {
  await expect(page.getByRole('heading', { name: `Findings & Retests (${expected.length})`, exact: true })).toBeVisible();
  const rows = page.locator('tr[data-finding-id]');
  await expect(rows).toHaveCount(expected.length);
  await expect.poll(() => rows.evaluateAll(elements => elements.map(el => el.getAttribute('data-finding-id')).sort()))
    .toEqual(expected.map(f => f.id).sort());
}

async function project(page: Page, label: string) {
  const name = `Findings ${label} ${randomUUID().slice(0, 8)}`;
  const created = await createIsolatedFixtureProject(page, name, name);
  return { name, projectId: created.project.id, environmentId: created.environment.id };
}

async function audit(page: Page, target: Awaited<ReturnType<typeof project>>, urls: string[], destination: 'overview' | 'findings') {
  await nav(page).getByRole('button', { name: 'Website Audits', exact: true }).click();
  await page.getByLabel('Project', { exact: true }).selectOption(target.projectId);
  await expect(page.getByLabel('Authorized Environment')).toHaveValue(target.environmentId);
  const next = page.getByRole('button', { name: 'Next', exact: true });
  await next.click();
  await page.getByRole('button', { name: /URL List/ }).click();
  await page.getByLabel('Target URLs', { exact: true }).fill(urls.join('\n'));
  await next.click();
  for (const label of ['Page & Browser Health', 'HTML SEO Rules', 'Broken Link Checker']) {
    await page.getByLabel(label).uncheck();
  }
  await expect(page.getByLabel('Accessibility (axe-core)')).toBeChecked();
  await next.click();
  await next.click();
  await page.getByRole('button', { name: 'Run Preflight Check' }).click();
  const launched = page.waitForResponse(response => response.request().method() === 'POST' && response.url() === `${api}/runs`);
  await page.getByRole('button', { name: 'Start Audit Run' }).click();
  const response = await launched;
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON()).toMatchObject({
    projectId: target.projectId, environmentId: target.environmentId, modules: ['axe_a11y'], scope: { seeds: urls },
  });
  const { run } = await response.json() as { run: { id: string } };
  await leaveCompletedReport(page, run.id, destination);

  const all = await workspace(page);
  const generated = all.filter(f => f.project_id === target.projectId);
  expect(generated).toHaveLength(urls.length);
  const matches = urls.map(url => {
    const hits = generated.filter(f => f.rule_id === rule && f.affected_urls.includes(url));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      project_name: target.name, environment_id: target.environmentId, last_seen_run_id: run.id,
      lifecycle: 'verified_open', reproduction_count: 1, affected_urls: [url],
    });
    return hits[0];
  });
  return { all, matches, runId: run.id };
}

async function leaveCompletedReport(page: Page, runId: string, destination: 'overview' | 'findings') {
  await expect(page.getByText(runId, { exact: true })).toBeVisible();
  await expect(page.getByText(/^Ended:/)).toBeVisible({ timeout: 45000 });
  const tab = destination === 'overview' ? nav(page).getByRole('button', { name: 'Overview', exact: true }) : findingsTab(page);
  await tab.click();
  const report = await page.request.get(`${api}/runs/${runId}/report-detail`);
  expect(report.status()).toBe(200);
  expect((await report.json()).run).toMatchObject({ id: runId, status: 'completed' });
}

async function verifyIdentity(element: Locator, finding: Finding) {
  await expect(element).toHaveAttribute('data-finding-id', finding.id);
  await expect(element).toHaveAttribute('data-project-id', finding.project_id);
  await expect(element).toHaveAttribute('data-environment-id', finding.environment_id);
  await expect(element).toHaveAttribute('data-run-id', finding.last_seen_run_id);
  await expect(element).toHaveAttribute('data-rule-id', finding.rule_id);
  await expect(element).toHaveAttribute('data-lifecycle', finding.lifecycle);
}

async function openDetails(page: Page, finding: Finding) {
  const item = row(page, finding.id);
  await verifyIdentity(item, finding);
  await expect(item).toContainText(finding.project_name);
  await expect(item).toContainText(finding.rule_id);
  await expect(item.getByText(finding.affected_urls[0], { exact: true })).toBeVisible();
  await item.getByRole('button', { name: 'Details', exact: true }).click();
  await verifyDetails(page, finding);
}

async function verifyDetails(page: Page, finding: Finding) {
  const detail = drawer(page);
  await verifyIdentity(detail, finding);
  for (const value of [finding.project_id, finding.environment_id, finding.last_seen_run_id, finding.id, finding.rule_id]) {
    await expect(detail.getByText(value, { exact: true })).toBeVisible();
  }
  await expect(detail.getByRole('list', { name: 'Affected URLs' }).getByRole('listitem')).toHaveText(finding.affected_urls);
  await expect(detail.getByLabel('Triage Lifecycle')).toHaveValue(finding.lifecycle);
  const occurrence = detail.locator(`details[data-run-id="${finding.last_seen_run_id}"]`);
  await expect(occurrence.locator('summary')).toContainText(finding.affected_urls[0]);
}

test('completed audits synchronize Overview and Findings for unrelated projects with the same rule and URL', async ({ page }) => {
  await signInToIsolatedWorkspace(page);
  const before = await workspace(page);
  const a = await project(page, 'A');
  const b = await project(page, 'B');
  await page.reload();
  const first = await audit(page, a, [products], 'overview');
  await overview(page, openCount(before) + 1);
  const second = await audit(page, b, [products], 'findings');
  const [earlier] = first.matches;
  const [latest] = second.matches;
  expect(earlier.id).not.toBe(latest.id);
  expect(second.all).toHaveLength(before.length + 2);
  await table(page, second.all);
  await verifyIdentity(row(page, earlier.id), earlier);
  await openDetails(page, latest);
  await drawer(page).getByLabel('Close finding details').click();

  const byProject = page.getByLabel('Filter by Project');
  const byEnvironment = page.getByLabel('Filter by Environment');
  await byProject.selectOption(a.projectId);
  await table(page, [earlier]);
  await byProject.selectOption('');
  await byEnvironment.selectOption(b.environmentId);
  await table(page, [latest]);
  await byEnvironment.selectOption(a.environmentId);
  await table(page, [earlier]);
  await byEnvironment.selectOption('');
  await page.getByLabel('Filter by Run').selectOption(second.runId);
  await table(page, [latest]);

  await page.reload();
  await table(page, second.all);
  await openDetails(page, latest);
  const occurrence = drawer(page).locator(`details[data-run-id="${second.runId}"]`);
  await occurrence.locator('summary').click();
  await occurrence.getByRole('link', { name: 'Open source run' }).click();
  await expect(page.getByText(second.runId, { exact: true })).toBeVisible();
  // Select a different run before Triage so a stale selection cannot satisfy the detail assertion.
  const history = page.getByRole('region', { name: 'Run history' });
  await history.getByLabel('Search runs').fill(first.runId);
  await history.getByRole('button', { name: new RegExp(first.runId.slice(0, 8)) }).click();
  await expect(page.getByText(first.runId, { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Accessibility', exact: true }).click();
  const reported = page.getByRole('row').filter({ has: page.getByText(rule, { exact: true }) });
  await expect(reported.getByText(products, { exact: true })).toBeVisible();
  await reported.getByRole('button', { name: 'Triage' }).click();
  await verifyDetails(page, earlier);
});

async function acknowledge(page: Page, finding: Finding) {
  await openDetails(page, finding);
  const detail = drawer(page);
  await detail.getByLabel('Triage Lifecycle').selectOption('acknowledged');
  const note = `Reviewed fixture ${finding.id.slice(0, 8)}`;
  await detail.getByLabel('Triage Comment').fill(note);
  await detail.getByRole('button', { name: 'Update Lifecycle' }).click();
  await expect(detail).toHaveAttribute('data-lifecycle', 'acknowledged');
  await expect(detail).toContainText(note);
  await expect(row(page, finding.id)).toHaveAttribute('data-lifecycle', 'acknowledged');
  await detail.getByLabel('Close finding details').click();
}

async function retest(page: Page, selected: Finding[]) {
  const single = selected.length === 1;
  if (single) {
    await openDetails(page, selected[0]);
  } else {
    for (const finding of selected) await row(page, finding.id).getByRole('checkbox').check();
  }
  const launched = page.waitForResponse(response => response.request().method() === 'POST' && response.url() === `${api}/findings/retest`);
  await page.getByRole('button', { name: single ? 'Run Targeted Retest' : `Retest Selected (${selected.length})`, exact: true }).click();
  const response = await launched;
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON().findingIds.sort()).toEqual(selected.map(f => f.id).sort());
  const { run } = await response.json() as { run: { id: string } };
  await leaveCompletedReport(page, run.id, single ? 'overview' : 'findings');
  return run.id;
}

async function retestHistory(page: Page, runId: string) {
  const history = drawer(page).getByRole('listitem').filter({ has: page.locator(`a[href="/#runs?run=${runId}"]`) });
  await expect(history).toContainText('reopened');
}

test('triage and individual and bulk retests update open counts without duplicating findings', async ({ page }) => {
  await signInToIsolatedWorkspace(page);
  const before = await workspace(page);
  const target = await project(page, 'Retests');
  await page.reload();
  // Two URLs trigger the same deterministic violation. Each retest adds occurrences under the original IDs.
  const { all, matches, runId } = await audit(page, target, [products, `${products}?variant=second`], 'findings');
  const [one, two] = matches;
  const totalOpen = openCount(before) + 2;
  expect(all).toHaveLength(before.length + 2);
  await table(page, all);
  await acknowledge(page, one);
  await page.getByLabel('Filter by Project').selectOption(target.projectId);
  await page.getByLabel('Filter by Lifecycle').selectOption('verified_open');
  await table(page, [two]);
  await page.getByLabel('Filter by Lifecycle').selectOption('acknowledged');
  await table(page, [one]);
  await nav(page).getByRole('button', { name: 'Overview', exact: true }).click();
  await overview(page, totalOpen - 1);
  await findingsTab(page).click();
  const single = await retest(page, [{ ...one, lifecycle: 'acknowledged' }]);
  await overview(page, totalOpen);
  await findingsTab(page).click();
  const reopened = { ...one, lifecycle: 'reopened', last_seen_run_id: single, reproduction_count: 2 };
  await table(page, all);
  await openDetails(page, reopened);
  await retestHistory(page, single);
  await drawer(page).getByLabel('Close finding details').click();
  await acknowledge(page, two);
  await expect(findingsTab(page).getByText(String(totalOpen - 1), { exact: true })).toBeVisible();
  const bulk = await retest(page, [reopened, { ...two, lifecycle: 'acknowledged' }]);

  const expected = [reopened, two].map(f => ({
    ...f, lifecycle: 'reopened', last_seen_run_id: bulk, reproduction_count: f.reproduction_count + 1,
  }));
  await table(page, all);
  await page.getByLabel('Filter by Project').selectOption(target.projectId);
  await page.getByLabel('Filter by Lifecycle').selectOption('reopened');
  await table(page, expected);
  for (const finding of expected) {
    await openDetails(page, finding);
    await retestHistory(page, bulk);
    await expect(drawer(page).locator('details[data-occurrence-id]')).toHaveCount(finding.reproduction_count);
    await drawer(page).getByLabel('Close finding details').click();
  }

  // Run membership is by occurrence, including runs before the latest retest.
  const runFilter = page.getByLabel('Filter by Run');
  await runFilter.selectOption(single);
  await table(page, [expected[0]]);
  await runFilter.selectOption(runId);
  await table(page, expected);
  await nav(page).getByRole('button', { name: 'Overview', exact: true }).click();
  await overview(page, totalOpen);
  await page.reload();
  await overview(page, totalOpen);
  const persisted = await workspace(page);
  expect(persisted).toHaveLength(all.length);
  for (const finding of expected) expect(persisted.find(f => f.id === finding.id)).toMatchObject({
    project_id: target.projectId, environment_id: target.environmentId, last_seen_run_id: bulk,
    rule_id: rule, affected_urls: finding.affected_urls, lifecycle: 'reopened', reproduction_count: finding.reproduction_count,
  });

  // Leave before the server receives the edit. The old Overview result must be
  // replaced when the real mutation completes, without reopening the drawer.
  await findingsTab(page).click();
  await openDetails(page, expected[0]);
  await drawer(page).getByLabel('Triage Lifecycle').selectOption('acknowledged');
  await drawer(page).getByLabel('Triage Comment').fill('Review across tabs');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const path = api + '/findings/' + expected[0].id + '/triage';
  await page.route(path, async route => {
    await gate;
    await route.continue();
  }, { times: 1 });
  const sent = page.waitForRequest(request => request.url() === path && request.method() === 'PATCH');
  const saved = page.waitForResponse(response => response.url() === path && response.request().method() === 'PATCH');
  try {
    await drawer(page).getByRole('button', { name: 'Update Lifecycle' }).click();
    await sent;
    await nav(page).getByRole('button', { name: 'Overview', exact: true }).click();
    await overview(page, totalOpen);
  } finally { release(); }
  expect((await saved).ok()).toBe(true);
  await overview(page, totalOpen - 1);
  await expect(drawer(page)).toHaveCount(0);
});
