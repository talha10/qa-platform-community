import { expect, test } from '@playwright/test';
import { createIsolatedFixtureProject, signInToIsolatedWorkspace } from './isolated-workspace';

test('keeps performance and security navigation independent through refresh and history', async ({ page }) => {
  await signInToIsolatedWorkspace(page);
  const nav = page.getByLabel('Workspace navigation');
  const performance = page.getByRole('heading', { name: 'Performance lab', exact: true });
  const security = page.getByRole('heading', { name: 'Security workspace', exact: true });
  await nav.getByRole('button', { name: 'Performance & Load', exact: true }).click();
  await expect(performance).toBeVisible();
  await nav.getByRole('button', { name: 'Security', exact: true }).click();
  await expect(security).toBeVisible();
  await expect(performance).toHaveCount(0);
  await page.reload();
  await expect(security).toBeVisible();
  await page.goBack();
  await expect(performance).toBeVisible();
  await expect(security).toHaveCount(0);
  await page.goForward();
  await expect(security).toBeVisible();
});

test('cancels a live fixture navigation and discards late work', async ({ page }) => {
  await signInToIsolatedWorkspace(page);
  const api = 'http://127.0.0.1:14000/api/v1';
  const target = 'http://127.0.0.1:13100';
  const { project, environment } = await createIsolatedFixtureProject(page, 'cancel-audit-v1', 'Cancel fixture');
  const plan = { projectId: project.id, environmentId: environment.id, modules: ['html_seo'], scope: {
    mode: 'EXACT_URL', seeds: [`${target}/cancel-fixture`], allowedOrigins: [target], maxPages: 1,
  } };
  const ticket = await (await page.request.post(`${api}/runs/preflight`, { data: plan })).json();
  expect(ticket.valid, JSON.stringify(ticket.issues)).toBe(true);
  const started = await page.request.post(`${api}/runs`, { data: { ...plan, preflightToken: ticket.preflightToken } });
  expect(started.status()).toBe(201);
  const { run } = await started.json();
  const report = async () => (await page.request.get(`${api}/runs/${run.id}/report-detail`)).json();
  // The navigation adds a numeric badge once the initial run list arrives.
  const history = page.getByLabel('Workspace navigation', { exact: true })
    .getByRole('button', { name: /^Runs & Reports(?: [1-9][0-9]*)?$/ });
  await expect(history).toHaveCount(1);
  await expect(history.getByText('Runs & Reports', { exact: true })).toBeVisible();
  await history.click();
  await page.getByRole('textbox', { name: 'Search runs' }).fill(run.id.slice(0, 8));
  await page.getByRole('button', { name: new RegExp(run.id.slice(0, 8)) }).click();
  await expect.poll(async () => (await report()).run.status).toBe('discovering');
  await expect(page.getByText('0 / 1 jobs finished', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel Run', exact: true }).click();
  await expect.poll(async () => (await report()).run.status, { timeout: 20000 }).toBe('cancelled');
  await expect(page.getByText('1 / 1 jobs finished', { exact: true })).toBeVisible();
  const terminal = await report();
  expect(terminal.jobs).toHaveLength(1);
  expect(terminal.jobs[0].state).toBe('cancelled');
  expect(terminal.pages).toHaveLength(0);
  expect(terminal.artifacts).toHaveLength(0);
});
