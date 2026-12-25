import { expect, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';

const api = 'http://127.0.0.1:14000/api/v1';

export function fixtureProjectKey(scenario: string) {
  const hex = createHash('sha256').update(`qa-e2e-project:${scenario}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function createIsolatedFixtureProject(page: Page, scenario: string, name: string, baseUrl = 'http://127.0.0.1:13100') {
  const authResponse = await page.request.get(`${api}/auth/me`);
  const { auth } = await authResponse.json() as { auth: { orgId: string; orgName: string } };
  expect(auth.orgId).toBe(process.env.QA_E2E_ORG_ID);
  expect(auth.orgName).toMatch(/^QA E2E\b/);
  const response = await page.request.post(`${api}/projects`, {
    headers: { 'Idempotency-Key': fixtureProjectKey(scenario) },
    data: { name, baseUrl, type: 'web_app', tags: ['fixture'], allowPrivateNetwork: true },
  });
  expect([200, 201]).toContain(response.status());
  const data = await response.json() as { project: { id: string; tags: string[] }; environment: { id: string; base_url: string } };
  expect(data.project.tags).toContain('fixture');
  return data;
}

export async function signInToIsolatedWorkspace(page: Page) {
  const email = process.env.QA_E2E_EMAIL;
  const password = process.env.QA_E2E_PASSWORD;
  const orgId = process.env.QA_E2E_ORG_ID;
  if (!email || !password || !orgId) {
    throw new Error('Supply QA_E2E_ORG_ID and the matching QA_E2E test credentials for a disposable QA E2E workspace.');
  }

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'QA Platform Sign In' })).toBeVisible();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  const authResponse = page.waitForResponse((response) => response.ok() && response.url().endsWith('/api/v1/auth/me'));
  await page.getByRole('button', { name: 'Sign In' }).click();
  const response = await authResponse;
  const { auth } = await response.json() as { auth: { orgId: string; orgName: string } };
  expect(auth.orgId, 'The login must resolve to the disposable test tenant.').toBe(orgId);
  expect(auth.orgName, 'The tenant name must identify it as a QA E2E workspace.').toMatch(/^QA E2E\b/);
}
