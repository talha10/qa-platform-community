import type {
  FindingLifecycle,
  RunComparisonCategory,
  Severity,
  TestAssertion,
  TestStep,
} from '@qa/contracts';

export interface ComparableFinding {
  id?: string;
  fingerprint: string;
  ruleId: string;
  category?: string;
  title?: string;
  severity?: Severity | string;
  lifecycle: FindingLifecycle;
  reproductionCount?: number;
  url?: string;
  inconclusive?: boolean;
}

export interface ClassifiedFinding {
  fingerprint: string;
  category: RunComparisonCategory;
  current: ComparableFinding | null;
  previous: ComparableFinding | null;
  reason: string;
}

export interface RunComparisonSummary {
  items: ClassifiedFinding[];
  byCategory: Record<RunComparisonCategory, ClassifiedFinding[]>;
  counts: Record<RunComparisonCategory, number>;
}

const ALL_COMPARISON_CATEGORIES: RunComparisonCategory[] = [
  'newly_detected',
  'previously_known',
  'recurring',
  'ready_for_retest',
  'resolved',
  'reopened',
  'inconclusive',
];

function createEmptyBuckets(): Record<RunComparisonCategory, ClassifiedFinding[]> {
  return {
    newly_detected: [],
    previously_known: [],
    recurring: [],
    ready_for_retest: [],
    resolved: [],
    reopened: [],
    inconclusive: [],
  };
}

function createEmptyCounts(): Record<RunComparisonCategory, number> {
  return {
    newly_detected: 0,
    previously_known: 0,
    recurring: 0,
    ready_for_retest: 0,
    resolved: 0,
    reopened: 0,
    inconclusive: 0,
  };
}

/**
 * Deterministically compares findings from the current run against the previous run
 * and classifies each finding into one of the seven RunComparisonCategory states.
 */
export function compareRunFindings(
  currentRunFindings: ComparableFinding[],
  previousRunFindings: ComparableFinding[],
): RunComparisonSummary {
  const prevByFp = new Map<string, ComparableFinding>();
  for (const prev of previousRunFindings) {
    prevByFp.set(prev.fingerprint, prev);
  }

  const currByFp = new Map<string, ComparableFinding>();
  for (const curr of currentRunFindings) {
    currByFp.set(curr.fingerprint, curr);
  }

  const items: ClassifiedFinding[] = [];
  const byCategory = createEmptyBuckets();
  const counts = createEmptyCounts();

  const record = (item: ClassifiedFinding) => {
    items.push(item);
    byCategory[item.category].push(item);
    counts[item.category] += 1;
  };

  for (const curr of currByFp.values()) {
    const prev = prevByFp.get(curr.fingerprint) ?? null;

    if (!prev) {
      if (curr.inconclusive || curr.lifecycle === 'inconclusive') {
        record({
          fingerprint: curr.fingerprint,
          category: 'inconclusive',
          current: curr,
          previous: null,
          reason: 'Finding in current run marked inconclusive',
        });
      } else if (curr.lifecycle === 'ready_for_retest') {
        record({
          fingerprint: curr.fingerprint,
          category: 'ready_for_retest',
          current: curr,
          previous: null,
          reason: 'Finding is marked ready_for_retest',
        });
      } else {
        record({
          fingerprint: curr.fingerprint,
          category: 'newly_detected',
          current: curr,
          previous: null,
          reason: 'Finding not present in previous run',
        });
      }
      continue;
    }

    if (curr.inconclusive || curr.lifecycle === 'inconclusive') {
      record({
        fingerprint: curr.fingerprint,
        category: 'inconclusive',
        current: curr,
        previous: prev,
        reason: 'Current run verification was inconclusive',
      });
    } else if (prev.lifecycle === 'fixed' || curr.lifecycle === 'reopened') {
      record({
        fingerprint: curr.fingerprint,
        category: 'reopened',
        current: curr,
        previous: prev,
        reason: 'Previously fixed finding reappeared in current run',
      });
    } else if (curr.lifecycle === 'ready_for_retest') {
      record({
        fingerprint: curr.fingerprint,
        category: 'ready_for_retest',
        current: curr,
        previous: prev,
        reason: 'Finding is queued and ready_for_retest',
      });
    } else if (curr.lifecycle === 'fixed') {
      record({
        fingerprint: curr.fingerprint,
        category: 'resolved',
        current: curr,
        previous: prev,
        reason: 'Finding lifecycle transitioned to fixed',
      });
    } else if (
      curr.lifecycle === 'acknowledged' ||
      curr.lifecycle === 'false_positive' ||
      prev.lifecycle === 'acknowledged' ||
      prev.lifecycle === 'false_positive'
    ) {
      record({
        fingerprint: curr.fingerprint,
        category: 'previously_known',
        current: curr,
        previous: prev,
        reason: 'Finding was previously triaged/known',
      });
    } else if ((curr.reproductionCount ?? 1) >= 2) {
      record({
        fingerprint: curr.fingerprint,
        category: 'recurring',
        current: curr,
        previous: prev,
        reason: `Finding recurred across runs (reproductionCount=${curr.reproductionCount})`,
      });
    } else {
      record({
        fingerprint: curr.fingerprint,
        category: 'previously_known',
        current: curr,
        previous: prev,
        reason: 'Finding was already present in previous run',
      });
    }
  }

  for (const prev of prevByFp.values()) {
    if (currByFp.has(prev.fingerprint)) continue;

    if (prev.inconclusive || prev.lifecycle === 'inconclusive') {
      record({
        fingerprint: prev.fingerprint,
        category: 'inconclusive',
        current: null,
        previous: prev,
        reason: 'Previous inconclusive finding not verified in current run',
      });
    } else if (prev.lifecycle === 'ready_for_retest') {
      record({
        fingerprint: prev.fingerprint,
        category: 'ready_for_retest',
        current: null,
        previous: prev,
        reason: 'Finding remains ready_for_retest',
      });
    } else {
      record({
        fingerprint: prev.fingerprint,
        category: 'resolved',
        current: null,
        previous: prev,
        reason: 'Finding from previous run was not detected in current run',
      });
    }
  }

  // Keep deterministic category ordering in summary
  for (const cat of ALL_COMPARISON_CATEGORIES) {
    byCategory[cat].sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
  }
  items.sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));

  return { items, byCategory, counts };
}

export interface RetestRecipe {
  engineId?: string;
  ruleId?: string;
  targetUrl: string;
  profileId?: string | null;
  selector?: string | null;
  expected?: string;
  steps?: TestStep[];
  assertions?: TestAssertion[];
}

export interface RegressionSourceFinding {
  id?: string;
  fingerprint?: string;
  ruleId: string;
  category: string;
  severity: Severity;
  lifecycle: FindingLifecycle;
  title: string;
  retestRecipe: RetestRecipe;
}

export interface GeneratedRegressionCase {
  findingId?: string;
  fingerprint?: string;
  title: string;
  caseType: 'functional' | 'positive' | 'negative' | 'boundary';
  priority: 'critical' | 'high' | 'medium' | 'low';
  provenance: 'deterministic_planned';
  steps: TestStep[];
  assertions: TestAssertion[];
}

const VERIFIED_FOR_REGRESSION = new Set<FindingLifecycle>([
  'verified_open',
  'acknowledged',
  'ready_for_retest',
  'retesting',
  'fixed',
  'reopened',
]);

function mapSeverityToPriority(severity: Severity): 'critical' | 'high' | 'medium' | 'low' {
  if (severity === 'critical') return 'critical';
  if (severity === 'high') return 'high';
  if (severity === 'medium') return 'medium';
  return 'low';
}

/**
 * Converts a verified finding and its retest_recipe into a deterministic regression
 * test case with structured TestStep[] and TestAssertion[] and provenance='deterministic_planned'.
 */
export function generateRegressionCaseFromFinding(
  finding: RegressionSourceFinding,
): GeneratedRegressionCase {
  if (!VERIFIED_FOR_REGRESSION.has(finding.lifecycle)) {
    throw new Error(
      `Cannot generate regression case from finding in lifecycle "${finding.lifecycle}"`,
    );
  }

  const recipe = finding.retestRecipe;
  if (!recipe?.targetUrl) {
    throw new Error('Finding retestRecipe must include a targetUrl');
  }

  const steps: TestStep[] =
    recipe.steps && recipe.steps.length > 0
      ? recipe.steps.map((s) => ({ ...s }))
      : [
          {
            action: 'goto',
            target: recipe.targetUrl,
            value: '',
            description: `Navigate to ${recipe.targetUrl} to verify ${finding.ruleId}`,
          },
        ];

  let assertions: TestAssertion[];
  if (recipe.assertions && recipe.assertions.length > 0) {
    assertions = recipe.assertions.map((a) => ({ ...a }));
  } else {
    assertions = [];
    if (recipe.selector) {
      assertions.push({
        type: 'element_visible',
        target: recipe.selector,
        expected: recipe.expected ?? recipe.selector,
      });
    } else if (
      finding.category === 'links' ||
      finding.ruleId.includes('broken') ||
      finding.ruleId.includes('http') ||
      finding.ruleId.includes('status')
    ) {
      assertions.push({
        type: 'status_ok',
        target: recipe.targetUrl,
        expected: recipe.expected ?? '200',
      });
    } else if (recipe.expected) {
      if (finding.ruleId.includes('title')) {
        assertions.push({
          type: 'title_contains',
          target: '',
          expected: recipe.expected,
        });
      } else {
        assertions.push({
          type: 'text_visible',
          target: '',
          expected: recipe.expected,
        });
      }
    } else {
      let pathOrUrl = recipe.targetUrl;
      try {
        pathOrUrl = new URL(recipe.targetUrl).pathname;
      } catch {
        // Keep raw targetUrl if relative
      }
      assertions.push({
        type: 'url_contains',
        target: '',
        expected: pathOrUrl,
      });
    }
  }

  return {
    findingId: finding.id,
    fingerprint: finding.fingerprint,
    title: `Regression: ${finding.title}`,
    caseType: 'functional',
    priority: mapSeverityToPriority(finding.severity),
    provenance: 'deterministic_planned',
    steps,
    assertions,
  };
}

export type FailureClassification = 'locator_changed' | 'app_regression';

/**
 * Distinguishes a broken/changed UI locator from a genuine application regression
 * so self-healing never hides or weakens failed assertions.
 */
export function classifyExecutionFailure(output: {
  status: 'passed' | 'failed' | 'error';
  failedLocator?: { stepIndex: number; locator: string; pageHtmlSample?: string };
  errorMessage: string | null;
}): FailureClassification {
  if (output.failedLocator && output.failedLocator.locator.trim().length > 0) {
    return 'locator_changed';
  }
  return 'app_regression';
}
