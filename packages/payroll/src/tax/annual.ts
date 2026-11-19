/**
 * The year's tax under one regime: every statutory step is a components field of the income_tax
 * pack (hra_exemption, allowance_exemptions, salary_income, house_property, deductions,
 * computation); this module only gathers the employee's figures, calls them in order and records
 * the result as tax-sheet lines.
 */
import type { ComponentExplain, InputValue, Value } from '@solarhr/rules';
import { evaluateLookup } from '@solarhr/rules';
import { moneyOf, uniq } from '../context';
import { componentBlocks } from '../lines';
import type { ExplainBlock } from '../output';
import type { IncomeTaxOutcome, TaxServices } from '../tax';
import type { TaxRegime } from './inputs';
import type { RegimeComputation, TaxSheetLine, TaxSheetRole } from './sheet';

/** A stretch of consecutive slots with the same rent entry. */
export interface RentStretch {
  readonly from: string;
  readonly to: string;
  readonly months: number;
  readonly rent: bigint;
  readonly city: string;
  readonly hra: bigint;
  readonly basic: bigint;
}

/** Regime-independent figures for the year. */
export interface YearFigures {
  readonly ageBand: string;
  readonly resident: boolean;
  readonly ytdSalary: bigint;
  readonly thisPeriodSalary: bigint;
  readonly projectedSalary: bigint;
  readonly remaining: number;
  readonly oneOff: bigint;
  readonly perquisites: readonly { code: string; labelKey?: string; amount: bigint }[];
  readonly car?: { readonly value: bigint; readonly outcome: IncomeTaxOutcome; months: number };
  readonly previous: { gross: bigint; exemptions: bigint; pt: bigint; tds: bigint; count: number };
  readonly rent: readonly RentStretch[];
  readonly professionalTax: bigint;
  readonly allowances: { children: number; education: bigint; hostel: bigint; months: number };
  readonly heads: readonly string[];
  /** Head → amount counted (declared or verified by policy). */
  readonly claims: Readonly<Record<string, bigint>>;
  /** Head → amount declared (for the sheet). */
  readonly declared: Readonly<Record<string, bigint>>;
  readonly parentsSenior: boolean;
  readonly basicAnnual: bigint;
  readonly selfOccupiedInterest: bigint;
  readonly letOutIncome: bigint;
  readonly otherIncome: bigint;
  /** Legacy `TaxInput.deductions` (already limited for the requested regime). */
  readonly legacyDeductions: { readonly regime: TaxRegime; readonly amount: bigint };
  readonly relief: bigint;
}

export interface SheetContext {
  readonly law: string;
  readonly section: (field: string) => string;
  readonly deductionSection: (head: string) => string;
}

const get = (o: IncomeTaxOutcome, name: string): bigint => moneyOf(o.values.get(name));

function blocks(o: IncomeTaxOutcome, names: readonly string[], params = {}): ExplainBlock[] {
  const wanted = new Set(names);
  const list: ComponentExplain[] = o.explain.filter((e) => wanted.has(e.name));
  return componentBlocks(list, params);
}

class Lines {
  readonly list: TaxSheetLine[] = [];
  constructor(private readonly sheet: SheetContext) {}
  add(
    key: string,
    role: TaxSheetRole,
    amount: bigint,
    o: {
      labelKey?: string;
      params?: Record<string, string>;
      ref?: string;
      explain?: ExplainBlock[];
      versionIds?: readonly string[];
    } = {},
  ): void {
    this.list.push({
      key,
      labelKey: o.labelKey ?? `tax.sheet.${key}`,
      ...(o.params ? { labelParams: o.params } : {}),
      role,
      amount,
      ...(o.ref !== undefined && o.ref !== ''
        ? { reference: { law: this.sheet.law, section: o.ref } }
        : {}),
      explain: o.explain ?? [],
      versionIds: uniq(o.versionIds ?? []),
    });
  }
}

export interface RegimeResult extends RegimeComputation {
  readonly versionIds: readonly string[];
}

/** Compute one regime. `withOneOffs` false/true both evaluated when there are one-offs. */
export function computeRegime(
  regime: TaxRegime,
  y: YearFigures,
  services: TaxServices,
  sheet: SheetContext,
): RegimeResult {
  const versionIds: string[] = [];
  const run = (field: string, variables: Record<string, InputValue>) => {
    const o = services.incomeTaxComponents(field, variables);
    versionIds.push(...o.versionIds);
    return o;
  };
  const lines = new Lines(sheet);

  // Exempt allowances: HRA per rent stretch, children allowances.
  const hraOutcomes = y.rent.map((s) => ({
    s,
    o: run('hra_exemption', {
      tax_regime: regime,
      hra_received: s.hra,
      basic_salary: s.basic,
      rent_paid: s.rent,
      city: s.city,
    }),
  }));
  const hraExempt = hraOutcomes.reduce((sum, h) => sum + get(h.o, 'exemption'), 0n);
  const allowances = run('allowance_exemptions', {
    tax_regime: regime,
    education_allowance: y.allowances.education,
    hostel_allowance: y.allowances.hostel,
    children: y.allowances.children,
    months: y.allowances.months,
  });
  const allowanceExempt = get(allowances, 'total');

  const perquisites = y.perquisites.reduce((s, p) => s + p.amount, 0n) + (y.car?.value ?? 0n);
  const previousSalary = y.previous.gross - y.previous.exemptions;
  const salary = (gross: bigint) =>
    run('salary_income', {
      tax_regime: regime,
      gross_salary: gross,
      perquisites,
      previous_employer_salary: previousSalary > 0n ? previousSalary : 0n,
      hra_exemption: hraExempt,
      allowance_exemption: allowanceExempt,
      professional_tax: y.professionalTax + y.previous.pt,
    });

  const hp = run('house_property', {
    tax_regime: regime,
    self_occupied_interest: y.selfOccupiedInterest,
    let_out_income: y.letOutIncome,
  });
  const hpIncome = get(hp, 'income');
  const otherIncome = hpIncome + y.otherIncome;

  const dedVars: Record<string, InputValue> = {
    tax_regime: regime,
    age_band: y.ageBand,
    parents_senior: y.parentsSenior,
    basic_salary: y.basicAnnual,
  };
  for (const h of y.heads) dedVars[`claim_${h}`] = y.claims[h] ?? 0n;
  const ded = run('deductions', dedVars);
  const legacy = y.legacyDeductions.regime === regime ? y.legacyDeductions.amount : 0n;
  const deductions = get(ded, 'total') + legacy;

  const baseGross = y.ytdSalary + y.thisPeriodSalary + y.projectedSalary;
  const tax = (sal: IncomeTaxOutcome) =>
    run('computation', {
      salary_income: get(sal, 'net_salary'),
      other_income: otherIncome,
      deductions,
      tax_regime: regime,
      age_band: y.ageBand,
      is_resident: y.resident,
    });
  const salaryRegular = salary(baseGross);
  const taxRegular = tax(salaryRegular);
  const salaryFull = y.oneOff !== 0n ? salary(baseGross + y.oneOff) : salaryRegular;
  const taxFull = y.oneOff !== 0n ? tax(salaryFull) : taxRegular;
  const afterRelief = (o: IncomeTaxOutcome) => {
    const t = get(o, 'total_tax');
    return t > y.relief ? t - y.relief : 0n;
  };

  // ---- sheet (the full year including this period's one-offs)
  const ref = sheet.section;
  lines.add('salary.current.ytd', 'income', y.ytdSalary);
  lines.add('salary.current.this_period', 'income', y.thisPeriodSalary);
  lines.add('salary.current.projected', 'income', y.projectedSalary, {
    params: { periods: String(y.remaining) },
  });
  if (y.oneOff !== 0n) lines.add('salary.current.one_off', 'income', y.oneOff);
  for (const p of y.perquisites)
    lines.add(`perquisite.${p.code}`, 'income', p.amount, {
      labelKey: p.labelKey ?? 'tax.sheet.perquisite',
      params: { code: p.code },
      ref: ref('perquisite_section'),
    });
  if (y.car)
    lines.add('perquisite.motor_car', 'income', y.car.value, {
      params: { months: String(y.car.months) },
      ref: ref('perquisite_section'),
      explain: blocks(y.car.outcome, ['monthly', 'value']),
      versionIds: y.car.outcome.versionIds,
    });
  if (y.previous.count > 0)
    lines.add('salary.previous_employer', 'income', previousSalary, {
      params: {
        employers: String(y.previous.count),
        gross: String(y.previous.gross),
        exemptions: String(y.previous.exemptions),
      },
    });
  lines.add('salary.gross', 'total', get(salaryFull, 'gross'), {
    explain: blocks(salaryFull, ['gross']),
    versionIds: salaryFull.versionIds,
  });
  hraOutcomes.forEach(({ s, o }, i) =>
    lines.add(`exempt.hra.${i + 1}`, 'exempt', get(o, 'exemption'), {
      labelKey: 'tax.sheet.exempt.hra',
      params: {
        from: s.from,
        to: s.to,
        months: String(s.months),
        city: s.city,
        rent: String(s.rent),
      },
      ref: ref('hra_section'),
      explain: blocks(o, [
        'allowed',
        'city_share',
        'limb_received',
        'limb_rent_excess',
        'limb_salary_share',
        'exemption',
      ]),
      versionIds: o.versionIds,
    }),
  );
  if (y.allowances.education !== 0n || y.allowances.hostel !== 0n)
    lines.add('exempt.allowances', 'exempt', allowanceExempt, {
      params: { children: String(y.allowances.children), months: String(y.allowances.months) },
      ref: ref('allowance_exemption_section'),
      explain: blocks(allowances, ['education_exempt', 'hostel_exempt', 'total']),
      versionIds: allowances.versionIds,
    });
  lines.add('deduction.professional_tax', 'deduction', get(salaryFull, 'pt_allowed'), {
    params: { paid: String(y.professionalTax + y.previous.pt) },
    ref: ref('professional_tax_section'),
    explain: blocks(salaryFull, ['pt_allowed']),
  });
  lines.add('salary.net', 'total', get(salaryFull, 'net_salary'), {
    explain: blocks(salaryFull, ['exemptions', 'net_salary']),
  });
  lines.add('deduction.standard', 'deduction', get(taxFull, 'standard_deduction'), {
    ref: ref('standard_deduction_section'),
    explain: blocks(taxFull, ['standard_deduction']),
  });
  if (y.selfOccupiedInterest !== 0n || y.letOutIncome !== 0n)
    lines.add('income.house_property', 'income', hpIncome, {
      params: { claimedInterest: String(y.selfOccupiedInterest) },
      ref: ref('house_property_section'),
      explain: blocks(hp, ['interest_allowed', 'before_setoff', 'income']),
      versionIds: hp.versionIds,
    });
  if (y.otherIncome !== 0n) lines.add('income.other_sources', 'income', y.otherIncome);
  for (const h of y.heads) {
    const allowed = get(ded, `allowed_${h}`);
    const declared = y.declared[h] ?? 0n;
    if (allowed === 0n && declared === 0n) continue;
    lines.add(`deduction.${h}`, 'deduction', allowed, {
      params: { declared: String(declared), counted: String(y.claims[h] ?? 0n) },
      ref: sheet.deductionSection(h),
      explain: blocks(ded, [`eligible_${h}`, `allowed_${h}`]),
    });
  }
  if (legacy !== 0n) lines.add('deduction.pre_limited', 'deduction', legacy);
  lines.add('deduction.total', 'total', deductions, {
    explain: blocks(ded, ['combined_allowed', 'nps_employer_limit', 'total']),
    versionIds: ded.versionIds,
  });
  lines.add('income.taxable', 'total', get(taxFull, 'taxable_income'), {
    explain: blocks(taxFull, ['taxable_income']),
  });
  lines.add('tax.slab', 'tax', get(taxFull, 'base_tax'), {
    ref: regime === 'new' ? ref('new_regime_section') : '',
    explain: blocks(taxFull, ['base_tax']),
  });
  lines.add('tax.rebate', 'credit', get(taxFull, 'rebate'), {
    ref: ref('rebate_section'),
    explain: blocks(taxFull, ['rebate_limit', 'rebate']),
  });
  lines.add('tax.surcharge', 'tax', get(taxFull, 'surcharge'), {
    explain: blocks(taxFull, ['surcharge_floor', 'tax_at_floor', 'surcharge']),
  });
  lines.add('tax.cess', 'tax', get(taxFull, 'cess'), { explain: blocks(taxFull, ['cess']) });
  lines.add('tax.total', 'total', get(taxFull, 'total_tax'), {
    explain: blocks(taxFull, ['tax_after_rebate', 'total_tax']),
    versionIds: taxFull.versionIds,
  });
  if (y.relief !== 0n)
    lines.add('tax.relief', 'credit', get(taxFull, 'total_tax') - afterRelief(taxFull), {
      params: { claimed: String(y.relief) },
      ref: ref('arrears_relief_section'),
    });
  lines.add('tax.annual', 'total', afterRelief(taxFull));

  return {
    regime,
    lines: lines.list,
    annualTax: afterRelief(taxFull),
    annualTaxWithoutOneOffs: afterRelief(taxRegular),
    versionIds: uniq(versionIds),
  };
}

/** Role of a wage category from `income_tax.salary_categories` (default from the pack). */
export function categoryRole(
  services: TaxServices,
  cache: Map<string, string>,
  category: string,
): string {
  let role = cache.get(category);
  if (role === undefined) {
    const v: Value = evaluateLookup(services.incomeTaxRules().lookup('salary_categories'), [
      category,
    ]);
    role = v.t === 'text' ? v.v : '';
    cache.set(category, role);
  }
  return role;
}
