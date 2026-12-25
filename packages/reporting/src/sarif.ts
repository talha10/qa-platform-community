import { redactText, redactUrl } from '@qa/evidence';

export interface SarifScanMeta {
  toolName?: string;
  toolVersion?: string;
  informationUri?: string;
  startedAt?: string;
  endedAt?: string;
  executionSuccessful?: boolean;
}

export interface SarifSecurityFinding {
  ruleId: string;
  title: string;
  description: string;
  remediation?: string;
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info' | string;
  confidence?: string;
  cweId?: string | null;
  category?: string;
  url?: string;
  affectedUrls?: string[];
  limitation?: string | null;
}

export interface SarifLog {
  $schema: string;
  version: '2.1.0';
  runs: Array<{
    tool: {
      driver: {
        name: string;
        version: string;
        informationUri?: string;
        rules: Array<{
          id: string;
          name: string;
          shortDescription: { text: string };
          fullDescription: { text: string };
          help?: { text: string };
          properties: {
            cweId: string | null;
            category: string;
          };
        }>;
      };
    };
    invocations?: Array<{
      executionSuccessful: boolean;
      startTimeUtc?: string;
      endTimeUtc?: string;
    }>;
    results: Array<{
      ruleId: string;
      level: 'error' | 'warning' | 'note';
      message: { text: string };
      locations: Array<{
        physicalLocation: {
          artifactLocation: {
            uri: string;
          };
        };
      }>;
      properties: {
        cweId: string | null;
        severity: string;
        confidence: string;
        remediation?: string;
        limitation?: string;
      };
    }>;
  }>;
}

const SARIF_SCHEMA_2_1_0 =
  'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json';

function mapSeverityToSarifLevel(severity: string): 'error' | 'warning' | 'note' {
  const normalized = severity.toLowerCase();
  if (normalized === 'critical' || normalized === 'high') {
    return 'error';
  }
  if (normalized === 'medium') {
    return 'warning';
  }
  return 'note';
}

export function buildSecuritySarif(
  scanMeta: SarifScanMeta,
  findings: SarifSecurityFinding[],
): SarifLog {
  const rulesMap = new Map<
    string,
    SarifLog['runs'][number]['tool']['driver']['rules'][number]
  >();

  for (const f of findings) {
    if (!rulesMap.has(f.ruleId)) {
      rulesMap.set(f.ruleId, {
        id: f.ruleId,
        name: redactText(f.title),
        shortDescription: { text: redactText(f.title) },
        fullDescription: { text: redactText(f.description) },
        ...(f.remediation ? { help: { text: redactText(f.remediation) } } : {}),
        properties: {
          cweId: f.cweId ?? null,
          category: f.category ?? 'security',
        },
      });
    }
  }

  const results: SarifLog['runs'][number]['results'] = findings.map((f) => {
    const rawUrls = f.url ? [f.url] : (f.affectedUrls ?? []);
    const locations = rawUrls.map((u) => ({
      physicalLocation: {
        artifactLocation: {
          uri: redactUrl(u),
        },
      },
    }));

    return {
      ruleId: f.ruleId,
      level: mapSeverityToSarifLevel(f.severity),
      message: {
        text: redactText(f.description ? `${f.title}: ${f.description}` : f.title),
      },
      locations,
      properties: {
        cweId: f.cweId ?? null,
        severity: f.severity,
        confidence: f.confidence ?? 'scanner_observation',
        ...(f.remediation ? { remediation: redactText(f.remediation) } : {}),
        ...(f.limitation ? { limitation: redactText(f.limitation) } : {}),
      },
    };
  });

  const invocation =
    scanMeta.startedAt || scanMeta.endedAt || scanMeta.executionSuccessful !== undefined
      ? [
          {
            executionSuccessful: scanMeta.executionSuccessful ?? true,
            ...(scanMeta.startedAt ? { startTimeUtc: scanMeta.startedAt } : {}),
            ...(scanMeta.endedAt ? { endTimeUtc: scanMeta.endedAt } : {}),
          },
        ]
      : undefined;

  return {
    $schema: SARIF_SCHEMA_2_1_0,
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: scanMeta.toolName ?? 'qa-platform-security',
            version: scanMeta.toolVersion ?? '1.0.0',
            ...(scanMeta.informationUri ? { informationUri: scanMeta.informationUri } : {}),
            rules: Array.from(rulesMap.values()),
          },
        },
        ...(invocation ? { invocations: invocation } : {}),
        results,
      },
    ],
  };
}

export function exportSecuritySarif(
  scanMeta: SarifScanMeta,
  findings: SarifSecurityFinding[],
): string {
  return JSON.stringify(buildSecuritySarif(scanMeta, findings), null, 2);
}
