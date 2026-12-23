import { z } from 'zod';
import { ValidationError } from '@solarhr/core';
import type { FieldValue } from '@solarhr/rules';
import { MEASURE_KEY } from './constants';
import {
  CYCLE_UNITS,
  ROUNDINGS,
  formatBps,
  formatMilli,
  formatRupees,
  isDate,
  parseMilli,
  parseRupees,
  percentToBps,
  type Kind,
  type SchemeTerms,
} from './pure';

/*
 * What a person types to define one version of a scheme (`SchemeSpec`), the rule-pack values it
 * becomes (`specToValues`), and the plain terms a computation reads from stored values (`readTerms`).
 * Money is rupees with up to two places, shares and attainment are percents, measured values are
 * decimals; nothing is a float, everything is parsed to whole paise, basis points or thousandths.
 */

const rupees = z.string().regex(/^\d{1,15}(\.\d{1,2})?$/);
const percent = z.string().regex(/^\d{1,6}(\.\d{1,2})?$/);
const decimal = z.string().regex(/^\d{1,15}(\.\d{1,3})?$/);
const codes = z.string().max(400);
const edge = z.union([decimal, z.null()]);

export const schemeSpecSchema = z.object({
  measureKey: z.string().regex(MEASURE_KEY),
  eligibleDepartments: codes,
  eligibleGrades: codes,
  eligibleDesignations: codes,
  eligiblePeople: codes,
  noticeEligible: z.boolean(),
  rounding: z.enum(ROUNDINGS),
  capPerCycle: rupees,
  capPerYear: rupees,
  capYear: z.enum(['fy', 'calendar']),
  cycle: z.enum(CYCLE_UNITS),
  cycleAnchor: z.string().refine(isDate),
  payComponent: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
  personPart: z.enum(['by_day', 'cutoff']).optional(),
  cutoffDay: z.number().int().min(1).max(31).optional(),
  shortCycle: z.enum(['prorate', 'full']).optional(),
  baseAmount: rupees.optional(),
  targetValue: decimal.optional(),
  thresholds: z
    .array(z.object({ upTo: z.union([percent, z.null()]), payout: percent }))
    .max(30)
    .optional(),
  slabs: z
    .array(z.object({ upTo: edge, rate: rupees }))
    .max(30)
    .optional(),
  slabMode: z.enum(['all_units', 'within_slab']).optional(),
  dealBasis: z.enum(['fixed', 'share_of_value']).optional(),
  dealAmount: rupees.optional(),
  dealShare: percent.optional(),
  milestoneAmount: rupees.optional(),
  roleShares: z
    .array(
      z.object({
        role: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
        bps: z.number().int().min(1).max(10_000),
      }),
    )
    .max(20)
    .optional(),
  referralAmount: rupees.optional(),
  referralDays: z.number().int().min(0).max(3650).optional(),
  retentionAmount: rupees.optional(),
  retentionUntil: z.string().refine(isDate).optional(),
  clawbackDays: z.number().int().min(0).max(3650).optional(),
});
export type SchemeSpec = z.infer<typeof schemeSpecSchema>;

const bad = (code: string): never => {
  throw new ValidationError(`errors.incentives.${code}`);
};
const need = <T>(value: T | undefined, code = 'specIncomplete'): T =>
  value === undefined ? bad(code) : value;

const money = (text: string): FieldValue => ({
  kind: 'money',
  paise: (parseRupees(text) ?? bad('specIncomplete')).toString(),
});
const count = (value: string | number): FieldValue => ({ kind: 'count', value: String(value) });
const text = (value: string): FieldValue => ({ kind: 'text', value });
const tidy = (list: string): string =>
  list
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean)
    .join(',');

/** The rule-pack values for a spec of this kind. Refuses a spec that does not make a usable scheme. */
export function specToValues(kind: Kind, spec: SchemeSpec): Record<string, FieldValue> {
  const values: Record<string, FieldValue> = {
    measure_key: text(spec.measureKey),
    eligible_departments: text(tidy(spec.eligibleDepartments)),
    eligible_grades: text(tidy(spec.eligibleGrades)),
    eligible_designations: text(tidy(spec.eligibleDesignations)),
    eligible_people: text(tidy(spec.eligiblePeople)),
    notice_eligible: { kind: 'boolean', value: spec.noticeEligible },
    rounding: text(spec.rounding),
    cap_per_cycle: money(spec.capPerCycle),
    cap_per_year: money(spec.capPerYear),
    cap_year: text(spec.capYear),
    cycle: text(spec.cycle),
    cycle_anchor: { kind: 'date', value: spec.cycleAnchor },
    pay_component: text(spec.payComponent),
  };
  if (kind === 'target' || kind === 'slab') {
    values.person_part = text(need(spec.personPart));
    values.cutoff_day = count(need(spec.cutoffDay));
    values.short_cycle = text(need(spec.shortCycle));
  }
  if (kind === 'target') {
    values.base_amount = money(need(spec.baseAmount));
    values.target_value = count(need(spec.targetValue));
    const rows = need(spec.thresholds);
    if (rows.length === 0) bad('thresholdsNeeded');
    rows.forEach((r, i) => {
      if ((r.upTo === null) !== (i === rows.length - 1)) bad('thresholdsOrder');
    });
    values.thresholds = {
      kind: 'slabs',
      mode: 'flat',
      basis: 'count',
      result: 'rate',
      rows: rows.map((r) => ({ upTo: r.upTo, value: r.payout })),
    };
  }
  if (kind === 'slab') {
    const rows = need(spec.slabs);
    if (rows.length === 0) bad('slabsNeeded');
    rows.forEach((r, i) => {
      if ((r.upTo === null) !== (i === rows.length - 1)) bad('slabsOrder');
    });
    values.slabs = {
      kind: 'slabs',
      mode: 'flat',
      basis: 'count',
      result: 'money',
      rows: rows.map((r) => ({
        upTo: r.upTo,
        value: (parseRupees(r.rate) ?? bad('specIncomplete')).toString(),
      })),
    };
    values.slab_mode = text(need(spec.slabMode));
  }
  if (kind === 'deal') {
    const basis = need(spec.dealBasis);
    values.deal_basis = text(basis);
    values.deal_amount = money(need(spec.dealAmount));
    values.deal_share = { kind: 'rate', percent: need(spec.dealShare) };
  }
  if (kind === 'milestone') {
    values.milestone_amount = money(need(spec.milestoneAmount));
    const roles = need(spec.roleShares);
    if (roles.reduce((n, r) => n + r.bps, 0) !== 10_000) bad('roleSharesTotal');
    values.role_shares = {
      kind: 'lookup',
      dimensions: ['role'],
      result: 'count',
      rows: roles.map((r) => ({ keys: [r.role], value: String(r.bps) })),
    };
  }
  if (kind === 'referral') {
    values.referral_amount = money(need(spec.referralAmount));
    values.referral_days = count(need(spec.referralDays));
  }
  if (kind === 'retention') {
    values.retention_amount = money(need(spec.retentionAmount));
    values.retention_until = { kind: 'date', value: need(spec.retentionUntil) };
    values.clawback_days = count(need(spec.clawbackDays));
  }
  return values;
}

// ---------------------------------------------------------------------------------- reading

function field<K extends FieldValue['kind']>(
  values: Record<string, FieldValue>,
  name: string,
  kind: K,
): Extract<FieldValue, { kind: K }> {
  const v = values[name];
  if (!v || v.kind !== kind) return bad('badPack');
  return v as Extract<FieldValue, { kind: K }>;
}
const t = (values: Record<string, FieldValue>, name: string) => field(values, name, 'text').value;
const split = (list: string): string[] =>
  list
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);
const whole = (values: Record<string, FieldValue>, name: string): number => {
  const n = Number(field(values, name, 'count').value);
  return Number.isInteger(n) && n >= 0 ? n : bad('badPack');
};
const oneOf = <T extends string>(value: string, options: readonly T[]): T =>
  (options as readonly string[]).includes(value) ? (value as T) : bad('badPack');

/** What a version of a scheme's pack says, as plain terms the computation reads. */
export function readTerms(kind: Kind, values: Record<string, FieldValue>): SchemeTerms {
  const base: SchemeTerms = {
    kind,
    measureKey: t(values, 'measure_key'),
    eligibility: {
      departments: split(t(values, 'eligible_departments')),
      grades: split(t(values, 'eligible_grades')),
      designations: split(t(values, 'eligible_designations')),
      people: split(t(values, 'eligible_people')),
    },
    noticeEligible: field(values, 'notice_eligible', 'boolean').value,
    rounding: oneOf(t(values, 'rounding'), ROUNDINGS),
    capPerCyclePaise: BigInt(field(values, 'cap_per_cycle', 'money').paise),
    capPerYearPaise: BigInt(field(values, 'cap_per_year', 'money').paise),
    capYear: oneOf(t(values, 'cap_year'), ['fy', 'calendar'] as const),
    personPart: 'by_day',
    cutoffDay: 1,
    shortCycle: 'full',
    payComponent: t(values, 'pay_component'),
    cycleUnit: oneOf(t(values, 'cycle'), CYCLE_UNITS),
    cycleAnchor: field(values, 'cycle_anchor', 'date').value,
  };
  if (kind === 'target' || kind === 'slab') {
    base.personPart = oneOf(t(values, 'person_part'), ['by_day', 'cutoff'] as const);
    base.cutoffDay = whole(values, 'cutoff_day');
    base.shortCycle = oneOf(t(values, 'short_cycle'), ['prorate', 'full'] as const);
  }
  if (kind === 'target') {
    const rows = field(values, 'thresholds', 'slabs').rows;
    base.target = {
      baseAmountPaise: BigInt(field(values, 'base_amount', 'money').paise),
      targetMilli: parseMilli(field(values, 'target_value', 'count').value) ?? bad('badPack'),
      thresholds: rows.map((r) => ({
        upToBps: r.upTo === null ? null : (percentToBps(r.upTo) ?? bad('badPack')),
        payoutBps: percentToBps(r.value) ?? bad('badPack'),
      })),
    };
  }
  if (kind === 'slab') {
    const rows = field(values, 'slabs', 'slabs').rows;
    base.slab = {
      mode: oneOf(t(values, 'slab_mode'), ['all_units', 'within_slab'] as const),
      rows: rows.map((r) => ({
        upToMilli: r.upTo === null ? null : (parseMilli(r.upTo) ?? bad('badPack')),
        ratePaise: BigInt(r.value),
      })),
    };
  }
  if (kind === 'deal') {
    base.deal = {
      basis: oneOf(t(values, 'deal_basis'), ['fixed', 'share_of_value'] as const),
      amountPaise: BigInt(field(values, 'deal_amount', 'money').paise),
      shareBps: percentToBps(field(values, 'deal_share', 'rate').percent) ?? bad('badPack'),
    };
  }
  if (kind === 'milestone') {
    const rows = field(values, 'role_shares', 'lookup').rows;
    const roleShares = rows.map((r) => ({ role: r.keys[0] ?? '', bps: Number(r.value) }));
    if (roleShares.reduce((n, r) => n + r.bps, 0) !== 10_000) bad('badPack');
    base.milestone = {
      amountPaise: BigInt(field(values, 'milestone_amount', 'money').paise),
      roleShares,
    };
  }
  if (kind === 'referral') {
    base.referral = {
      amountPaise: BigInt(field(values, 'referral_amount', 'money').paise),
      days: BigInt(whole(values, 'referral_days')),
    };
  }
  if (kind === 'retention') {
    base.retention = {
      amountPaise: BigInt(field(values, 'retention_amount', 'money').paise),
      until: field(values, 'retention_until', 'date').value,
      clawbackDays: whole(values, 'clawback_days'),
    };
  }
  return base;
}

/** The spec a stored version corresponds to, to fill the form for a new version. */
export function valuesToSpec(kind: Kind, values: Record<string, FieldValue>): SchemeSpec {
  const terms = readTerms(kind, values);
  const spec: SchemeSpec = {
    measureKey: terms.measureKey,
    eligibleDepartments: terms.eligibility.departments.join(','),
    eligibleGrades: terms.eligibility.grades.join(','),
    eligibleDesignations: terms.eligibility.designations.join(','),
    eligiblePeople: terms.eligibility.people.join(','),
    noticeEligible: terms.noticeEligible,
    rounding: terms.rounding,
    capPerCycle: formatRupees(terms.capPerCyclePaise),
    capPerYear: formatRupees(terms.capPerYearPaise),
    capYear: terms.capYear,
    cycle: terms.cycleUnit,
    cycleAnchor: terms.cycleAnchor,
    payComponent: terms.payComponent,
  };
  if (kind === 'target' || kind === 'slab') {
    spec.personPart = terms.personPart;
    spec.cutoffDay = terms.cutoffDay;
    spec.shortCycle = terms.shortCycle;
  }
  if (terms.target) {
    spec.baseAmount = formatRupees(terms.target.baseAmountPaise);
    spec.targetValue = formatMilli(terms.target.targetMilli);
    spec.thresholds = terms.target.thresholds.map((r) => ({
      upTo: r.upToBps === null ? null : formatBps(r.upToBps),
      payout: formatBps(r.payoutBps),
    }));
  }
  if (terms.slab) {
    spec.slabMode = terms.slab.mode;
    spec.slabs = terms.slab.rows.map((r) => ({
      upTo: r.upToMilli === null ? null : formatMilli(r.upToMilli),
      rate: formatRupees(r.ratePaise),
    }));
  }
  if (terms.deal) {
    spec.dealBasis = terms.deal.basis;
    spec.dealAmount = formatRupees(terms.deal.amountPaise);
    spec.dealShare = formatBps(terms.deal.shareBps);
  }
  if (terms.milestone) {
    spec.milestoneAmount = formatRupees(terms.milestone.amountPaise);
    spec.roleShares = terms.milestone.roleShares;
  }
  if (terms.referral) {
    spec.referralAmount = formatRupees(terms.referral.amountPaise);
    spec.referralDays = Number(terms.referral.days);
  }
  if (terms.retention) {
    spec.retentionAmount = formatRupees(terms.retention.amountPaise);
    spec.retentionUntil = terms.retention.until;
    spec.clawbackDays = terms.retention.clawbackDays;
  }
  return spec;
}
