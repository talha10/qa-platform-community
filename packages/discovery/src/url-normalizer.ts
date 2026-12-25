const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'mc_cid',
  'mc_eid',
]);

const DESTRUCTIVE_PATH_TOKENS = [
  '/logout',
  '/log-out',
  '/signout',
  '/sign-out',
  '/delete',
  '/destroy',
  '/checkout',
  '/pay',
  '/purchase',
];

export function normalizePageUrl(rawUrl: string, baseUrl?: string): URL | null {
  try {
    const parsed = baseUrl ? new URL(rawUrl, baseUrl) : new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    parsed.hash = '';
    parsed.protocol = parsed.protocol.toLowerCase();
    parsed.hostname = parsed.hostname.toLowerCase();
    if ((parsed.protocol === 'http:' && parsed.port === '80') || (parsed.protocol === 'https:' && parsed.port === '443')) {
      parsed.port = '';
    }
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (TRACKING_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    // Sort remaining query params deterministically while preserving values
    parsed.searchParams.sort();
    return parsed;
  } catch {
    return null;
  }
}

export function buildSemanticKey(url: URL, roleKey = 'anonymous'): string {
  return `${roleKey}|${url.toString()}`;
}

export function isDestructiveUrl(url: URL): boolean {
  const lower = url.pathname.toLowerCase();
  return DESTRUCTIVE_PATH_TOKENS.some((tok) => lower === tok || lower.startsWith(`${tok}/`));
}

export function matchesPathScope(url: URL, allowedPaths: string[], excludes: string[]): boolean {
  const p = url.pathname;
  for (const ex of excludes) {
    if (!ex) continue;
    if (p.startsWith(ex)) return false;
  }
  if (allowedPaths.length === 0) return true;
  return allowedPaths.some((ap) => p.startsWith(ap));
}
