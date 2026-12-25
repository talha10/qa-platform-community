import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { signInToIsolatedWorkspace } from './isolated-workspace';

const SCREENS = [
  { slug: 'overview', navLabel: 'Overview', headingOrText: 'Quality Engineering Overview' },
  { slug: 'projects', navLabel: 'Projects', headingOrText: 'Projects' },
  { slug: 'run-builder', navLabel: 'Website Audits', headingOrText: 'Target & Project' },
  { slug: 'runs', navLabel: 'Runs & Reports', headingOrText: 'Runs' },
  { slug: 'findings', navLabel: 'Findings & Retests', headingOrText: 'Findings' },
  { slug: 'api-testing', navLabel: 'API & Database', headingOrText: 'API' },
  { slug: 'security', navLabel: 'Security', headingOrText: 'Security' },
  { slug: 'capabilities', navLabel: 'Runners & Engines', headingOrText: 'Live Engine Capabilities' },
  { slug: 'organization', navLabel: 'Organization', headingOrText: 'Workspace membership' },
  { slug: 'functional', navLabel: 'Functional Tests', headingOrText: 'Test Suites' },
  { slug: 'load-testing', navLabel: 'Performance & Load', headingOrText: 'Performance & Load' },
  { slug: 'monitoring', navLabel: 'Monitoring', headingOrText: 'Monitoring & Uptime Overview' },
] as const;

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

test('Phase 7C Dashboard Usability & Responsive Screenshots', async ({ page }, testInfo) => {
  test.setTimeout(180000);
  const SCREENSHOT_DIR = testInfo.outputPath('screenshots');
  mkdirSync(SCREENSHOT_DIR, { recursive: true });

  const pageErrors: string[] = [];
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await signInToIsolatedWorkspace(page);

  await expect(page.getByRole('heading', { name: 'Quality Engineering Overview', exact: true })).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('Online Runners', { exact: true })).toBeVisible({ timeout: 15000 });

  for (const screen of SCREENS) {
    await page.setViewportSize({ width: 1440, height: 900 });
    const escaped = screen.navLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    await page.getByLabel('Workspace navigation').getByRole('button', { name: new RegExp(`^${escaped}`) }).click();
    await expect(page.getByText(screen.headingOrText, { exact: false }).first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);

    if (screen.slug === 'run-builder') {
      const project = page.getByLabel('Project', { exact: true });
      const fixture = project.locator('option').filter({ hasText: /^Local Fixture Web App/ });
      await expect(fixture).toHaveCount(1);
      const projectId = await fixture.getAttribute('value');
      if (!projectId) throw new Error('Missing the seeded fixture project ID.');
      await project.selectOption(projectId);
      await expect(page.getByLabel('Authorized Environment').locator('option:checked')).toContainText('http://127.0.0.1:13100');
    }
    if (screen.slug === 'overview' || screen.slug === 'run-builder') {
      // Next keeps an empty live region outside the app even before a route change.
      // Check every application alert and any announcement with content.
      await expect(page.getByRole('alert').and(page.locator(':not(#__next-route-announcer__:empty)'))).toHaveCount(0);
      await page.evaluate(async () => { await document.fonts.ready; });
    }
    await page.screenshot({
      path: join(SCREENSHOT_DIR, `${screen.slug}-desktop.png`),
      fullPage: true,
      animations: 'disabled',
    });
  }

  const theme = page.getByRole('button', { name: /^Theme:/ });
  await theme.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await theme.click();
  await expect(theme).toHaveAccessibleName(/System/);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open navigation' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('banner').getByRole('button', { name: 'Close navigation' })).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Open navigation' })).toHaveAttribute('aria-expanded', 'false');

  // Verify Tablet & Mobile responsive layouts and capture representative screenshots
  for (const vp of VIEWPORTS.slice(1)) {
    await page.setViewportSize({ width: vp.width, height: vp.height });

    for (const screen of [SCREENS[0], SCREENS[1], SCREENS[5]]) {
      const openNavBtn = page.getByRole('button', { name: 'Open navigation' });
      if (await openNavBtn.isVisible()) {
        await openNavBtn.click();
      }
      const escaped = screen.navLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      await page.getByLabel('Workspace navigation').getByRole('button', { name: new RegExp(`^${escaped}`) }).click();
      await expect(page.getByText(screen.headingOrText, { exact: false }).first()).toBeVisible({ timeout: 10000 });
      await expect(openNavBtn).toHaveAttribute('aria-expanded', 'false');

      const hasHorizontalOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 2,
      );
      expect(hasHorizontalOverflow).toBe(false);

      await page.screenshot({
        path: join(SCREENSHOT_DIR, `${screen.slug}-${vp.name}.png`),
        fullPage: true,
        animations: 'disabled',
      });
    }
  }

  expect(pageErrors).toEqual([]);
});
