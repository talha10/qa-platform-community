import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { SecurityConfidence, SecurityProfile, Severity } from '@qa/contracts';
import { safeFetch, validateTargetUrl, type EgressPolicy } from '@qa/discovery';
import { redactHeaders, redactText, redactUrl } from '@qa/evidence';

const execFileAsync = promisify(execFile);

export const PASSIVE_BASELINE_LIMITATION =
  'Passive baseline only; does not prove exploitability or replace penetration testing';

export type SecurityToolName =
  | 'zap'
  | 'nuclei'
  | 'trivy'
  | 'gitleaks'
  | 'semgrep'
  | 'testssl.sh';

export interface SecurityToolStatus {
  tool: SecurityToolName;
  available: boolean;
  version: string | null;
  reason: string | null;
  installPrerequisite: string;
}

export interface SecurityFinding {
  ruleId: string;
  cweId: string;
  category: 'security';
  severity: Severity;
  confidence: SecurityConfidence;
  title: string;
  description: string;
  remediation: string;
  url: string;
  evidence: string;
  limitation: string;
}

export interface PassiveSecurityBaselineResult {
  profile: 'passive_baseline';
  status: 'completed' | 'blocked_ssrf' | 'error';
  targetUrl: string;
  finalUrl: string | null;
  statusCode: number | null;
  headers: Record<string, string>;
  findings: SecurityFinding[];
  limitation: string;
  error: string | null;
  checkedAt: string;
}

export interface ActiveOrRepoSecurityScanParams {
  targetUrl?: string;
  repoPath?: string;
  egressPolicy?: EgressPolicy;
  allowActiveSecurity?: boolean;
  tool?: SecurityToolName;
  timeoutMs?: number;
}

export interface ActiveOrRepoSecurityScanResult {
  profile: SecurityProfile;
  status: 'completed' | 'blocked_unauthorized' | 'unavailable' | 'error';
  tool: SecurityToolName | 'passive_http';
  reason: string | null;
  installPrerequisite: string | null;
  findings: SecurityFinding[];
  limitation: string;
  checkedAt: string;
}

interface ToolSpec {
  tool: SecurityToolName;
  args: string[];
  installPrerequisite: string;
}

const SECURITY_TOOL_SPECS: ToolSpec[] = [
  {
    tool: 'zap',
    args: ['-version'],
    installPrerequisite:
      'Install OWASP ZAP (https://www.zaproxy.org/download/) and ensure `zap` is on PATH.',
  },
  {
    tool: 'nuclei',
    args: ['-version'],
    installPrerequisite:
      'Install Nuclei (`go install -v github.com/projectdiscovery/nuclei/v3/cmd/nuclei@latest` or https://github.com/projectdiscovery/nuclei/releases) and ensure `nuclei` is on PATH.',
  },
  {
    tool: 'trivy',
    args: ['--version'],
    installPrerequisite:
      'Install Trivy (https://aquasecurity.github.io/trivy/latest/getting-started/installation/) and ensure `trivy` is on PATH.',
  },
  {
    tool: 'gitleaks',
    args: ['version'],
    installPrerequisite:
      'Install Gitleaks (https://github.com/gitleaks/gitleaks#installing) and ensure `gitleaks` is on PATH.',
  },
  {
    tool: 'semgrep',
    args: ['--version'],
    installPrerequisite:
      'Install Semgrep (`pip install semgrep` or https://semgrep.dev/docs/getting-started/) and ensure `semgrep` is on PATH.',
  },
  {
    tool: 'testssl.sh',
    args: ['--version'],
    installPrerequisite:
      'Install testssl.sh (https://testssl.sh/) and ensure `testssl.sh` is on PATH.',
  },
];

function extractVersionLine(stdout: string, stderr: string): string | null {
  const combined = `${stdout}\n${stderr}`.trim();
  if (!combined) return null;
  const firstLine = combined.split(/\r?\n/)[0]?.trim() ?? '';
  return firstLine ? firstLine.slice(0, 120) : null;
}

export async function detectSecurityTools(
  timeoutMs = 3000,
): Promise<SecurityToolStatus[]> {
  const results = await Promise.all(
    SECURITY_TOOL_SPECS.map(async (spec): Promise<SecurityToolStatus> => {
      try {
        const { stdout, stderr } = await execFileAsync(spec.tool, spec.args, {
          timeout: timeoutMs,
          shell: false,
          maxBuffer: 256 * 1024,
        });
        return {
          tool: spec.tool,
          available: true,
          version: extractVersionLine(stdout, stderr),
          reason: null,
          installPrerequisite: spec.installPrerequisite,
        };
      } catch (err) {
        return {
          tool: spec.tool,
          available: false,
          version: null,
          reason: redactText((err as Error).message).slice(0, 200),
          installPrerequisite: spec.installPrerequisite,
        };
      }
    }),
  );

  return results;
}

function getSetCookieHeaders(headers: Headers): string[] {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof withGetSetCookie.getSetCookie === 'function') {
    return withGetSetCookie.getSetCookie();
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

function makeFinding(
  params: Omit<SecurityFinding, 'category' | 'confidence' | 'limitation'>,
): SecurityFinding {
  return {
    ...params,
    category: 'security',
    confidence: 'scanner_observation',
    limitation: PASSIVE_BASELINE_LIMITATION,
  };
}

function inspectCookies(
  setCookieHeaders: string[],
  finalUrl: string,
  isHttps: boolean,
): SecurityFinding[] {
  const findings: SecurityFinding[] = [];

  for (const rawCookie of setCookieHeaders) {
    const parts = rawCookie.split(';').map((p) => p.trim());
    const namePair = parts[0] ?? '';
    const eqIdx = namePair.indexOf('=');
    const cookieName = (eqIdx > 0 ? namePair.slice(0, eqIdx) : namePair).trim() || '<unnamed>';
    const attrs = new Set(parts.slice(1).map((p) => p.toLowerCase()));

    const missing: string[] = [];
    if (!attrs.has('httponly')) {
      missing.push('HttpOnly');
    }
    if (!attrs.has('secure')) {
      missing.push('Secure');
    }
    const hasSameSite = Array.from(attrs).some((a) => a.startsWith('samesite='));
    if (!hasSameSite) {
      missing.push('SameSite');
    }

    if (missing.length > 0) {
      const severity: Severity =
        !attrs.has('secure') && isHttps ? 'high' : 'medium';
      findings.push(
        makeFinding({
          ruleId: 'passive-insecure-cookie',
          cweId: 'CWE-614',
          severity,
          title: `Cookie "${cookieName}" missing security attributes (${missing.join(', ')})`,
          description: `Set-Cookie header for "${cookieName}" is missing: ${missing.join(', ')}.`,
          remediation:
            'Set HttpOnly, Secure, and SameSite=Lax or SameSite=Strict on sensitive cookies.',
          url: finalUrl,
          evidence: `Set-Cookie: ${cookieName}=<redacted>; missing [${missing.join(', ')}]`,
        }),
      );
    }
  }

  return findings;
}

export async function runPassiveSecurityBaseline(
  targetUrl: string,
  egressPolicy: EgressPolicy,
  init?: { timeoutMs?: number; signal?: AbortSignal },
): Promise<PassiveSecurityBaselineResult> {
  const checkedAt = new Date().toISOString();
  const safeTargetUrl = redactUrl(targetUrl);

  const controller = new AbortController();
  const timeoutMs = init?.timeoutMs ?? 10000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (init?.signal) {
    if (init.signal.aborted) {
      controller.abort();
    } else {
      init.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
  }

  let res: Response;
  try {
    res = await safeFetch(targetUrl, egressPolicy, {
      method: 'GET',
      signal: controller.signal,
    });
  } catch (err) {
    const msg = (err as Error).message;
    const isBlocked = msg.startsWith('SSRF/egress policy blocked:');
    return {
      profile: 'passive_baseline',
      status: isBlocked ? 'blocked_ssrf' : 'error',
      targetUrl: safeTargetUrl,
      finalUrl: null,
      statusCode: null,
      headers: {},
      findings: [],
      limitation: PASSIVE_BASELINE_LIMITATION,
      error: redactText(msg),
      checkedAt,
    };
  } finally {
    clearTimeout(timer);
  }

  const finalUrl = redactUrl(res.url || targetUrl);
  let parsedFinal: URL;
  try {
    parsedFinal = new URL(res.url || targetUrl);
  } catch {
    parsedFinal = new URL(targetUrl);
  }

  const rawHeadersObj: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    rawHeadersObj[key.toLowerCase()] = value;
  });
  const sanitizedHeaders = redactHeaders(rawHeadersObj);

  const findings: SecurityFinding[] = [];
  const isHttps = parsedFinal.protocol === 'https:';

  // 1. HTTPS vs HTTP (CWE-319)
  if (!isHttps) {
    findings.push(
      makeFinding({
        ruleId: 'passive-insecure-http',
        cweId: 'CWE-319',
        severity: 'high',
        title: 'Target served over unencrypted HTTP',
        description: `The endpoint ${finalUrl} responded over ${parsedFinal.protocol} instead of HTTPS, exposing traffic to interception.`,
        remediation: 'Serve the application exclusively over HTTPS and redirect HTTP requests to HTTPS.',
        url: finalUrl,
        evidence: `protocol=${parsedFinal.protocol}`,
      }),
    );
  }

  // 2. Missing security headers (CWE-693)
  const hsts = res.headers.get('strict-transport-security');
  if (!hsts || !hsts.trim()) {
    findings.push(
      makeFinding({
        ruleId: 'passive-missing-hsts',
        cweId: 'CWE-693',
        severity: 'medium',
        title: 'Missing Strict-Transport-Security (HSTS) header',
        description: 'Response does not include a Strict-Transport-Security header.',
        remediation: 'Add Strict-Transport-Security: max-age=31536000; includeSubDomains over HTTPS.',
        url: finalUrl,
        evidence: 'strict-transport-security header absent',
      }),
    );
  }

  const csp = res.headers.get('content-security-policy');
  if (!csp || !csp.trim()) {
    findings.push(
      makeFinding({
        ruleId: 'passive-missing-csp',
        cweId: 'CWE-693',
        severity: 'medium',
        title: 'Missing Content-Security-Policy (CSP) header',
        description: 'Response does not include a Content-Security-Policy header.',
        remediation: 'Define a restrictive Content-Security-Policy header to mitigate XSS and data injection.',
        url: finalUrl,
        evidence: 'content-security-policy header absent',
      }),
    );
  }

  const xcto = res.headers.get('x-content-type-options');
  if (!xcto || xcto.trim().toLowerCase() !== 'nosniff') {
    findings.push(
      makeFinding({
        ruleId: 'passive-missing-x-content-type-options',
        cweId: 'CWE-693',
        severity: 'low',
        title: 'Missing or invalid X-Content-Type-Options header',
        description: 'Response does not set X-Content-Type-Options: nosniff.',
        remediation: 'Set X-Content-Type-Options: nosniff on all responses.',
        url: finalUrl,
        evidence: xcto ? `x-content-type-options=${xcto}` : 'x-content-type-options header absent',
      }),
    );
  }

  const xfo = res.headers.get('x-frame-options');
  const hasFrameAncestors = Boolean(csp && /frame-ancestors/i.test(csp));
  if ((!xfo || !xfo.trim()) && !hasFrameAncestors) {
    findings.push(
      makeFinding({
        ruleId: 'passive-missing-clickjacking-protection',
        cweId: 'CWE-693',
        severity: 'medium',
        title: 'Missing clickjacking protection (X-Frame-Options or CSP frame-ancestors)',
        description: 'Neither X-Frame-Options nor Content-Security-Policy frame-ancestors directive is set.',
        remediation: "Set Content-Security-Policy: frame-ancestors 'none' (or 'self') and/or X-Frame-Options: DENY.",
        url: finalUrl,
        evidence: 'x-frame-options and CSP frame-ancestors both absent',
      }),
    );
  }

  const referrerPolicy = res.headers.get('referrer-policy');
  if (!referrerPolicy || !referrerPolicy.trim()) {
    findings.push(
      makeFinding({
        ruleId: 'passive-missing-referrer-policy',
        cweId: 'CWE-693',
        severity: 'low',
        title: 'Missing Referrer-Policy header',
        description: 'Response does not include a Referrer-Policy header.',
        remediation: 'Set Referrer-Policy: strict-origin-when-cross-origin or no-referrer.',
        url: finalUrl,
        evidence: 'referrer-policy header absent',
      }),
    );
  }

  // 3. Insecure Set-Cookie attributes (CWE-614)
  findings.push(...inspectCookies(getSetCookieHeaders(res.headers), finalUrl, isHttps));

  // 4. Wildcard CORS (CWE-942)
  const acao = res.headers.get('access-control-allow-origin');
  if (acao && acao.trim() === '*') {
    findings.push(
      makeFinding({
        ruleId: 'passive-wildcard-cors',
        cweId: 'CWE-942',
        severity: 'medium',
        title: 'Wildcard CORS policy (Access-Control-Allow-Origin: *)',
        description: 'Response sets Access-Control-Allow-Origin: *, allowing any origin to read responses.',
        remediation: 'Restrict Access-Control-Allow-Origin to explicit trusted origins when serving sensitive data.',
        url: finalUrl,
        evidence: 'access-control-allow-origin=*',
      }),
    );
  }

  // 5. Server / X-Powered-By version disclosure (CWE-200)
  const serverHeader = res.headers.get('server');
  const poweredByHeader = res.headers.get('x-powered-by');
  const disclosed: string[] = [];
  if (serverHeader && /(\d|\/)/.test(serverHeader)) {
    disclosed.push(`Server: ${redactText(serverHeader)}`);
  }
  if (poweredByHeader && poweredByHeader.trim()) {
    disclosed.push(`X-Powered-By: ${redactText(poweredByHeader)}`);
  }
  if (disclosed.length > 0) {
    findings.push(
      makeFinding({
        ruleId: 'passive-server-version-disclosure',
        cweId: 'CWE-200',
        severity: 'low',
        title: 'Server or technology version disclosure in response headers',
        description: `Response headers disclose server/framework details: ${disclosed.join('; ')}.`,
        remediation: 'Remove X-Powered-By and strip detailed version banners from the Server header.',
        url: finalUrl,
        evidence: disclosed.join('; '),
      }),
    );
  }

  return {
    profile: 'passive_baseline',
    status: 'completed',
    targetUrl: safeTargetUrl,
    finalUrl,
    statusCode: res.status,
    headers: sanitizedHeaders,
    findings,
    limitation: PASSIVE_BASELINE_LIMITATION,
    error: null,
    checkedAt,
  };
}

const PROFILE_DEFAULT_TOOL: Record<Exclude<SecurityProfile, 'passive_baseline'>, SecurityToolName> = {
  dynamic_active: 'nuclei',
  repo_sast_sca: 'semgrep',
  dependency_container: 'trivy',
};

export async function runActiveOrRepoSecurityScan(
  profile: SecurityProfile,
  params: ActiveOrRepoSecurityScanParams,
): Promise<ActiveOrRepoSecurityScanResult> {
  const checkedAt = new Date().toISOString();

  if (profile === 'passive_baseline') {
    if (!params.targetUrl || !params.egressPolicy) {
      return {
        profile,
        status: 'blocked_unauthorized',
        tool: 'passive_http',
        reason: 'targetUrl and egressPolicy are required for passive_baseline.',
        installPrerequisite: null,
        findings: [],
        limitation: PASSIVE_BASELINE_LIMITATION,
        checkedAt,
      };
    }
    const passive = await runPassiveSecurityBaseline(params.targetUrl, params.egressPolicy, {
      timeoutMs: params.timeoutMs,
    });
    return {
      profile,
      status:
        passive.status === 'completed'
          ? 'completed'
          : passive.status === 'blocked_ssrf'
            ? 'blocked_unauthorized'
            : 'error',
      tool: 'passive_http',
      reason: passive.error,
      installPrerequisite: null,
      findings: passive.findings,
      limitation: PASSIVE_BASELINE_LIMITATION,
      checkedAt,
    };
  }

  // Gate dynamic_active strictly on allowActiveSecurity === true
  if (profile === 'dynamic_active' && params.allowActiveSecurity !== true) {
    return {
      profile,
      status: 'blocked_unauthorized',
      tool: params.tool ?? PROFILE_DEFAULT_TOOL.dynamic_active,
      reason: 'Active security scanning requires explicit allowActiveSecurity === true authorization.',
      installPrerequisite: null,
      findings: [],
      limitation: PASSIVE_BASELINE_LIMITATION,
      checkedAt,
    };
  }

  if (profile === 'dynamic_active' && params.targetUrl && params.egressPolicy) {
    const check = await validateTargetUrl(params.targetUrl, params.egressPolicy);
    if (!check.ok) {
      return {
        profile,
        status: 'blocked_unauthorized',
        tool: params.tool ?? PROFILE_DEFAULT_TOOL.dynamic_active,
        reason: `Target blocked by egress policy: ${check.reason}`,
        installPrerequisite: null,
        findings: [],
        limitation: PASSIVE_BASELINE_LIMITATION,
        checkedAt,
      };
    }
  }

  const selectedTool = params.tool ?? PROFILE_DEFAULT_TOOL[profile];
  const statuses = await detectSecurityTools(params.timeoutMs ?? 3000);
  const toolStatus = statuses.find((s) => s.tool === selectedTool);

  if (!toolStatus || !toolStatus.available) {
    return {
      profile,
      status: 'unavailable',
      tool: selectedTool,
      reason: toolStatus?.reason ?? `Security tool "${selectedTool}" is not installed.`,
      installPrerequisite:
        toolStatus?.installPrerequisite ??
        `Install "${selectedTool}" and ensure it is available on PATH.`,
      findings: [],
      limitation: `${selectedTool} is not installed locally; no scan was executed.`,
      checkedAt,
    };
  }

  return {
    profile,
    status: 'unavailable',
    tool: selectedTool,
    reason: `Tool "${selectedTool}" (${toolStatus.version ?? 'installed'}) detected, but automated execution for profile "${profile}" is not yet wired.`,
    installPrerequisite: toolStatus.installPrerequisite,
    findings: [],
    limitation: `${selectedTool} execution adapter not configured for automated run.`,
    checkedAt,
  };
}
