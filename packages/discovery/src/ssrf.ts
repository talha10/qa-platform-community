import { lookup } from 'node:dns/promises';
import net from 'node:net';

export interface EgressPolicy {
  allowedOrigins: string[];
  allowPrivateTargets: boolean;
  allowedLocalOrigins?: string[];
  allowedPathGroups?: string[][];
  excludedPaths?: string[];
}

export function isPrivateOrReservedIp(ip: string): boolean {
  let normalized = ip.trim().toLowerCase();
  // Handle IPv4-mapped IPv6 like ::ffff:127.0.0.1
  if (normalized.startsWith('::ffff:')) {
    const v4 = normalized.slice(7);
    if (net.isIPv4(v4)) {
      normalized = v4;
    }
  }

  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    const [a = 0, b = 0] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a >= 224) return true; // multicast/reserved
    return false;
  }

  if (net.isIPv6(normalized)) {
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('fe80:')) return true; // link-local
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA
    if (normalized.startsWith('ff')) return true; // multicast
    return false;
  }

  return true;
}

export async function validateTargetUrl(
  rawUrl: string,
  policy: EgressPolicy,
): Promise<{ ok: true; url: URL } | { ok: false; reason: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `forbidden_scheme:${parsed.protocol}` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'url_credentials_forbidden' };
  }

  const origin = parsed.origin.toLowerCase();
  const allowedSet = new Set(policy.allowedOrigins.map((o) => o.toLowerCase()));
  if (!allowedSet.has(origin)) {
    return { ok: false, reason: `out_of_scope_origin:${origin}` };
  }
  // Compare only whole path segments, including on redirects and browser subresources.
  const matches = (path: string) => parsed.pathname === path ||
    parsed.pathname.startsWith(path.endsWith('/') ? path : `${path}/`);
  if (policy.allowedPathGroups?.some((paths) => paths.length > 0 && !paths.some(matches))
    || policy.excludedPaths?.some(matches)) {
    return { ok: false, reason: 'out_of_scope_path' };
  }

  const hostname = parsed.hostname.toLowerCase();
  const localAllowSet = new Set((policy.allowedLocalOrigins ?? []).map((o) => o.toLowerCase()));
  const explicitlyAllowedLocal = policy.allowPrivateTargets && localAllowSet.has(origin);

  // Direct IP literal check
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname) && !explicitlyAllowedLocal) {
      return { ok: false, reason: `private_ip_blocked:${hostname}` };
    }
    return { ok: true, url: parsed };
  }

  if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    if (!explicitlyAllowedLocal) {
      return { ok: false, reason: `private_host_blocked:${hostname}` };
    }
    return { ok: true, url: parsed };
  }

  // DNS resolution check against SSRF / rebinding
  try {
    const records = await lookup(hostname, { all: true });
    if (records.length === 0) {
      return { ok: false, reason: 'dns_no_records' };
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address) && !explicitlyAllowedLocal) {
        return { ok: false, reason: `private_dns_blocked:${rec.address}` };
      }
    }
  } catch {
    return { ok: false, reason: 'dns_resolution_failed' };
  }

  return { ok: true, url: parsed };
}

export async function safeFetch(
  rawUrl: string,
  policy: EgressPolicy,
  init?: RequestInit & { maxRedirects?: number },
): Promise<Response> {
  const maxRedirects = init?.maxRedirects ?? 5;
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const check = await validateTargetUrl(currentUrl, policy);
    if (!check.ok) {
      throw new Error(`SSRF/egress policy blocked: ${check.reason}`);
    }

    const res = await fetch(check.url.toString(), {
      ...init,
      redirect: 'manual',
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) return res;
      if (hop === maxRedirects) {
        throw new Error(`Exceeded max redirects (${maxRedirects})`);
      }
      currentUrl = new URL(location, check.url).toString();
      continue;
    }

    return res;
  }

  throw new Error('Unexpected redirect loop');
}
