/**
 * Salary income-tax calculator (TAX-01, 03, 04, 07): `salaryTaxCalculator`, id `salary-tax/1`.
 *
 * For the pay date it resolves the income_tax version in force (payment date decides the tax year
 * and the law), projects the year's salary (year to date + this period + a full month for each
 * remaining period), adds perquisites, previous-employer salary, other income and the claims the
 * policy lets count, computes the year's tax under BOTH regimes with the pack's components, and
 * deducts this period's share for the regime applied: (tax for the year − tax already deducted
 * here and at previous employers) spread by the policy instalment formula, one-off payments by
 * the policy method, rounded by `income_tax.tds_period_rounding`, never negative. Any change of
 * income, declarations or regime is caught up (or eased off) automatically because every period
 * recomputes the whole year.
 */
import { cmp, rational, type InputValue } from '@solarhr/rules';
import { moneyOf, uniq } from '../context';
import { PayrollAbort, issue } from '../issues';
import type { ExplainBlock, Issue } from '../output';
import type { TaxCalculator, TaxRequest, TaxResult, TaxServices } from '../tax';
import { categoryRole, computeRegime, type RentStretch, type SheetContext } from './annual';
import type { Claim, RentInput, TaxDetails, TaxRegime } from './inputs';
import { monthOverlaps, monthsBetween, slots, type Slot } from './months';
import { TAX_SHEET_FORMAT, type TaxSheet, type TaxSheetLine } from './sheet';

export const SALARY_TAX_CALCULATOR_ID = 'salary-tax/1';

/** Pack outputs the calculator reads by name (wiring, no values). */
const ROLE = { hra: 'hra', basic: 'basic_salary' } as const;

const sumRole = (
  services: TaxServices,
  cache: Map<string, string>,
  cats: Readonly<Record<string, bigint>> | undefined,
  role: string,
): bigint =>
  Object.keys(cats ?? {})
    .sort()
    .filter((c) => categoryRole(services, cache, c) === role)
    .reduce((s, c) => s + (cats?.[c] ?? 0n), 0n);

/** The rent entry counted for a month (proofs required after the policy cut-off), or −1. */
function rentIndex(rent: readonly RentInput[], month: string, proofsOnly: boolean): number {
  return rent.findIndex(
    (r) => monthOverlaps(month, r.from, r.to) && (!proofsOnly || r.verified === true),
  );
}

function rentStretches(
  all: readonly Slot[],
  details: TaxDetails,
  proofsOnly: boolean,
): RentStretch[] {
  const rent = details.rent ?? [];
  const out: RentStretch[] = [];
  let open:
    | { idx: number; from: string; to: string; months: number; hra: bigint; basic: bigint }
    | undefined;
  const close = () => {
    if (!open) return;
    const r = rent[open.idx];
    if (r)
      out.push({
        from: open.from,
        to: open.to,
        months: open.months,
        rent: r.monthlyRent * BigInt(open.months),
        city: r.city,
        hra: open.hra,
        basic: open.basic,
      });
    open = undefined;
  };
  for (const s of all) {
    // A month with no record carries no HRA or salary, and a month in which no HRA was received
    // (left out of a run, full loss of pay, a structure without HRA) earns no exemption: the rent
    // of either cannot enter the HRA test, where it would only raise the rent limb.
    const idx = s.source === 'inferred' || s.hra === 0n ? -1 : rentIndex(rent, s.month, proofsOnly);
    if (idx < 0) {
      close();
      continue;
    }
    if (open && open.idx === idx) {
      open.to = s.month;
      open.months += 1;
      open.hra += s.hra;
      open.basic += s.basic;
    } else {
      close();
      open = { idx, from: s.month, to: s.month, months: 1, hra: s.hra, basic: s.basic };
    }
  }
  close();
  return out;
}

export const salaryTaxCalculator: TaxCalculator = {
  id: SALARY_TAX_CALCULATOR_ID,
  calculate(request: TaxRequest, services: TaxServices): TaxResult {
    const t = request.tax;
    const d: TaxDetails = t.details ?? {};
    const rules = services.incomeTaxRules();
    const issues: Issue[] = [];
    const law = rules.text('law');
    const taxYear = rules.text('tax_year');
    const tyStart = rules.date('tax_year_start');
    const tyEnd = rules.date('tax_year_end');
    if (d.taxYear !== undefined && d.taxYear !== taxYear) {
      throw new PayrollAbort(
        issue('TAX_YEAR_MISMATCH', 'blocking', { given: d.taxYear, payDate: taxYear }),
      );
    }

    // ---- regime: requested, accepted change, default
    const monthOfYear = monthsBetween(tyStart, request.period.payDate) + 1;
    let applied: TaxRegime = t.regime;
    let change: TaxSheet['regime']['change'] = 'none';
    if (d.regimeSoFar !== undefined && d.regimeSoFar !== t.regime) {
      const until = rules.count('regime_change_until_month');
      if (cmp(rational(BigInt(monthOfYear)), until) <= 0) {
        change = 'changed';
        issues.push(issue('TAX_REGIME_CHANGED', 'warning', { from: d.regimeSoFar, to: t.regime }));
      } else {
        change = 'refused';
        applied = d.regimeSoFar;
        issues.push(
          issue('TAX_REGIME_CHANGE_NOT_ALLOWED', 'warning', {
            requested: t.regime,
            applied,
            monthOfYear: String(monthOfYear),
          }),
        );
      }
    }

    // ---- proofs: from the policy month (calendar) on, only verified amounts count
    const policy = request.policy;
    const startMonth = Number(tyStart.slice(5, 7));
    const proofsFrom =
      policy?.proofsRequiredFromMonth !== undefined
        ? ((policy.proofsRequiredFromMonth - startMonth + 12) % 12) + 1
        : undefined;
    const proofsOnly = proofsFrom !== undefined && monthOfYear >= proofsFrom;
    const counted = (head: string, c: Claim): bigint => {
      if (!proofsOnly) return c.declared;
      const v = c.verified ?? 0n;
      if (v < c.declared)
        issues.push(
          issue('TAX_PROOFS_PENDING', 'warning', {
            head,
            declared: String(c.declared),
            verified: String(v),
          }),
        );
      return v < c.declared ? v : c.declared;
    };

    // ---- deduction heads from the pack definition
    const heads = services
      .incomeTaxVariables('deductions')
      .map((v) => v.name)
      .filter((n) => n.startsWith('claim_'))
      .map((n) => n.slice('claim_'.length));
    const claims: Record<string, bigint> = {};
    const declared: Record<string, bigint> = {};
    for (const head of Object.keys(d.claims ?? {}).sort()) {
      const c = d.claims?.[head] as Claim;
      if (!heads.includes(head)) {
        issues.push(issue('TAX_UNKNOWN_HEAD', 'warning', { head }));
        continue;
      }
      claims[head] = counted(head, c);
      declared[head] = c.declared;
    }

    // ---- months of the year with this employer
    const roles = new Map<string, string>();
    const remaining = request.periodsRemainingAfterThis;
    const thisHra = sumRole(services, roles, request.taxableCategories, ROLE.hra);
    const thisBasic = sumRole(services, roles, request.taxableCategories, ROLE.basic);
    const all = slots({
      taxYearStart: tyStart,
      periodFrom: request.period.from,
      joiningDate: request.employment?.joiningDate,
      records: d.months,
      current: { hra: thisHra, basic: thisBasic },
      projected: {
        hra: sumRole(services, roles, request.fullMonthTaxableCategories, ROLE.hra),
        basic: sumRole(services, roles, request.fullMonthTaxableCategories, ROLE.basic),
      },
      remaining,
      // A payment after exit (WP-39): no month after the last day counts, the payment's own month
      // included; `remaining` is already 0.
      ...(request.afterExit && request.employment?.exitDate
        ? { afterExitLastMonth: request.employment.exitDate.slice(0, 7) }
        : {}),
    });
    // Earlier months without stored records carry no HRA or salary for the HRA test and the
    // employer-NPS limit: say so when either matters. Rent counted for such a month blocks: the HRA
    // exemption cannot be computed without that month's HRA and salary.
    const inferred = all.filter((s) => s.source === 'inferred');
    const rentUnknown = inferred.filter((s) => rentIndex(d.rent ?? [], s.month, proofsOnly) >= 0);
    const usesMonthly = (d.rent?.length ?? 0) > 0 || Object.keys(d.claims ?? {}).length > 0;
    // A month in no pay group is one nobody decided the person's pay for: said on its own.
    const noGroup = new Set(d.monthsWithoutPayGroup ?? []);
    const unknownNoGroup = rentUnknown.filter((s) => noGroup.has(s.month));
    const unknownOther = rentUnknown.filter((s) => !noGroup.has(s.month));
    if (unknownNoGroup.length > 0)
      issues.push(
        issue('TAX_NO_PAY_GROUP', 'blocking', {
          months: unknownNoGroup.map((s) => s.month).join(','),
        }),
      );
    if (unknownOther.length > 0)
      issues.push(
        issue('TAX_HISTORY_INCOMPLETE', 'blocking', {
          months: String(inferred.length),
          rentMonths: String(unknownOther.length),
        }),
      );
    else if (rentUnknown.length === 0 && usesMonthly && inferred.length > 0)
      issues.push(issue('TAX_HISTORY_INCOMPLETE', 'warning', { months: String(inferred.length) }));
    const rent = rentStretches(all, d, proofsOnly);
    // Months known to have paid nothing: shown, so payroll can see why an exemption is lower.
    const nilPayMonths = all.filter((s) => s.nil === true).map((s) => s.month);
    if (nilPayMonths.length > 0)
      issues.push(issue('TAX_NIL_PAY_MONTH', 'warning', { months: nilPayMonths.join(',') }));

    // ---- perquisites
    let car;
    if (d.motorCar) {
      const mc = d.motorCar;
      const months = all.filter((s) => monthOverlaps(s.month, mc.from, mc.to)).length;
      const outcome = services.incomeTaxComponents('motor_car_perquisite', {
        cost_bearer: mc.costBearer,
        engine_band: mc.engineBand,
        with_driver: mc.withDriver,
        months,
      });
      car = { value: moneyOf(outcome.values.get('value')), outcome, months };
    }
    const prev = (d.previousEmployers ?? []).reduce(
      (a, p) => ({
        gross: a.gross + p.grossSalary,
        exemptions: a.exemptions + p.exemptions,
        pt: a.pt + p.professionalTax,
        tds: a.tds + p.tds,
        count: a.count + 1,
      }),
      { gross: 0n, exemptions: 0n, pt: 0n, tds: 0n, count: 0 },
    );

    const ptPast = d.months
      ? d.months.reduce((s, m) => s + m.professionalTax, 0n)
      : (request.professionalTax?.ytd ?? 0n);
    const ptThis = request.professionalTax?.thisPeriod ?? 0n;
    const so = d.houseProperty?.selfOccupiedInterest;
    const legacyOther = t.otherIncome ?? 0n;
    const year = {
      ageBand: t.ageBand,
      resident: t.resident,
      ytdSalary: t.ytdTaxableSalary,
      thisPeriodSalary: request.recurringTaxable,
      projectedSalary: request.fullMonthRecurringTaxable * BigInt(remaining),
      remaining,
      oneOff: request.oneOffTaxable,
      perquisites: (d.perquisites ?? []).map((p) => ({
        code: p.code,
        amount: p.amount,
        ...(p.labelKey !== undefined ? { labelKey: p.labelKey } : {}),
      })),
      ...(car ? { car } : {}),
      previous: prev,
      rent,
      professionalTax: ptPast + ptThis + ptThis * BigInt(remaining),
      allowances: {
        children: d.allowances?.children ?? 0,
        education: d.allowances?.educationAllowance ?? 0n,
        hostel: d.allowances?.hostelAllowance ?? 0n,
        months: all.length,
      },
      heads,
      claims,
      declared,
      parentsSenior: d.parentsSenior ?? false,
      basicAnnual: all.reduce((s, x) => s + x.basic, 0n),
      selfOccupiedInterest: so ? counted('self_occupied_interest', so) : 0n,
      letOutIncome: d.houseProperty?.letOutIncome ?? 0n,
      otherIncome: (d.otherIncome ?? 0n) + legacyOther,
      legacyDeductions: { regime: t.regime, amount: t.deductions ?? 0n },
      relief: d.arrearsRelief ?? 0n,
    };

    const sections = new Map<string, string>();
    const sheetCtx: SheetContext = {
      law,
      section: (field) => {
        let s = sections.get(field);
        if (s === undefined) {
          s = rules.text(field);
          sections.set(field, s);
        }
        return s;
      },
      deductionSection: (head) => {
        const table = rules.lookup('deduction_sections');
        const row = table.rows.find((r) => r.keys[0] === head);
        return row?.value ?? table.default ?? '';
      },
    };
    const regimes = (['new', 'old'] as const).map((r) =>
      computeRegime(r, year, services, sheetCtx),
    );
    const mine = regimes.find((r) => r.regime === applied) ?? (regimes[0] as (typeof regimes)[0]);
    const taxNew = regimes[0]?.annualTax ?? 0n;
    const taxOld = regimes[1]?.annualTax ?? 0n;

    // ---- this period's TDS
    const method = policy?.oneOffMethod ?? 'tax_in_month';
    const soFar = t.ytdTds + prev.tds;
    const due = mine.annualTax > soFar ? mine.annualTax - soFar : 0n;
    const tdsLines: TaxSheetLine[] = [];
    const line = (
      key: string,
      role: TaxSheetLine['role'],
      amount: bigint,
      explain: ExplainBlock[] = [],
      params?: Record<string, string>,
      versionIds: readonly string[] = [],
    ) =>
      tdsLines.push({
        key,
        labelKey: `tax.sheet.${key}`,
        ...(params ? { labelParams: params } : {}),
        role,
        amount,
        ...(key === 'tds.this_period'
          ? { reference: { law, section: rules.text('salary_tds_section') } }
          : {}),
        explain,
        versionIds: uniq([...versionIds]),
      });
    line('tds.annual_tax', 'tax', mine.annualTax, [], { regime: applied });
    line('tds.deducted_here', 'credit', t.ytdTds);
    if (prev.count > 0) line('tds.deducted_previous', 'credit', prev.tds);
    line('tds.remaining', 'total', due);
    const periods = remaining + 1;
    let amount: bigint;
    const explain: ExplainBlock[] = [];
    if (method === 'spread' || remaining === 0) {
      const inst = services.instalment(due, periods);
      explain.push(inst.explain);
      line('tds.instalment', 'tax', inst.amount, [inst.explain], { periods: String(periods) });
      amount = inst.amount;
    } else {
      const regularDue =
        mine.annualTaxWithoutOneOffs > soFar ? mine.annualTaxWithoutOneOffs - soFar : 0n;
      const inst = services.instalment(regularDue, periods);
      explain.push(inst.explain);
      line('tds.instalment', 'tax', inst.amount, [inst.explain], { periods: String(periods) });
      const oneOffTax = mine.annualTax - mine.annualTaxWithoutOneOffs;
      if (request.oneOffTaxable !== 0n) line('tds.one_off', 'tax', oneOffTax);
      amount = inst.amount + oneOffTax;
    }
    const rounded = services.incomeTaxFormula('tds_period_rounding', {
      amount: amount < 0n ? 0n : amount,
    } satisfies Record<string, InputValue>);
    let tds = moneyOf(rounded.value);
    const roundingBlock: ExplainBlock = {
      title: 'tds_period_rounding',
      params: { amount: String(amount) },
      steps: rounded.steps,
    };
    explain.push(roundingBlock);
    if (tds > due) tds = due;
    if (tds < 0n) tds = 0n;
    line('tds.this_period', 'total', tds, [roundingBlock], { method }, rounded.versionIds);
    if (soFar > mine.annualTax)
      issues.push(
        issue('TAX_EXCESS_DEDUCTED', 'warning', { excess: String(soFar - mine.annualTax) }),
      );

    const versionIds = uniq([
      ...rules.versionIds,
      ...regimes.flatMap((r) => r.versionIds),
      ...(car?.outcome.versionIds ?? []),
      ...rounded.versionIds,
    ]);
    const lower: TaxSheet['comparison']['lower'] =
      taxNew < taxOld ? 'new' : taxOld < taxNew ? 'old' : 'equal';
    const sheet: TaxSheet = {
      format: TAX_SHEET_FORMAT,
      calculator: SALARY_TAX_CALCULATOR_ID,
      employeeId: request.employeeId,
      period: request.period,
      law,
      taxYear,
      taxYearStart: tyStart,
      taxYearEnd: tyEnd,
      regime: {
        requested: t.regime,
        applied,
        default: rules.text('default_regime') === 'old' ? 'old' : 'new',
        change,
      },
      proofsOnly,
      ...(nilPayMonths.length > 0 ? { nilPayMonths } : {}),
      comparison: {
        new: taxNew,
        old: taxOld,
        lower,
        difference: taxNew > taxOld ? taxNew - taxOld : taxOld - taxNew,
      },
      regimes: regimes.map((r) => ({
        regime: r.regime,
        lines: r.lines,
        annualTax: r.annualTax,
        annualTaxWithoutOneOffs: r.annualTaxWithoutOneOffs,
      })),
      tds: { method, lines: tdsLines, amount: tds },
      monthRecord: {
        periodFrom: request.period.from,
        taxableSalary: request.recurringTaxable + request.oneOffTaxable,
        hraReceived: thisHra,
        basicSalary: thisBasic,
        professionalTax: ptThis,
        tds,
        regime: applied,
      },
      versionIds,
    };
    return {
      amount: tds,
      explain,
      facts: {
        calculator: SALARY_TAX_CALCULATOR_ID,
        law,
        taxYear,
        section: rules.text('salary_tds_section'),
        regime: applied,
        regimeRequested: t.regime,
        projectedSalary: String(year.ytdSalary + year.thisPeriodSalary + year.projectedSalary),
        annualTax: String(mine.annualTaxWithoutOneOffs),
        annualTaxWithOneOffs: String(mine.annualTax),
        taxNewRegime: String(taxNew),
        taxOldRegime: String(taxOld),
        lowerRegime: lower,
        regimeDifference: String(sheet.comparison.difference),
        oneOffMethod: method,
        proofsOnly: String(proofsOnly),
        periodsRemainingAfterThis: String(remaining),
      },
      issues,
      versionIds,
      sheet,
    };
  },
};
