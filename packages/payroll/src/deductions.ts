/**
 * Deductions and net pay. Statutory deductions (current, arrears, TDS) are taken first and in
 * full while net pay allows; refunds (negative arrears) first add to what is available. Other
 * deductions and recoveries follow in the policy's priority order, each limited by what is left
 * of the `wage_payment.max_deductions` cap and by net pay. Whatever cannot be taken is carried
 * forward with its reason. Net pay is never negative: a shortfall becomes an adjustment earning
 * and a carry-forward (NEGATIVE_NET).
 */
import { TDS_CODE } from './arrears';
import type { RuleContext } from './context';
import { moneyOf } from './context';
import type { CarryForwardReason, PeriodInput } from './input';
import { PayrollAbort, issue, ruleIssue } from './issues';
import type { DraftLine } from './lines';
import type { CarryForward, ExplainBlock, Issue } from './output';
import { WAGE_PAYMENT } from './wiring';

export interface DeductionOutcome {
  /** The same line objects, amounts limited; plus the adjustment line when net would be negative. */
  readonly adjustments: DraftLine[];
  readonly carryForwards: CarryForward[];
}

interface Cap {
  readonly amount: bigint;
  readonly explain: ExplainBlock;
  readonly versionIds: readonly string[];
}

function deductionCap(
  ctx: RuleContext,
  input: PeriodInput,
  gross: bigint,
  includesCooperative: boolean,
  issues: Issue[],
): Cap | null {
  try {
    const r = ctx.resolve(WAGE_PAYMENT.pack, input.period.to);
    // The pack's coverage ceiling: 0 means the cap protects everyone.
    const coverage = r.money('coverage_wage_ceiling');
    if (coverage > 0n && gross > coverage) return null;
    const out = ctx.formula(WAGE_PAYMENT.pack, WAGE_PAYMENT.field, input.period.to, {
      wages: gross > 0n ? gross : 0n,
      includes_cooperative: includesCooperative,
    });
    return {
      amount: moneyOf(out.value),
      explain: { title: `formula:${WAGE_PAYMENT.pack}.${WAGE_PAYMENT.field}`, steps: out.steps },
      versionIds: out.versionIds,
    };
  } catch (error) {
    if (error instanceof PayrollAbort) throw error;
    issues.push(ruleIssue(error, { pack: WAGE_PAYMENT.pack }));
    return null;
  }
}

export function rank(lines: readonly DraftLine[], priority: readonly string[]): DraftLine[] {
  const order = (l: DraftLine) => {
    const i = priority.indexOf(l.type ?? '');
    return i < 0 ? priority.length : i;
  };
  return lines
    .map((line, index) => ({ line, index }))
    .sort((a, b) => order(a.line) - order(b.line) || a.index - b.index)
    .map((x) => x.line);
}

export function applyDeductions(
  ctx: RuleContext,
  input: PeriodInput,
  gross: bigint,
  fixed: readonly DraftLine[],
  ranked: readonly DraftLine[],
  issues: Issue[],
): DeductionOutcome {
  const carryForwards: CarryForward[] = [];
  const carry = (line: DraftLine, amount: bigint, reason: CarryForwardReason) => {
    carryForwards.push({
      code: line.rawCode ?? line.code,
      type: line.type ?? line.code,
      amount,
      reason,
    });
    issues.push(
      issue('CARRIED_FORWARD', 'warning', { code: line.code, amount: String(amount), reason }),
    );
  };

  let available = gross;
  let used = 0n;
  for (const line of fixed) {
    if (line.amount < 0n) {
      available -= line.amount;
      used += line.amount;
    }
  }
  for (const line of fixed) {
    if (line.amount < 0n) continue;
    const limit = available > 0n ? available : 0n;
    const take = line.amount < limit ? line.amount : limit;
    if (take < line.amount && line.code === TDS_CODE) {
      // Tax net pay cannot cover is not carried as a deduction: what is deducted is all that
      // counts as deducted, so the next period's computation of the year's tax spreads the rest
      // again. Carrying it too would ask for the same rupees twice.
      issues.push(
        issue('TDS_SHORTFALL', 'warning', {
          computed: String(line.amount),
          deducted: String(take),
          shortfall: String(line.amount - take),
        }),
      );
      line.amount = take;
    } else if (take < line.amount) {
      carry(line, line.amount - take, 'NET_PAY_INSUFFICIENT');
      line.requested = line.amount;
      line.amount = take;
    }
    available -= take;
    used += take;
  }

  const includesCooperative = ranked.some((l) => l.cooperative === true && l.amount > 0n);
  const cap =
    ranked.length > 0 || fixed.length > 0
      ? deductionCap(ctx, input, gross, includesCooperative, issues)
      : null;
  if (cap && used > cap.amount) {
    issues.push(
      issue('STATUTORY_DEDUCTIONS_EXCEED_CAP', 'warning', {
        statutory: String(used),
        cap: String(cap.amount),
      }),
    );
  }

  for (const line of rank(ranked, input.policy.recoveryPriority)) {
    const byNet = available > 0n ? available : 0n;
    const byCap = cap ? (cap.amount - used > 0n ? cap.amount - used : 0n) : null;
    let take = line.amount < byNet ? line.amount : byNet;
    let reason: CarryForwardReason = 'NET_PAY_INSUFFICIENT';
    if (byCap !== null && byCap < take) {
      take = byCap;
      reason = 'DEDUCTION_CAP';
    }
    if (take < line.amount) {
      carry(line, line.amount - take, reason);
      line.requested = line.amount;
      line.amount = take;
      if (reason === 'DEDUCTION_CAP' && cap) {
        line.explain = [...line.explain, cap.explain];
        line.versionIds = [...line.versionIds, ...cap.versionIds];
      }
    }
    available -= take;
    used += take;
  }

  const adjustments: DraftLine[] = [];
  if (available < 0n) {
    const shortfall = -available;
    const line: DraftLine = {
      code: 'adjustment.negative_net',
      section: 'adjustments',
      effect: 'earning',
      labelKey: 'payroll.line.adjustment.negative_net',
      amount: shortfall,
      wageBases: [],
      explain: [],
      versionIds: [],
      type: 'carry_forward',
      rawCode: 'negative_net',
    };
    adjustments.push(line);
    carryForwards.push({
      code: 'negative_net',
      type: 'carry_forward',
      amount: shortfall,
      reason: 'NEGATIVE_NET',
    });
    issues.push(issue('NEGATIVE_NET', 'warning', { amount: String(shortfall) }));
  }
  return { adjustments, carryForwards };
}
