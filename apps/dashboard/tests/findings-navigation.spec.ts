import { expect, test, type Page } from '@playwright/test';
import { signInToIsolatedWorkspace } from './isolated-workspace';

const api = 'http://127.0.0.1:14000/api/v1';
const list = api + '/findings';
const nav = (page: Page) => page.getByLabel('Workspace navigation');
const triage = (page: Page) => nav(page).getByRole('button', { name: /^Findings & Retests/ });
const overview = (page: Page) => nav(page).getByRole('button', { name: 'Overview', exact: true });
const card = (page: Page) => page.getByRole('button', { name: /^Open Findings\b/ });
const retry = (page: Page) => page.getByRole('button', { name: 'Retry findings', exact: true });

async function signInToEmptyWorkspace(page: Page) {
  const email = process.env.QA_E2E_OTHER_EMAIL;
  const password = process.env.QA_E2E_OTHER_PASSWORD;
  const org = process.env.QA_E2E_OTHER_ORG;
  if (!email || !password || !org) throw new Error('The discarded test database must include a second workspace.');
  expect(org).not.toEqual(process.env.QA_E2E_ORG_ID);
  await page.goto('/');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(card(page).getByText('0', { exact: true })).toBeVisible();
  const me = await page.request.get(api + '/auth/me');
  expect(me.ok()).toBe(true);
  const { auth } = await me.json();
  expect(auth.orgId).toBe(org);
  const response = await page.request.get(list);
  expect(response.ok()).toBe(true);
  expect(await response.json()).toEqual({ workspace: org + ':' + auth.userId, findings: [], hasMore: false });
}

test('empty workspace, failed findings refresh, real retry and persisted zero counts', async ({ page }) => {
  await signInToEmptyWorkspace(page);
  await expect(card(page)).toContainText('No findings recorded');
  // Only the negative response is synthetic. The retry must reach the real API.
  await page.route(list, route => route.fulfill({ status: 503, json: { error: 'Fixture list unavailable' } }), { times: 1 });
  await triage(page).click();
  await expect(page.getByText(/Could not load findings.*Fixture list unavailable/)).toBeVisible();
  await expect(page.getByText('No findings match the current filters.')).toHaveCount(0);
  const recovered = page.waitForResponse(r => r.url() === list && r.request().method() === 'GET');
  await retry(page).click();
  expect((await recovered).status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'Findings & Retests (0)', exact: true })).toBeVisible();
  await expect(retry(page)).toHaveCount(0);
  await overview(page).click();
  await expect(card(page)).toContainText('No findings recorded');
  await page.route(api + '/runs', route => route.fulfill({ status: 503, json: { error: 'Fixture runs unavailable' } }), { times: 1 });
  await triage(page).click();
  await expect(page.getByText(/Could not load findings.*Fixture runs unavailable/)).toBeVisible();
  const runs = page.waitForResponse(r => r.url() === api + '/runs' && r.request().method() === 'GET');
  await retry(page).click();
  expect((await runs).status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'Findings & Retests (0)', exact: true })).toBeVisible();
  await page.route(list, route => route.fulfill({ status: 503, json: { error: 'Fixture metrics unavailable' } }), { times: 1 });
  await overview(page).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not load findings.' })).toContainText('Fixture metrics unavailable');
  await expect(card(page)).toHaveCount(0);
  await retry(page).click();
  await expect(card(page)).toContainText('No findings recorded');
  await page.reload();
  await expect(card(page).getByText('0', { exact: true })).toBeVisible();
});

test('a superseded delayed response cannot replace a newer view during rapid navigation', async ({ page }) => {
  await signInToIsolatedWorkspace(page);
  await expect(card(page)).toBeVisible();
  const expected = await card(page).innerText();
  const requests: string[] = [];
  page.on('request', request => {
    if (request.method() === 'GET' && [list, api + '/projects', api + '/capabilities/registry'].includes(request.url())) {
      requests.push(request.url());
    }
  });
  let release!: () => void;
  let ready!: () => void;
  let complete!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const held = new Promise<void>(resolve => { ready = resolve; });
  const finished = new Promise<void>(resolve => { complete = resolve; });
  await page.route(list, async route => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    ready();
    await gate;
    try {
      // If a cancelled request is allowed to publish, this late fault replaces the current counts.
      await route.fulfill({ status: 503, json: { error: 'Superseded fixture request' } });
    } finally { complete(); }
  }, { times: 1 });
  try {
    await triage(page).click();
    await held;
    await expect(page.getByText('Loading findings…', { exact: true })).toBeVisible();
    const fresh = page.waitForResponse(r => r.url() === list && r.request().method() === 'GET');
    await overview(page).click();
    expect((await fresh).status()).toBe(200);
    await expect(card(page)).toHaveText(expected, { useInnerText: true });
  } finally { release(); }
  await finished;
  await expect(card(page)).toHaveText(expected, { useInnerText: true });
  await expect(page.getByText(/Superseded fixture request/)).toHaveCount(0);
  expect(requests).toEqual([list, list]);
});

test('a pending previous tenant list is discarded when a second tab changes the authenticated workspace', async ({ page }) => {
  await signInToIsolatedWorkspace(page);
  await expect(card(page)).toBeVisible();
  let release!: () => void;
  let ready!: () => void;
  let complete!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const held = new Promise<void>(resolve => { ready = resolve; });
  const finished = new Promise<void>(resolve => { complete = resolve; });
  const previous = await page.request.get(api + '/auth/me');
  const { auth } = await previous.json();
  await page.route(list, async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    expect((await response.json()).workspace).toBe(auth.orgId + ':' + auth.userId);
    ready();
    await gate;
    try { await route.fulfill({ response }); } finally { complete(); }
  }, { times: 1 });
  const second = await page.context().newPage();
  try {
    await triage(page).click();
    await held;
    await expect(page.getByText('Loading findings…', { exact: true })).toBeVisible();
    const logout = await second.request.post(api + '/auth/logout');
    expect(logout.ok()).toBe(true);
    const reauthenticated = page.waitForResponse(r => r.url() === api + '/auth/me' && r.ok());
    await signInToEmptyWorkspace(second);
    expect((await (await reauthenticated).json()).auth.orgId).toEqual(process.env.QA_E2E_OTHER_ORG);
    await expect(card(page).getByText('0', { exact: true })).toBeVisible();
  } finally { release(); }
  await finished;
  await triage(page).click();
  await expect(page.getByRole('heading', { name: 'Findings & Retests (0)', exact: true })).toBeVisible();
  await expect(page.locator('tr[data-finding-id]')).toHaveCount(0);
  await second.close();
});
