/**
 * Statutory contributions and levies for one period: wage bases first (wages_definition.bases),
 * their outputs passed on to PF and ESI; professional tax, labour welfare fund and the minimum-wage
 * check. All rates, ceilings, slabs, months and roundings come from the packs; this module only
 * orders the evaluations and, when a pack changes inside the period, applies the mid-period
 * strategy the policy names.
 *
 * Mid-period strategies (when wages_definition or the contribution pack has a version boundary
 * inside the employment window; resolvePeriod gives the parts):
 *  - apportion_wages: split each wage category by days (policy `apportion` formula, last part
 *    takes the remainder), evaluate bases and contributions per part under that part's versions,
 *    and add. A monthly ceiling is applied as is to each part's wage.
 *  - apportion_contributions: evaluate the full month's wages under each part's versions and
 *    apportion each resulting amount by days (policy `apportion` formula). This is a monthly
 *    ceiling pro rata by days.
 */
import {
  RulesError,
  addDays,
  daysInclusive,
  dueDate,
  mul,
  rational,
  toDecimal,
  type InputValue,
  type Rational,
  type Value,
} from '@solarhr/rules';
import type { ComponentsOutcome, RuleContext } from './context';
import { explainWithDependencies, moneyOf, uniq } from './context';
import type { Earnings } from './earnings';
import type { MidPeriodStrategy, PeriodInput } from './input';
import { PayrollAbort, issue, ruleIssue } from './issues';
import { componentBlocks, type DraftLine } from './lines';
import type { ExplainBlock, Facts, Issue } from './output';
import { apportion, policyMoney, strategyFor } from './policy';
import { dec, type Days, type Window } from './time';
import {
  DEDUCTION_ENTRY,
  ESI,
  ESI_COVERED,
  ESI_PERIOD,
  LWF,
  MINIMUM_WAGE,
  PF,
  PF_CONTRIBUTION_WAGE,
  PT,
  WAGES_DEFINITION,
  type ContributionWiring,
} from './wiring';

export interface Statutory {
  readonly lines: DraftLine[];
  readonly facts: Facts;
  /** Wage bases each wage category counted towards. */
  readonly basesByCategory: Readonly<Record<string, readonly string[]>>;
}

/** Run `fn`; a rules error becomes a blocking issue and `undefined`. Aborts propagate. */
function attempt<T>(
  issues: Issue[],
  context: Readonly<Record<string, unknown>>,
  fn: () => T,
): T | undefined {
  try {
    return fn();
  } catch (error) {
    if (error instanceof PayrollAbort) throw error;
    issues.push(ruleIssue(error, context));
    return undefined;
  }
}

function asInputs(categories: Readonly<Record<string, bigint>>): Record<string, InputValue> {
  return { ...categories };
}

export function evaluateBases(
  ctx: RuleContext,
  categories: Readonly<Record<string, bigint>>,
  date: string,
): ComponentsOutcome {
  return ctx.components(WAGES_DEFINITION.pack, WAGES_DEFINITION.field, date, asInputs(categories));
}

function moneyOutputs(values: ReadonlyMap<string, Value>): Record<string, bigint> {
  const out: Record<string, bigint> = {};
  for (const [k, v] of values) if (v.t === 'money') out[k] = v.v;
  return out;
}

interface Part extends Window {
  readonly share: Rational;
}

/** Parts of the window during which wages_definition and `packKey` keep the same versions. */
function parts(ctx: RuleContext, window: Window, packKeys: readonly string[]): Part[] {
  const starts = new Set<string>([window.from]);
  for (const key of packKeys) {
    for (const s of ctx.session.resolvePeriod(key, {
      from: window.from,
      to: window.to,
      scope: ctx.scope,
    })) {
      starts.add(s.from);
    }
  }
  const sorted = [...starts].sort();
  return sorted.map((from, i) => {
    const next = sorted[i + 1];
    const to = next === undefined ? window.to : addDays(next, -1);
    const days = daysInclusive(from, to);
    return { from, to, days, share: rational(BigInt(days), BigInt(window.days)) };
  });
}

interface ContributionResult {
  readonly money: Map<string, bigint>;
  readonly flags: Map<string, boolean>;
  readonly explain: Map<string, ExplainBlock[]>;
  readonly versionIds: string[];
  readonly parts: number;
  readonly strategy: MidPeriodStrategy;
}

type Extra = (
  part: Part,
  multi: boolean,
  strategy: MidPeriodStrategy,
  bases: ComponentsOutcome,
) => Record<string, InputValue>;

function contribution(
  ctx: RuleContext,
  input: PeriodInput,
  window: Window,
  categories: Readonly<Record<string, bigint>>,
  wiring: ContributionWiring,
  extra: Extra,
): ContributionResult {
  const strategy = strategyFor(input.policy, wiring.pack);
  const list = parts(ctx, window, [WAGES_DEFINITION.pack, wiring.pack]);
  const multi = list.length > 1;
  const money = new Map<string, bigint>();
  const flags = new Map<string, boolean>();
  const explain = new Map<string, ExplainBlock[]>();
  const versionIds: string[] = [];
  const allocated: Record<string, bigint> = {};

  list.forEach((part, index) => {
    const partParams = multi
      ? { from: part.from, to: part.to, days: String(part.days), strategy }
      : ({} as Record<string, string>);
    // Wage categories for this part.
    let partCategories: Record<string, bigint> = { ...categories };
    const apportionBlocks: ExplainBlock[] = [];
    if (multi && strategy === 'apportion_wages') {
      partCategories = {};
      const last = index === list.length - 1;
      for (const [name, amount] of Object.entries(categories)) {
        if (amount === 0n) {
          partCategories[name] = 0n;
        } else if (last) {
          partCategories[name] = amount - (allocated[name] ?? 0n);
        } else {
          const a = apportion(ctx, input.policy, part.from, amount, part.days, window.days);
          partCategories[name] = a.amount;
          allocated[name] = (allocated[name] ?? 0n) + a.amount;
          apportionBlocks.push({
            title: 'apportion_wage',
            params: { ...partParams, category: name },
            steps: a.outcome.steps,
          });
          versionIds.push(...a.outcome.versionIds);
        }
      }
    }
    const bases = evaluateBases(ctx, partCategories, part.from);
    versionIds.push(...bases.versionIds);
    const variables: Record<string, InputValue> = {};
    const baseBlocks: ExplainBlock[] = [];
    for (const [variable, base] of Object.entries(wiring.fromBases)) {
      variables[variable] = moneyOf(bases.values.get(base));
      baseBlocks.push(...componentBlocks(explainWithDependencies(bases, base), partParams));
    }
    Object.assign(variables, extra(part, multi, strategy, bases));
    const out = ctx.components(wiring.pack, wiring.field, part.from, variables);
    versionIds.push(...out.versionIds);
    for (const [name, value] of out.values) {
      const blocks: ExplainBlock[] = [
        ...apportionBlocks,
        ...baseBlocks,
        ...componentBlocks(explainWithDependencies(out, name), partParams),
      ];
      if (value.t === 'boolean') {
        flags.set(name, (flags.get(name) ?? false) || value.v);
      } else if (value.t === 'money') {
        let amount = value.v;
        if (multi && strategy === 'apportion_contributions' && amount !== 0n) {
          const a = apportion(ctx, input.policy, part.from, amount, part.days, window.days);
          amount = a.amount;
          blocks.push({
            title: 'apportion_contribution',
            params: partParams,
            steps: a.outcome.steps,
          });
          versionIds.push(...a.outcome.versionIds);
        }
        money.set(name, (money.get(name) ?? 0n) + amount);
      } else continue;
      explain.set(name, [...(explain.get(name) ?? []), ...blocks]);
    }
  });
  return { money, flags, explain, versionIds: uniq(versionIds), parts: list.length, strategy };
}

function contributionLines(
  result: ContributionResult,
  wiring: ContributionWiring,
  issues: Issue[],
): DraftLine[] {
  const lines: DraftLine[] = [];
  const known = new Set([...wiring.outputs.map((o) => o.output), ...wiring.informational]);
  const make = (
    output: string,
    code: string,
    section: 'statutory' | 'employer',
    labelKey: string,
  ) => {
    const amount = result.money.get(output) ?? 0n;
    if (amount === 0n) return;
    lines.push({
      code,
      section,
      effect: section === 'statutory' ? 'deduction' : 'employer',
      labelKey,
      amount,
      wageBases: Object.values(wiring.fromBases),
      explain: result.explain.get(output) ?? [],
      versionIds: [...result.versionIds],
    });
  };
  for (const o of wiring.outputs) make(o.output, o.code, o.section, o.labelKey);
  for (const output of [...result.money.keys()].sort()) {
    if (known.has(output)) continue;
    issues.push(issue('UNMAPPED_PACK_OUTPUT', 'warning', { pack: wiring.pack, output }));
    make(output, `${wiring.pack}.${output}`, 'employer', `payroll.line.${wiring.pack}.${output}`);
  }
  return lines;
}

/** True when the state levy's calendar has a deduction in this period's month. */
function deductedThisMonth(
  calendar: { entries: readonly { id: string }[] },
  date: string,
): boolean {
  if (!calendar.entries.some((e) => e.id === DEDUCTION_ENTRY)) return false;
  return dueDate(calendar as Parameters<typeof dueDate>[0], DEDUCTION_ENTRY, date) !== null;
}

/**
 * Which levies a payment after exit carries (WP-39, read from `after_exit_payments`). Absent for
 * regular pay: every levy then follows its own pack as before.
 */
export interface AfterExitLevies {
  readonly pf: boolean;
  readonly esi: boolean;
  readonly pt: boolean;
  readonly lwf: boolean;
}

export function computeStatutory(
  ctx: RuleContext,
  input: PeriodInput,
  window: Window,
  days: Days,
  earnings: Earnings,
  issues: Issue[],
  afterExit?: AfterExitLevies,
): Statutory {
  const lines: DraftLine[] = [];
  const facts: { -readonly [K in keyof Facts]: Facts[K] } = {};
  const categories = earnings.categories;
  const { period, statutory } = input;

  // Wage bases for the whole window, and which bases each category counts towards.
  const basesByCategory: Record<string, string[]> = {};
  attempt(issues, { pack: WAGES_DEFINITION.pack }, () => {
    const full = evaluateBases(ctx, categories, window.from);
    const fullMoney = moneyOutputs(full.values);
    facts.wageBases = fullMoney;
    for (const [category, amount] of Object.entries(categories)) {
      if (amount === 0n) continue;
      const without = moneyOutputs(
        evaluateBases(ctx, { ...categories, [category]: 0n }, window.from).values,
      );
      basesByCategory[category] = Object.keys(fullMoney)
        .filter((k) => fullMoney[k] !== without[k])
        .sort();
    }
  });

  // Provident fund.
  const pf = afterExit && !afterExit.pf ? null : statutory.pf;
  if (pf) {
    const result = attempt(issues, { pack: PF.pack }, () =>
      contribution(ctx, input, window, categories, PF, () => ({
        restrict_to_ceiling: pf.restrictToCeiling,
        eps_member: pf.epsMember,
        age_years: pf.ageYears,
      })),
    );
    if (result) {
      lines.push(...contributionLines(result, PF, issues));
      const contributionWage = result.money.get(PF_CONTRIBUTION_WAGE) ?? 0n;
      facts.pf = { contributionWage, segments: result.parts, strategy: result.strategy };
      if (pf.voluntary) {
        const v = pf.voluntary;
        let amount: bigint;
        let explain: ExplainBlock[] = [];
        let versionIds: readonly string[] = [];
        if ('amount' in v) amount = v.amount;
        else {
          const m = policyMoney(ctx, input.policy, 'voluntaryPf', period.to, {
            contribution_wage: contributionWage,
            vpf_rate: mul(rational(1n, 100n), dec(v.percent)),
          });
          amount = m.amount;
          explain = [
            { title: 'voluntary_pf', params: { percent: v.percent }, steps: m.outcome.steps },
          ];
          versionIds = m.outcome.versionIds;
        }
        if (amount > 0n) {
          lines.push({
            code: 'pf.voluntary',
            section: 'deductions',
            effect: 'deduction',
            labelKey: 'payroll.line.pf.voluntary',
            amount,
            wageBases: [],
            explain,
            versionIds: [...versionIds],
            type: 'voluntary_pf',
          });
        }
      }
    }
  }

  // Employees' State Insurance.
  const esi = statutory.esi;
  const withEsi = !afterExit || afterExit.esi;
  const result = withEsi
    ? attempt(issues, { pack: ESI.pack }, () =>
        contribution(ctx, input, window, categories, ESI, (part, multi, strategy, bases) => {
          const wage = moneyOf(bases.values.get('esi_wage'));
          const dayCount =
            multi && strategy === 'apportion_wages' ? mul(days.payable, part.share) : days.payable;
          const average =
            dayCount.n === 0n
              ? 0n
              : policyMoney(ctx, input.policy, 'averageDailyWage', part.from, {
                  wage,
                  days: dayCount,
                }).amount;
          return {
            covered_earlier_in_period: esi.coveredEarlierInPeriod,
            is_disabled: esi.isDisabled,
            within_disability_waiver: esi.withinDisabilityWaiver,
            average_daily_wage: average,
          };
        }),
      )
    : undefined;
  if (result) {
    lines.push(...contributionLines(result, ESI, issues));
    const periodNumber = attempt(issues, { pack: ESI_PERIOD.pack, field: ESI_PERIOD.field }, () => {
      const v = ctx.formula(ESI_PERIOD.pack, ESI_PERIOD.field, period.payDate, {
        pay_date: period.payDate,
      }).value;
      return v.t === 'number' ? toDecimal(v.v, 4).text : '';
    });
    facts.esi = {
      covered: result.flags.get(ESI_COVERED) ?? false,
      contributionPeriod: periodNumber ?? '',
      segments: result.parts,
      strategy: result.strategy,
    };
  }

  // Professional tax (state levy, deducted in the months its calendar names).
  attempt(issues, { pack: PT.pack, state: ctx.scope.state }, () => {
    if (afterExit && !afterExit.pt) return;
    const r = ctx.resolve(PT.pack, period.to);
    if (!r.boolean('levied')) return;
    if (!deductedThisMonth(r.calendar('due'), period.to)) return;
    const gross = earnings.lines.reduce((s, l) => s + l.amount, 0n);
    const basisPeriod = r.text('basis_period');
    let basis: bigint;
    if (basisPeriod === 'month') basis = gross;
    else if (basisPeriod === 'half_year') basis = input.ytd.ptBasisGrossBefore + gross;
    else
      throw new RulesError('UNKNOWN_FIELD', `Unknown professional-tax basis "${basisPeriod}".`, {
        pack: PT.pack,
        field: 'basis_period',
      });
    const out = ctx.formula(PT.pack, PT.field, period.to, {
      basis_amount: basis,
      is_woman: statutory.professionalTax.isWoman,
      exempt: statutory.professionalTax.exempt,
    });
    const due = moneyOf(out.value);
    const cap = r.money('annual_cap');
    const room = cap - input.ytd.professionalTax > 0n ? cap - input.ytd.professionalTax : 0n;
    const amount = due < room ? due : room;
    if (amount < due) {
      issues.push(
        issue('PT_ANNUAL_CAP_REACHED', 'warning', {
          due: String(due),
          deducted: String(amount),
          annualCap: String(cap),
        }),
      );
    }
    if (amount === 0n) return;
    lines.push({
      code: PT.code,
      section: 'statutory',
      effect: 'deduction',
      labelKey: 'payroll.line.pt.employee',
      amount,
      wageBases: [],
      explain: [
        {
          title: `formula:${PT.pack}.${PT.field}`,
          params: { basisPeriod, basisAmount: String(basis) },
          steps: out.steps,
        },
      ],
      versionIds: [...out.versionIds],
    });
  });

  // Labour welfare fund.
  attempt(issues, { pack: LWF.pack, state: ctx.scope.state }, () => {
    if (afterExit && !afterExit.lwf) return;
    const r = ctx.resolve(LWF.pack, period.to);
    if (!deductedThisMonth(r.calendar('due'), period.to)) return;
    const out = ctx.components(LWF.pack, LWF.field, period.to, {
      applicable: statutory.lwf.applicable,
    });
    const money = new Map<string, bigint>();
    const explain = new Map<string, ExplainBlock[]>();
    for (const [k, v] of out.values) {
      if (v.t !== 'money') continue;
      money.set(k, v.v);
      explain.set(k, componentBlocks(explainWithDependencies(out, k)));
    }
    lines.push(
      ...contributionLines(
        {
          money,
          flags: new Map(),
          explain,
          versionIds: [...out.versionIds],
          parts: 1,
          strategy: 'apportion_wages',
        },
        LWF,
        issues,
      ),
    );
  });

  // Minimum wage (full-month structure pay against the order for the employee's zone and skill).
  // A payment after exit pays no wages for a month of work: nothing to compare.
  const mw = afterExit ? null : statutory.minimumWage;
  if (mw) {
    attempt(issues, { pack: MINIMUM_WAGE.pack, state: ctx.scope.state }, () => {
      const out = ctx.formula(MINIMUM_WAGE.pack, MINIMUM_WAGE.field, period.to, {
        monthly_wage: earnings.fullMonthGross,
        zone: mw.zone,
        skill: mw.skill,
      });
      if (out.value.t === 'boolean' && !out.value.v) {
        issues.push(
          issue('BELOW_MINIMUM_WAGE', 'blocking', {
            monthlyWage: String(earnings.fullMonthGross),
            zone: mw.zone,
            skill: mw.skill,
          }),
        );
      }
    });
  }

  return { lines, facts, basesByCategory };
}
