/**
 * One employee, one period: a pure function of the inputs and a rule book. Never throws for bad
 * data: problems become issues with stable codes, and a blocking issue marks the result blocked.
 */
import type { Pin, RuleBook } from '@solarhr/rules';
import { computeArrears, TDS_CODE } from './arrears';
import { moneyOf, uniq } from './context';
import { applyDeductions, rank } from './deductions';
import { employeeInputSchema, type EmployeeInput } from './input';
import { PayrollAbort, issue, ruleIssue, sortIssues } from './issues';
import { freeze, type DraftLine } from './lines';
import {
  RESULT_FORMAT,
  SECTIONS,
  type ExplainBlock,
  type CarryForward,
  type EmployeeResult,
  type Facts,
  type Issue,
  type PayLine,
  type Pins,
  type Totals,
} from './output';
import { computePeriod } from './period';
import { projectionTaxCalculator, taxServices, type TaxCalculator } from './tax';
import type { RuleContext } from './context';
import type { TaxSheet } from './tax/sheet';
import { monthsAfter } from './time';
import { AFTER_EXIT, INCOME_TAX, PT, TAX_YEAR_END } from './wiring';

export interface ComputeOptions {
  readonly taxCalculator?: TaxCalculator;
  /** Replay: use exactly these versions for the period and for each arrears period. */
  readonly pins?: Pins;
}

export function totalsOf(lines: readonly PayLine[]): Totals {
  let gross = 0n;
  let deductions = 0n;
  let employer = 0n;
  for (const l of lines) {
    if (l.effect === 'earning') gross += l.amount;
    else if (l.effect === 'deduction') deductions += l.amount;
    else employer += l.amount;
  }
  return {
    gross,
    deductions,
    net: gross - deductions,
    employerContributions: employer,
    employerCost: gross + employer,
  };
}

function unionPin(pins: Pins): Pin {
  return {
    versionIds: uniq([
      ...pins.current.versionIds,
      ...Object.values(pins.arrears).flatMap((p) => p.versionIds),
    ]),
  };
}

function unverified(book: RuleBook, pin: Pin): Issue[] {
  const out: Issue[] = [];
  for (const id of pin.versionIds) {
    let v;
    try {
      v = book.version(id);
    } catch {
      continue;
    }
    if (!v.verified)
      out.push(issue('RULE_UNVERIFIED', 'warning', { versionId: id, pack: v.packKey }));
  }
  return out;
}

function blocked(
  input: EmployeeInput | undefined,
  raw: unknown,
  issues: Issue[],
  calculator: string,
): EmployeeResult {
  const r = raw as Partial<EmployeeInput> | undefined;
  const period = input?.period ??
    (r?.period as EmployeeInput['period'] | undefined) ?? {
      from: '',
      to: '',
      payDate: '',
    };
  const empty: Pin = { versionIds: [] };
  return {
    format: RESULT_FORMAT,
    employeeId: input?.employeeId ?? (typeof r?.employeeId === 'string' ? r.employeeId : ''),
    period,
    status: 'blocked',
    lines: [],
    totals: totalsOf([]),
    carryForwards: [],
    facts: {},
    issues: sortIssues(issues),
    pins: { current: empty, arrears: {} },
    pin: empty,
    taxCalculator: calculator,
  };
}

/** Validate inputs (zod); on failure the result is blocked with INVALID_INPUT issues. */
export function parseEmployeeInput(
  raw: unknown,
): { ok: true; input: EmployeeInput } | { ok: false; issues: Issue[] } {
  const parsed = employeeInputSchema.safeParse(raw);
  if (parsed.success) return { ok: true, input: parsed.data };
  return {
    ok: false,
    issues: parsed.error.issues
      .slice(0, 20)
      .map((i) =>
        issue('INVALID_INPUT', 'blocking', { path: i.path.join('.'), message: i.message }),
      ),
  };
}

export function computeEmployee(
  book: RuleBook,
  raw: EmployeeInput,
  options: ComputeOptions = {},
): EmployeeResult {
  const calculator = options.taxCalculator ?? projectionTaxCalculator;
  const parsed = parseEmployeeInput(raw);
  if (!parsed.ok) return blocked(undefined, raw, parsed.issues, calculator.id);
  const input = parsed.input;
  const issues: Issue[] = [];
  try {
    return calculate(book, input, options, calculator, issues);
  } catch (error) {
    if (error instanceof PayrollAbort)
      return blocked(input, raw, [...issues, error.issue], calculator.id);
    let i: Issue;
    try {
      i = ruleIssue(error, { stage: 'employee' });
    } catch {
      i = issue('INTERNAL_ERROR', 'blocking', {
        message: error instanceof Error ? error.message : 'unknown',
      });
    }
    return blocked(input, raw, [...issues, i], calculator.id);
  }
}

function calculate(
  book: RuleBook,
  input: EmployeeInput,
  options: ComputeOptions,
  calculator: TaxCalculator,
  issues: Issue[],
): EmployeeResult {
  const current = computePeriod(book, input, issues, { pin: options.pins?.current });
  const { ctx, earnings } = current;
  const arrears = computeArrears(book, input, options.pins?.arrears, issues);

  // TDS on this period's taxable pay, arrears included (taxed when paid).
  const arrearsTaxable = arrears.lines
    .filter((l) => l.effect === 'earning' && l.taxable)
    .reduce((s, l) => s + l.amount, 0n);
  const exit = input.employment.exitDate;
  // A payment after exit is taxed like a leaver's last month: no months left to spread over.
  const exiting = (exit !== undefined && exit <= input.period.to) || input.afterExit !== undefined;
  const remaining = exiting ? 0 : monthsAfter(input.period.to, taxYearEnd(ctx, input, issues));
  if (remaining < 0) {
    throw new PayrollAbort(
      issue('INVALID_INPUT', 'blocking', { path: 'tax.taxYearEnd', message: 'before the period' }),
    );
  }
  const taxLines: DraftLine[] = [];
  let taxFacts: Record<string, string> | undefined;
  let taxSheet: TaxSheet | undefined;
  try {
    const t = calculator.calculate(
      {
        employeeId: input.employeeId,
        period: input.period,
        tax: input.tax,
        exiting,
        periodsRemainingAfterThis: remaining,
        recurringTaxable: earnings.recurringTaxable,
        oneOffTaxable: earnings.oneOffTaxable + arrearsTaxable,
        fullMonthRecurringTaxable: earnings.fullMonthRecurringTaxable,
        employment: input.employment,
        taxableCategories: earnings.taxableCategories,
        fullMonthTaxableCategories: earnings.fullMonthTaxableCategories,
        professionalTax: {
          ytd: input.ytd.professionalTax,
          thisPeriod: current.lines
            .filter((l) => l.code === PT.code)
            .reduce((s, l) => s + l.amount, 0n),
        },
        ...(input.policy.tax ? { policy: input.policy.tax } : {}),
        ...(input.afterExit ? { afterExit: true } : {}),
      },
      taxServices(ctx, input.policy, input.period),
    );
    issues.push(...t.issues);
    taxFacts = { ...t.facts };
    taxSheet = t.sheet;
    let amount = t.amount;
    const explain: ExplainBlock[] = [...t.explain];
    const versionIds: string[] = [...t.versionIds];
    if (input.afterExit && !input.afterExit.panOnRecord) {
      const noPan = missingPanTds(
        ctx,
        input,
        t,
        earnings.recurringTaxable + earnings.oneOffTaxable + arrearsTaxable,
      );
      amount = noPan.amount;
      explain.push(noPan.explain);
      versionIds.push(...noPan.versionIds);
      issues.push(
        issue('TAX_NO_PAN', 'warning', { computed: String(t.amount), deducted: String(amount) }),
      );
      taxFacts = { ...taxFacts, panOnRecord: 'false', tdsWithoutPan: String(amount) };
      if (taxSheet) taxSheet = withNoPanTds(taxSheet, amount, noPan);
    }
    if (amount !== 0n) {
      taxLines.push({
        code: TDS_CODE,
        section: 'statutory',
        effect: 'deduction',
        labelKey: 'payroll.line.tds',
        labelParams: { section: t.facts.section ?? '' },
        amount,
        wageBases: [],
        explain,
        versionIds,
      });
    }
  } catch (error) {
    if (error instanceof PayrollAbort) throw error;
    issues.push(ruleIssue(error, { pack: 'income_tax' }));
  }

  // Other deductions, recoveries and carry-forwards from earlier periods.
  const others: DraftLine[] = current.lines.filter((l) => l.section === 'deductions');
  for (const d of input.deductions) {
    others.push({
      code: `${d.section}.${d.code}`,
      section: d.section === 'deduction' ? 'deductions' : 'recoveries',
      effect: 'deduction',
      labelKey: d.labelKey ?? `payroll.${d.section}.${d.code}`,
      amount: d.amount,
      wageBases: [],
      explain: [],
      versionIds: [],
      type: d.type,
      rawCode: d.code,
      ...(d.cooperative !== undefined ? { cooperative: d.cooperative } : {}),
    });
  }
  for (const c of input.carryForwards) {
    // Tax is never recovered as a carried deduction (see applyDeductions): one stored by an
    // earlier version would be asked for twice, since the year's computation already re-spreads it.
    if (c.code === TDS_CODE) {
      issues.push(
        issue('TDS_CARRY_IGNORED', 'warning', { amount: String(c.amount), from: c.fromPeriod }),
      );
      continue;
    }
    others.push({
      code: `carried.${c.code}`,
      section: 'recoveries',
      effect: 'deduction',
      labelKey: 'payroll.line.carried',
      labelParams: { code: c.code, from: c.fromPeriod, reason: c.reason },
      amount: c.amount,
      wageBases: [],
      explain: [],
      versionIds: [],
      type: c.type,
      rawCode: c.code,
    });
  }
  const codes = new Set<string>();
  const nonDeduction = current.lines.filter((l) => l.section !== 'deductions');
  for (const l of [...nonDeduction, ...others, ...arrears.lines, ...taxLines]) {
    if (codes.has(l.code))
      throw new PayrollAbort(issue('INVALID_INPUT', 'blocking', { path: 'code', message: l.code }));
    codes.add(l.code);
  }

  const earningLines = [...current.lines, ...arrears.lines].filter((l) => l.effect === 'earning');
  const gross = earningLines.reduce((s, l) => s + l.amount, 0n);
  const fixed = [
    ...current.lines.filter((l) => l.section === 'statutory'),
    ...arrears.lines.filter((l) => l.effect === 'deduction'),
    ...taxLines,
  ];
  const outcome = applyDeductions(ctx, input, gross, fixed, others, issues);

  const all: DraftLine[] = [
    ...nonDeduction,
    ...arrears.lines,
    ...outcome.adjustments,
    ...taxLines,
    ...rank(others, input.policy.recoveryPriority),
  ];
  const ordered = SECTIONS.flatMap((s) => all.filter((l) => l.section === s)).map(freeze);
  // The month record stores the tax actually deducted (less than computed when net pay was short).
  if (taxSheet) {
    const deducted = ordered.filter((l) => l.code === TDS_CODE).reduce((s, l) => s + l.amount, 0n);
    if (deducted !== taxSheet.monthRecord.tds)
      taxSheet = { ...taxSheet, monthRecord: { ...taxSheet.monthRecord, tds: deducted } };
  }
  const pins: Pins = { current: ctx.session.pin(), arrears: arrears.pins };
  const pin = unionPin(pins);
  const totals = totalsOf(ordered);
  // A payment after exit must pay something: nothing left after deductions is not a payment. When
  // tax still due for the year alone takes the whole payment, that is said on its own (the year's
  // earlier pay and tax are what to look at, not whether to leave the person out).
  if (input.afterExit && totals.net <= 0n) {
    const tds = ordered.filter((l) => l.code === TDS_CODE).reduce((s, l) => s + l.amount, 0n);
    const taxTakesAll = totals.gross > 0n && tds >= totals.gross;
    issues.push(
      issue(taxTakesAll ? 'AFTER_EXIT_TAX_TAKES_ALL' : 'AFTER_EXIT_NOTHING_TO_PAY', 'blocking', {
        gross: String(totals.gross),
        deductions: String(totals.deductions),
        ...(taxTakesAll ? { tax: String(tds) } : {}),
      }),
    );
  }
  const allIssues = sortIssues([...issues, ...unverified(book, pin)]);
  const facts: Facts = { ...current.facts, ...(taxFacts ? { tax: taxFacts } : {}) };
  const carryForwards: CarryForward[] = outcome.carryForwards;
  return {
    format: RESULT_FORMAT,
    employeeId: input.employeeId,
    period: input.period,
    status: allIssues.some((i) => i.severity === 'blocking') ? 'blocked' : 'ok',
    lines: ordered,
    totals,
    carryForwards,
    facts,
    issues: allIssues,
    pins,
    pin,
    taxCalculator: calculator.id,
    ...(taxSheet ? { taxSheet } : {}),
  };
}

/**
 * Last day of the tax year: the input override if given, else `income_tax.tax_year_end` at the
 * pay date. Resolution problems block like any other rule problem.
 */
function taxYearEnd(ctx: RuleContext, input: EmployeeInput, issues: Issue[]): string {
  if (input.tax.taxYearEnd !== undefined) return input.tax.taxYearEnd;
  try {
    return ctx.resolve(INCOME_TAX.pack, input.period.payDate).date(TAX_YEAR_END);
  } catch (error) {
    const i = ruleIssue(error, { pack: INCOME_TAX.pack, field: TAX_YEAR_END });
    issues.push(i);
    throw new PayrollAbort(i);
  }
}

/**
 * WP-39: tax on a payment after exit when no PAN is on record, by the `after_exit_payments`
 * formula at the pay date (the worked-out tax, the payment's taxable amount and the year's tax).
 */
function missingPanTds(
  ctx: RuleContext,
  input: EmployeeInput,
  t: { amount: bigint; facts: Readonly<Record<string, string>> },
  taxablePayment: bigint,
): { amount: bigint; explain: ExplainBlock; versionIds: readonly string[]; section: string } {
  // The rule needs the year's tax: a calculator that does not give it (or gives no whole number of
  // paise) blocks the row, never counts as nothing (that would skip the rule without a word).
  const annualText = t.facts['annualTaxWithOneOffs'] ?? t.facts['annualTax'];
  if (annualText === undefined || !/^-?\d+$/.test(annualText))
    throw new PayrollAbort(
      issue('INVALID_INPUT', 'blocking', {
        path: 'tax.annualTax',
        message: annualText === undefined ? 'missing' : 'not a whole number of paise',
      }),
    );
  const annual = BigInt(annualText);
  // A failure here is the after-exit pack's, named as such (not income tax's).
  const fromPack = <T>(field: string, work: () => T): T => {
    try {
      return work();
    } catch (error) {
      if (error instanceof PayrollAbort) throw error;
      throw new PayrollAbort(ruleIssue(error, { pack: AFTER_EXIT.pack, field }));
    }
  };
  const out = fromPack(AFTER_EXIT.missingPan, () =>
    ctx.formula(AFTER_EXIT.pack, AFTER_EXIT.missingPan, input.period.payDate, {
      computed_tds: t.amount,
      taxable_payment: taxablePayment,
      annual_tax: annual,
    }),
  );
  const amount = moneyOf(out.value);
  const section = fromPack(AFTER_EXIT.missingPanSection, () =>
    ctx.resolve(AFTER_EXIT.pack, input.period.payDate).text(AFTER_EXIT.missingPanSection),
  );
  return {
    amount: amount < 0n ? 0n : amount,
    explain: {
      title: `formula:${AFTER_EXIT.pack}.${AFTER_EXIT.missingPan}`,
      params: {
        computedTds: String(t.amount),
        taxablePayment: String(taxablePayment),
        annualTax: String(annual),
        section,
      },
      steps: out.steps,
    },
    versionIds: out.versionIds,
    section,
  };
}

/** The tax sheet with the no-PAN rule's deduction as this period's TDS (and month record). */
function withNoPanTds(
  sheet: TaxSheet,
  amount: bigint,
  noPan: { explain: ExplainBlock; versionIds: readonly string[]; section: string },
): TaxSheet {
  return {
    ...sheet,
    tds: {
      ...sheet.tds,
      lines: [
        ...sheet.tds.lines,
        {
          key: 'tds.no_pan',
          labelKey: 'tax.sheet.tds.no_pan',
          labelParams: { section: noPan.section },
          role: 'total',
          amount,
          reference: { law: sheet.law, section: noPan.section },
          explain: [noPan.explain],
          versionIds: [...noPan.versionIds],
        },
      ],
      amount,
    },
    monthRecord: { ...sheet.monthRecord, tds: amount },
    versionIds: uniq([...sheet.versionIds, ...noPan.versionIds]),
  };
}
