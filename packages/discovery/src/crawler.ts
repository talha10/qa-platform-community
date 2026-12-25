import { parseDocument } from 'htmlparser2';
import { selectAll } from 'css-select';
import { textContent } from 'domutils';
import { chromium, type BrowserContext } from 'playwright';
import type { PageRecord, RunScope } from '@qa/contracts';
import { bindReadOnlySession, isApprovedSessionPage, verifyReadOnlySession, type AuthorizedReadOnlySession } from './read-only-session.js';
import { validateTargetUrl, type EgressPolicy } from './ssrf.js';
import {
  buildSemanticKey,
  isDestructiveUrl,
  matchesPathScope,
  normalizePageUrl,
} from './url-normalizer.js';

export interface PageEdgeRecord {
  sourceUrl: string;
  targetUrl: string;
  edgeType: 'link' | 'asset' | 'sitemap';
  anchorText: string | null;
}

export interface AuthLoginConfig {
  roleLabel: string;
  loginUrl: string;
  usernameSelector: string;
  passwordSelector: string;
  submitSelector: string;
  loggedInMarkerSelector: string;
  username: string;
  password: string;
}

export interface DiscoveryResult {
  pages: PageRecord[];
  edges: PageEdgeRecord[];
  budgetTruncated: boolean;
  sitemapErrors: string[];
  authVerified: boolean;
  summary: {
    discovered: number;
    eligible: number;
    excluded: number;
    unreachable: number;
    pendingBudget: number;
  };
}

interface QueueItem {
  url: string;
  depth: number;
  source: PageRecord['discoverySource'];
  referringUrl: string | null;
}

function parseRobotsDisallow(robotsText: string): string[] {
  const disallowed: string[] = [];
  let inStarAgent = false;
  for (const rawLine of robotsText.split(/\r?\n/)) {
    const line = rawLine.split('#')[0]?.trim() ?? '';
    if (!line) continue;
    const lower = line.toLowerCase();
    if (lower.startsWith('user-agent:')) {
      const agent = line.slice('user-agent:'.length).trim();
      inStarAgent = agent === '*';
    } else if (inStarAgent && lower.startsWith('disallow:')) {
      const p = line.slice('disallow:'.length).trim();
      if (p) disallowed.push(p);
    }
  }
  return disallowed;
}

function isDisallowedByRobots(pathname: string, rules: string[]): boolean {
  return rules.some((rule) => pathname.startsWith(rule));
}

export async function runDiscovery(params: {
  inventoryId: string;
  scope: RunScope;
  egressPolicy: EgressPolicy;
  authConfig?: AuthLoginConfig | null;
  readOnlySession?: AuthorizedReadOnlySession;
  signal?: AbortSignal;
}): Promise<DiscoveryResult> {
  const { inventoryId, scope, egressPolicy, authConfig, readOnlySession, signal } = params;
  const roleKey = authConfig?.roleLabel ?? scope.roleContextRef ?? 'anonymous';

  const pagesMap = new Map<string, PageRecord>();
  const edges: PageEdgeRecord[] = [];
  const sitemapErrors: string[] = [];
  const queue: QueueItem[] = [];
  const seenKeys = new Set<string>();

  const startedAt = Date.now();
  let requestCount = 0;
  let eligibleCount = 0;
  let budgetTruncated = false;
  let authVerified = !authConfig;

  const enqueue = (item: QueueItem) => {
    if (readOnlySession && !isApprovedSessionPage(new URL(item.url), readOnlySession.origin, readOnlySession.approvedPages)) return;
    const norm = normalizePageUrl(item.url);
    if (!norm) return;
    const key = buildSemanticKey(norm, roleKey);
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    queue.push({ ...item, url: norm.toString() });
  };

  // Determine initial seeds based on ScopeMode
  if (scope.mode === 'HOME_ONLY' || scope.mode === 'EXACT_URL') {
    if (scope.seeds[0]) {
      enqueue({ url: scope.seeds[0], depth: 0, source: 'seed', referringUrl: null });
    }
  } else if (scope.mode === 'URL_LIST' || scope.mode === 'INVENTORY_SELECTION') {
    const list = scope.mode === 'INVENTORY_SELECTION' || scope.selectedPageUrls.length > 0
      ? scope.selectedPageUrls
      : scope.seeds;
    for (const u of list) {
      enqueue({ url: u, depth: 0, source: 'import', referringUrl: null });
    }
  } else if (scope.mode !== 'SITEMAP') {
    for (const u of scope.seeds) {
      enqueue({ url: u, depth: 0, source: 'seed', referringUrl: null });
    }
  }

  // Fetch robots.txt & sitemap.xml when applicable
  let robotsDisallow: string[] = [];
  const primaryOrigin = scope.allowedOrigins[0];
  if (primaryOrigin && (scope.mode === 'FULL_SITE' || scope.mode === 'SITEMAP' || scope.mode === 'AUTHENTICATED')) {
    const robotsCheck = await validateTargetUrl(`${primaryOrigin}/robots.txt`, egressPolicy);
    if (robotsCheck.ok && scope.respectRobotsTxt) {
      try {
        const res = await fetch(robotsCheck.url.toString(), {
          signal: AbortSignal.timeout(5000),
          redirect: 'manual',
        });
        if (res.ok) {
          robotsDisallow = parseRobotsDisallow(await res.text());
        }
      } catch {
        // ignore missing robots.txt
      }
    }

    if (!readOnlySession && (scope.mode === 'FULL_SITE' || scope.mode === 'SITEMAP' || scope.mode === 'AUTHENTICATED')) {
      const sitemapUrl = scope.mode === 'SITEMAP' ? scope.seeds[0] ?? `${primaryOrigin}/sitemap.xml` : `${primaryOrigin}/sitemap.xml`;
      const smCheck = await validateTargetUrl(sitemapUrl, egressPolicy);
      if (smCheck.ok) {
        try {
          const res = await fetch(smCheck.url.toString(), {
            signal: AbortSignal.timeout(8000),
            redirect: 'manual',
          });
          if (res.ok) {
            const xml = await res.text();
            if (xml.length <= 2 * 1024 * 1024) {
              const sitemap = parseDocument(xml, { xmlMode: true });
              let count = 0;
              selectAll('url > loc', sitemap.children, { xmlMode: true }).forEach((el) => {
                if (count >= 1000) return;
                const loc = textContent(el).trim();
                if (loc) {
                  count++;
                  edges.push({ sourceUrl: sitemapUrl, targetUrl: loc, edgeType: 'sitemap', anchorText: null });
                  enqueue({ url: loc, depth: 1, source: 'sitemap', referringUrl: sitemapUrl });
                }
              });
              if (scope.mode === 'SITEMAP' && count === 0) sitemapErrors.push('Sitemap has no supported URL entries');
            } else {
              sitemapErrors.push('Sitemap exceeded 2MB safety limit');
            }
          } else if (scope.mode === 'SITEMAP') {
            sitemapErrors.push(`Sitemap returned HTTP ${res.status}`);
          }
        } catch (err) {
          if (scope.mode === 'SITEMAP') {
            sitemapErrors.push(err instanceof Error && err.name === 'TimeoutError' ? 'Sitemap request timed out' : 'Sitemap request failed');
          }
        }
      } else if (scope.mode === 'SITEMAP') {
        sitemapErrors.push('Sitemap URL was blocked by target policy');
      }
    }
  }

  // Launch Playwright browser for rendered discovery + SSRF route enforcement
  const browser = await chromium.launch({ headless: true });
  const abortBrowser = () => { void browser.close().catch(() => undefined); };
  let context: BrowserContext | null = null;

  try {
    signal?.addEventListener('abort', abortBrowser, { once: true });
    signal?.throwIfAborted();
    context = await browser.newContext({ ignoreHTTPSErrors: false, serviceWorkers: 'block', ...(readOnlySession && { javaScriptEnabled: Boolean(readOnlySession.inlineScriptSha256) }) });

    // Enforce SSRF & egress policy on every browser request/subresource
    if (readOnlySession) {
      authVerified = await verifyReadOnlySession(readOnlySession, egressPolicy, signal);
      await bindReadOnlySession(context, readOnlySession, egressPolicy, scope.maxRequests, signal);
      if (!authVerified) queue.length = 0;
    } else await context.route('**/*', async (route) => {
      const reqUrl = route.request().url();
      if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) {
        await route.continue();
        return;
      }
      const check = await validateTargetUrl(reqUrl, egressPolicy);
      if (!check.ok) {
        await route.abort('blockedbyclient');
        return;
      }
      await route.continue();
    });

    // Perform fixture/target authentication if authConfig is provided
    if (authConfig) {
      const authPage = await context.newPage();
      try {
        const loginCheck = await validateTargetUrl(authConfig.loginUrl, egressPolicy);
        if (!loginCheck.ok) {
          throw new Error(`Auth login URL blocked: ${loginCheck.reason}`);
        }
        await authPage.goto(authConfig.loginUrl, { waitUntil: 'domcontentloaded', timeout: scope.navigationTimeoutMs });
        await authPage.fill(authConfig.usernameSelector, authConfig.username);
        await authPage.fill(authConfig.passwordSelector, authConfig.password);
        await Promise.all([
          authPage.waitForLoadState('domcontentloaded'),
          authPage.click(authConfig.submitSelector),
        ]);
        await authPage.waitForSelector(authConfig.loggedInMarkerSelector, { timeout: 5000 });
        authVerified = true;
      } catch {
        authVerified = false;
      } finally {
        await authPage.close();
      }
    }

    const canRecurse = scope.mode === 'FULL_SITE' || scope.mode === 'AUTHENTICATED';

    while (queue.length > 0) {
      if (signal?.aborted) break;
      if (Date.now() - startedAt > scope.wallTimeMs || requestCount >= scope.maxRequests || eligibleCount >= scope.maxPages) {
        budgetTruncated = true;
        break;
      }

      const item = queue.shift()!;
      const norm = normalizePageUrl(item.url);
      if (!norm) continue;
      const key = buildSemanticKey(norm, roleKey);

      // Depth check
      if (canRecurse && item.depth > scope.maxDepth) {
        pagesMap.set(key, {
          inventoryId,
          requestedUrl: item.url,
          normalizedKey: key,
          finalUrl: null,
          canonicalHint: null,
          roleKey,
          title: null,
          statusCode: null,
          mimeType: null,
          depth: item.depth,
          discoverySource: item.source,
          referringUrl: item.referringUrl,
          disposition: 'pending_budget',
          reason: `Exceeded maxDepth (${scope.maxDepth})`,
          redirects: [],
          visitedAt: null,
        });
        continue;
      }

      // Destructive link check
      if (isDestructiveUrl(norm)) {
        pagesMap.set(key, {
          inventoryId,
          requestedUrl: item.url,
          normalizedKey: key,
          finalUrl: null,
          canonicalHint: null,
          roleKey,
          title: null,
          statusCode: null,
          mimeType: null,
          depth: item.depth,
          discoverySource: item.source,
          referringUrl: item.referringUrl,
          disposition: 'forbidden_action',
          reason: 'Excluded destructive/state-changing path',
          redirects: [],
          visitedAt: null,
        });
        continue;
      }

      // Egress / origin check
      const egressCheck = await validateTargetUrl(norm.toString(), egressPolicy);
      if (!egressCheck.ok) {
        pagesMap.set(key, {
          inventoryId,
          requestedUrl: item.url,
          normalizedKey: key,
          finalUrl: null,
          canonicalHint: null,
          roleKey,
          title: null,
          statusCode: null,
          mimeType: null,
          depth: item.depth,
          discoverySource: item.source,
          referringUrl: item.referringUrl,
          disposition: 'out_of_scope',
          reason: egressCheck.reason,
          redirects: [],
          visitedAt: null,
        });
        continue;
      }

      // Path include/exclude check
      if (!matchesPathScope(norm, scope.allowedPaths, scope.excludes)) {
        pagesMap.set(key, {
          inventoryId,
          requestedUrl: item.url,
          normalizedKey: key,
          finalUrl: null,
          canonicalHint: null,
          roleKey,
          title: null,
          statusCode: null,
          mimeType: null,
          depth: item.depth,
          discoverySource: item.source,
          referringUrl: item.referringUrl,
          disposition: 'out_of_scope',
          reason: 'Path excluded by scope rules',
          redirects: [],
          visitedAt: null,
        });
        continue;
      }

      // Robots check
      if (scope.respectRobotsTxt && isDisallowedByRobots(norm.pathname, robotsDisallow)) {
        pagesMap.set(key, {
          inventoryId,
          requestedUrl: item.url,
          normalizedKey: key,
          finalUrl: null,
          canonicalHint: null,
          roleKey,
          title: null,
          statusCode: null,
          mimeType: null,
          depth: item.depth,
          discoverySource: item.source,
          referringUrl: item.referringUrl,
          disposition: 'blocked_robots',
          reason: 'Disallowed by robots.txt',
          redirects: [],
          visitedAt: null,
        });
        continue;
      }

      // Navigate with Playwright to capture rendered DOM, redirects, status, and SPA links
      requestCount++;
      const page = await context.newPage();
      const redirects: string[] = [];
      page.on('response', (resp) => {
        if (resp.request().isNavigationRequest() && resp.status() >= 300 && resp.status() < 400) {
          redirects.push(`${resp.status()} ${resp.url()}`);
        }
      });

      try {
        const response = await page.goto(norm.toString(), {
          waitUntil: 'networkidle',
          timeout: scope.navigationTimeoutMs,
        });
        const statusCode = response?.status() ?? null;
        const mimeType = response?.headers()['content-type']?.split(';')[0]?.trim() ?? null;
        const finalUrl = page.url();

        // Check if redirected out of scope
        const finalCheck = await validateTargetUrl(finalUrl, egressPolicy);
        if (!finalCheck.ok) {
          pagesMap.set(key, {
            inventoryId,
            requestedUrl: item.url,
            normalizedKey: key,
            finalUrl,
            canonicalHint: null,
            roleKey,
            title: null,
            statusCode,
            mimeType,
            depth: item.depth,
            discoverySource: item.source,
            referringUrl: item.referringUrl,
            disposition: 'out_of_scope',
            reason: `Redirected out of scope: ${finalCheck.reason}`,
            redirects,
            visitedAt: new Date().toISOString(),
          });
          continue;
        }

        if (mimeType && !mimeType.includes('html') && !mimeType.includes('xhtml')) {
          pagesMap.set(key, {
            inventoryId,
            requestedUrl: item.url,
            normalizedKey: key,
            finalUrl,
            canonicalHint: null,
            roleKey,
            title: null,
            statusCode,
            mimeType,
            depth: item.depth,
            discoverySource: item.source,
            referringUrl: item.referringUrl,
            disposition: 'non_html',
            reason: `Non-HTML content-type: ${mimeType}`,
            redirects,
            visitedAt: new Date().toISOString(),
          });
          continue;
        }

        const title = readOnlySession ? null : (await page.title()) || null;
        const extracted = await page.evaluate(() => {
          const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? null;
          const anchors = Array.from(document.querySelectorAll('a[href]')).map((a) => ({
            href: a.getAttribute('href') ?? '',
            text: (a.textContent ?? '').trim().slice(0, 120),
          }));
          return { canonical, anchors };
        });

        const isErrorStatus = statusCode !== null && statusCode >= 400;
        const disposition =
          statusCode === 401 || statusCode === 403
            ? 'auth_required'
            : isErrorStatus
              ? 'unreachable'
              : 'eligible';

        if (disposition === 'eligible') {
          eligibleCount++;
        }

        pagesMap.set(key, {
          inventoryId,
          requestedUrl: item.url,
          normalizedKey: key,
          finalUrl,
          canonicalHint: readOnlySession ? null : extracted.canonical,
          roleKey,
          title,
          statusCode,
          mimeType,
          depth: item.depth,
          discoverySource: item.source,
          referringUrl: item.referringUrl,
          disposition,
          reason: isErrorStatus ? `HTTP ${statusCode}` : null,
          redirects,
          visitedAt: new Date().toISOString(),
        });

        // Record edges & enqueue internal links when recursive discovery is enabled
        for (const a of extracted.anchors) {
          if (!a.href || a.href.startsWith('#') || a.href.startsWith('mailto:') || a.href.startsWith('tel:')) {
            continue;
          }
          const resolved = normalizePageUrl(a.href, finalUrl);
          if (!resolved) continue;
          if (readOnlySession && !isApprovedSessionPage(new URL(a.href, finalUrl), readOnlySession.origin, readOnlySession.approvedPages)) continue;
          const targetStr = resolved.toString();
          edges.push({
            sourceUrl: finalUrl,
            targetUrl: targetStr,
            edgeType: 'link',
            anchorText: readOnlySession ? null : a.text || null,
          });
          if (canRecurse && disposition === 'eligible') {
            enqueue({
              url: targetStr,
              depth: item.depth + 1,
              source: 'rendered_link',
              referringUrl: finalUrl,
            });
          }
        }
      } catch (err) {
        const msg = (err as Error).message;
        const isTimeout = msg.toLowerCase().includes('timeout');
        const isBlocked = msg.includes('ERR_FAILED') || msg.includes('blockedbyclient');
        pagesMap.set(key, {
          inventoryId,
          requestedUrl: item.url,
          normalizedKey: key,
          finalUrl: null,
          canonicalHint: null,
          roleKey,
          title: null,
          statusCode: null,
          mimeType: null,
          depth: item.depth,
          discoverySource: item.source,
          referringUrl: item.referringUrl,
          disposition: isTimeout ? 'timeout' : isBlocked ? 'out_of_scope' : 'error',
          reason: msg.slice(0, 200),
          redirects,
          visitedAt: new Date().toISOString(),
        });
      } finally {
        await page.close();
      }
    }

    // Mark remaining queued items as pending_budget
    for (const rem of queue) {
      const norm = normalizePageUrl(rem.url);
      if (!norm) continue;
      const key = buildSemanticKey(norm, roleKey);
      if (!pagesMap.has(key)) {
        pagesMap.set(key, {
          inventoryId,
          requestedUrl: rem.url,
          normalizedKey: key,
          finalUrl: null,
          canonicalHint: null,
          roleKey,
          title: null,
          statusCode: null,
          mimeType: null,
          depth: rem.depth,
          discoverySource: rem.source,
          referringUrl: rem.referringUrl,
          disposition: 'pending_budget',
          reason: 'Crawl stopped by page/request/time budget',
          redirects: [],
          visitedAt: null,
        });
      }
    }
  } finally {
    if (context) await context.close().catch(() => undefined);
    signal?.removeEventListener('abort', abortBrowser);
    await browser.close().catch(() => undefined);
  }

  const pages = Array.from(pagesMap.values());
  return {
    pages,
    edges,
    budgetTruncated,
    sitemapErrors,
    authVerified,
    summary: {
      discovered: pages.length,
      eligible: pages.filter((p) => p.disposition === 'eligible').length,
      excluded: pages.filter((p) =>
        ['out_of_scope', 'blocked_robots', 'forbidden_action', 'non_html', 'duplicate_alias'].includes(p.disposition),
      ).length,
      unreachable: pages.filter((p) => ['unreachable', 'timeout', 'error', 'auth_required'].includes(p.disposition)).length,
      pendingBudget: pages.filter((p) => p.disposition === 'pending_budget').length,
    },
  };
}
