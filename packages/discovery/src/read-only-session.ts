import { parseDocument } from 'htmlparser2';
import { selectOne } from 'css-select';
import type { BrowserContext } from 'playwright';
import type { ReadOnlySession } from '@qa/contracts';
import { validateTargetUrl, type EgressPolicy } from './ssrf.js';
import { isDestructiveUrl } from './url-normalizer.js';

const MAX_PAGE_BYTES = 2 * 1024 * 1024;
export type AuthorizedReadOnlySession = ReadOnlySession & { authorizeRequest?: (signal?: AbortSignal) => Promise<boolean> };

export function isApprovedSessionPage(url: URL, origin: string, pages: readonly string[]): boolean {
  return url.hostname === '127.0.0.1' && url.origin === origin && !url.username && !url.password &&
    !url.search && !url.hash && pages.includes(url.pathname) && !isDestructiveUrl(url);
}

async function readPage(session: AuthorizedReadOnlySession, url: URL, policy: EgressPolicy, signal?: AbortSignal) {
  if (!isApprovedSessionPage(url, session.origin, session.approvedPages) || Date.parse(session.expiresAt) <= Date.now()) return null;
  const target = await validateTargetUrl(url.href, policy);
  if (!target.ok) return null;
  if (session.authorizeRequest && !await session.authorizeRequest(signal)) return null;
  if (signal?.aborted || Date.parse(session.expiresAt) <= Date.now()) return null;
  const timeout = AbortSignal.timeout(Math.min(8000, Math.max(1, Date.parse(session.expiresAt) - Date.now())));
  const response = await fetch(target.url, {
    redirect: 'manual', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { Cookie: `${session.cookieName}=${session.cookieValue}`, Accept: 'text/html' },
  });
  const contentType = response.headers.get('content-type') ?? '';
  if (!response.ok || !contentType.toLowerCase().startsWith('text/html') || !response.body) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_PAGE_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return { body: Buffer.concat(chunks), status: response.status, contentType };
}

export async function verifyReadOnlySession(session: AuthorizedReadOnlySession, policy: EgressPolicy, signal?: AbortSignal): Promise<boolean> {
  try {
    const page = await readPage(session, new URL(session.verificationUrl), policy, signal);
    return Boolean(page && selectOne(session.marker, parseDocument(page.body.toString('utf8')).children));
  } catch {
    return false;
  }
}

/** The browser receives HTML only. The session header stays in the validated HTTP transport. */
export async function bindReadOnlySession(context: BrowserContext, session: AuthorizedReadOnlySession, policy: EgressPolicy, budget: number, signal?: AbortSignal, allowInstrumentedEvaluation = false) {
  const sandbox = allowInstrumentedEvaluation || session.inlineScriptSha256 ? 'allow-same-origin allow-scripts' : 'allow-same-origin';
  const scripts = session.inlineScriptSha256 ? `'sha256-${session.inlineScriptSha256}'` : "'none'";
  let remaining = budget;
  await context.route('**/*', async (route) => {
    const request = route.request();
    if (request.method() !== 'GET' || !request.isNavigationRequest() || remaining <= 0) {
      await route.abort('blockedbyclient');
      return;
    }
    remaining--;
    const result = await readPage(session, new URL(request.url()), policy, signal).catch(() => null);
    if (!result) {
      await route.fulfill({ status: 403, body: 'Protected page unavailable.' });
      return;
    }
    await route.fulfill({
      status: result.status, contentType: result.contentType, body: result.body,
      headers: {
        'Content-Security-Policy': `default-src 'none'; script-src ${scripts}; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; sandbox ${sandbox}`,
        'Referrer-Policy': 'no-referrer',
      },
    });
  });
  await context.routeWebSocket('**/*', (socket) => socket.close());
}
