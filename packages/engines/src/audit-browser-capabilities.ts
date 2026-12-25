import { chromium, firefox, webkit } from 'playwright';

export async function probeAuditBrowserCapabilities(): Promise<string[]> {
  const drivers = { chromium, firefox, webkit };
  const results = await Promise.all(Object.entries(drivers).map(async ([name, driver]) => {
    try {
      const browser = await driver.launch({ headless: true, timeout: 10_000 });
      const version = browser.version();
      await browser.close();
      return [`playwright_${name}`, `browser_version:${name}:${version}`];
    } catch {
      return [];
    }
  }));
  return results.flat();
}
