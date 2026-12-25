import { expect, test } from '@playwright/test';
import { signInToIsolatedWorkspace } from './isolated-workspace';

const api = 'http://127.0.0.1:14000/api/v1';
const invitations = api + '/tenant/invitations';

test('tenant invitations require a session and stay scoped to the signed-in organization', async ({ page }) => {
  const email = 'qa.invite@example.test';
  const data = { email, role: 'qa_engineer' };
  expect((await page.request.post(invitations, { data })).status()).toBe(401);

  await signInToIsolatedWorkspace(page);
  const me = await page.request.get(api + '/auth/me');
  expect(me.status()).toBe(200);
  const { auth } = await me.json();
  expect(auth).toMatchObject({ role: 'org_owner', orgId: process.env.QA_E2E_ORG_ID });
  expect(auth).not.toHaveProperty('isPlatformSuperadmin');
  expect(auth).not.toHaveProperty('isPlatformOperator');

  const nav = page.getByLabel('Workspace navigation');
  await nav.getByRole('button', { name: 'Organization', exact: true }).click();
  const organization = page.getByRole('region', { name: 'Workspace membership' });
  await expect(organization.getByText(auth.orgName, { exact: true })).toBeVisible();
  await expect(organization.getByText(auth.email, { exact: true })).toBeVisible();
  await expect(organization.getByText('org_owner', { exact: true })).toBeVisible();
  await expect(organization.getByLabel('Member role')).toHaveValue('qa_engineer');
  await organization.getByLabel('Member email').fill(email);
  const created = page.waitForResponse(response =>
    response.request().method() === 'POST' && response.url() === invitations);
  await organization.getByRole('button', { name: 'Create invitation' }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const { invitation } = await response.json();
  expect(invitation).toMatchObject({ ...data, org_id: auth.orgId });
  const status = organization.getByRole('status');
  await expect(status).toHaveText('Invitation created for qa.invite@example.test as qa_engineer.');

  for (const [width, height] of [[768, 1024], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await expect(status).toBeVisible();
    await expect(organization.getByLabel('Member email')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2)).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'QA Platform Sign In' })).toBeVisible();
  await expect(page.getByLabel('Password')).toHaveValue('');
  await expect(page.getByRole('region', { name: 'Workspace membership' })).toHaveCount(0);
  expect((await page.request.get(api + '/auth/me')).status()).toBe(401);
  expect((await page.request.post(invitations, { data })).status()).toBe(401);
});

test('workspace navigation and startup have no reserved features or requests', async ({ page }) => {
  const excluded = [
    'providers', 'ai-eval/datasets', 'ai-eval/runs', 'plugins', 'integrations',
    'mcp/connections', 'mobile/capabilities', 'mobile/apps', 'webhooks', 'tenant/quotas',
    'superadmin/overview', 'superadmin/tenants', 'superadmin/users', 'superadmin/plans', 'superadmin/executions',
  ];
  const requested: string[] = [];
  page.on('request', request => {
    const route = new URL(request.url()).pathname;
    if (/^\/api\/v1\/(providers|ai-eval|plugins|integrations|mcp\/connections|mobile|webhooks|tenant\/(quotas|support-access)|superadmin|runners\/enroll)(\/|$)/.test(route)) {
      requested.push(route);
    }
  });
  await signInToIsolatedWorkspace(page);
  await expect(page.getByText('Online Runners', { exact: true })).toBeVisible();
  const nav = page.getByLabel('Workspace navigation');
  await expect(nav.getByRole('button', { name: /Mobile QA|AI Evaluations|Integrations|Administration|Explorer/i })).toHaveCount(0);
  await nav.getByRole('button', { name: 'Organization', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Workspace membership' })).toBeVisible();
  await expect(page.getByText(/Active Tenants|Tenant Administration|Global Feature Flags|Runner Fleet|Tenant Quotas/)).toHaveCount(0);
  await page.goto('/#superadmin');
  await expect(page.getByRole('heading', { name: 'Quality Engineering Overview', exact: true })).toBeVisible();
  expect(requested).toEqual([]);

  for (const path of excluded) {
    expect((await page.request.get(api + '/' + path)).status(), path).toBe(404);
  }
  for (const path of ['tenant/support-access', 'runners/enroll']) {
    expect((await page.request.post(api + '/' + path, { data: {} })).status(), path).toBe(404);
  }
});
