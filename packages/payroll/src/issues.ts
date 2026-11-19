import { FormulaError, RulesError } from '@solarhr/rules';
import type { Issue, IssueCode } from './output';

/** Stops the calculation of one employee; becomes a blocking issue. */
export class PayrollAbort extends Error {
  constructor(readonly issue: Issue) {
    super(issue.code);
    this.name = 'PayrollAbort';
  }
}

const str = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';

export function issue(
  code: IssueCode,
  severity: Issue['severity'],
  params: Readonly<Record<string, unknown>> = {},
): Issue {
  const out: Record<string, string> = {};
  for (const key of Object.keys(params).sort()) {
    const v = str(params[key]);
    if (v !== '') out[key] = v;
  }
  return { code, severity, params: out };
}

const RESOLUTION_CODES = new Set(['NO_RULE', 'NO_REGIME', 'AMBIGUOUS_RULE', 'PIN_VERSION_MISSING']);

/** Blocking issue for an error raised while evaluating a pack or a policy formula. */
export function ruleIssue(error: unknown, context: Readonly<Record<string, unknown>>): Issue {
  if (error instanceof PayrollAbort) return error.issue;
  if (error instanceof RulesError && RESOLUTION_CODES.has(error.code)) {
    return issue(error.code as IssueCode, 'blocking', { ...error.details, ...context });
  }
  if (error instanceof FormulaError) {
    const d = error.diagnostics[0];
    return issue('RULE_EVALUATION_FAILED', 'blocking', {
      ...context,
      error: d?.code,
      message: d?.message,
    });
  }
  if (error instanceof RulesError) {
    return issue('RULE_EVALUATION_FAILED', 'blocking', {
      ...context,
      error: error.code,
      message: error.message,
    });
  }
  throw error;
}

/** Sorted, de-duplicated issues: blocking first, then by code and parameters. */
export function sortIssues(list: readonly Issue[]): Issue[] {
  const seen = new Map<string, Issue>();
  for (const i of list) seen.set(JSON.stringify([i.severity, i.code, i.params]), i);
  return [...seen.entries()]
    .sort(([a], [b]) => {
      const sa = a.startsWith('["blocking"') ? 0 : 1;
      const sb = b.startsWith('["blocking"') ? 0 : 1;
      return sa - sb || (a < b ? -1 : a > b ? 1 : 0);
    })
    .map(([, i]) => i);
}
