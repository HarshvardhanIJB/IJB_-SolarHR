import { hasPermission, type ScopedSession } from '@solarhr/core';
import {
  payGroupOfPerson,
  projectTaxYear,
  type DeclarationReader,
  type TaxProjection,
} from '@solarhr/module-payroll-run';
import { taxLineWords } from '@solarhr/module-payroll-run/pure';
import { delegated, ownPerson, today } from './context';
import { emptyData, openData } from './data';
import { inForceOf, requireYear, versionsOf, type Regime } from './declarations';
import { declaredTaxOf, latestDecisions } from './items';
import { proofsOnlyOn } from './pure';
import { activeWindow } from './windows';

/*
 * The two regimes side by side for this tax year with what the person has declared, and what will be
 * deducted each month. Every figure is the payroll engine's own projection; nothing is computed here.
 * After the cut-off the months count verified amounts only, so the recovery shows before it happens.
 */

export interface RegimeSide {
  regime: Regime;
  /** The year's tax on the figures of the first month still to be paid. */
  annualTax: string;
  /** What is deducted or will be, over the whole year (includes any recovery after the cut-off). */
  yearTotal: string;
  /** The deduction of the next month still to be paid. */
  nextMonth: string | null;
  months: { month: string; tds: string; actual: boolean; proofsOnly: boolean }[];
  /** The engine's own lines for this regime, in the calculation sheet's words. */
  lines: {
    key: string;
    label: string;
    role: string;
    amount: string;
    section: string | null;
  }[];
}

export type Comparison =
  | { status: 'not_in_payroll' }
  | { status: 'cannot_compute'; problems: string[] }
  | {
      status: 'ok';
      taxYear: string;
      basis: 'draft' | 'submitted';
      /** The regime the pay run applies on these figures. */
      applied: Regime;
      lower: 'new' | 'old' | 'equal';
      difference: string;
      new: RegimeSide;
      old: RegimeSide;
      /** Earlier months with rent declared and no pay on record: the pay run blocks the person. */
      rentMonthsWithoutPay: number;
      /** Where the monthly deduction rises because unverified amounts stop counting. */
      recovery: { fromMonth: string; before: string; after: string } | null;
      /** Pay of earlier months of this year is not in these figures: it has not been brought in. */
      earlierMissing?: boolean;
    };

const sideOf = (regime: Regime, projection: TaxProjection): RegimeSide => {
  const sheet = projection.sheet!;
  const mine = sheet.regimes.find((r) => r.regime === regime)!;
  const upcoming = projection.months.find((m) => !m.actual);
  return {
    regime,
    annualTax: String(mine.annualTax),
    yearTotal: String(projection.months.reduce((sum, m) => sum + m.tds, 0n)),
    nextMonth: upcoming ? String(upcoming.tds) : null,
    months: projection.months.map((m) => ({
      month: m.month,
      tds: String(m.tds),
      actual: m.actual,
      proofsOnly: m.proofsOnly,
    })),
    lines: mine.lines.map((l) => ({
      key: l.key,
      label: taxLineWords(l.key, l.labelKey),
      role: l.role,
      amount: String(l.amount),
      section: l.reference?.section ?? null,
    })),
  };
};

export async function compareRegimes(
  s: ScopedSession,
  input: { taxYear: string; basis?: 'draft' | 'submitted' | undefined },
): Promise<Comparison> {
  const me = await ownPerson(s);
  const rules = await requireYear(s, input.taxYear);
  const on = await today(s);
  const rows = (await versionsOf(s, [me.personId], rules.label)).get(me.personId) ?? [];
  const inForce = await inForceOf(s, me.personId, rules, rows);
  const draft = input.basis === 'draft' ? rows.find((r) => r.status === 'draft') : undefined;
  const data = draft ? await openData(s, draft.dataEnc) : (inForce?.data ?? emptyData());
  const chosen = (draft ? (draft.regime as Regime | null) : (inForce?.regime ?? null)) ?? null;

  // The person's own pay, read with the one right the projection needs.
  const payroll = hasPermission(s.actor, 'payroll.result.read')
    ? s
    : delegated(s, ['payroll.result.read']);
  const within = on < rules.start ? rules.start : on > rules.end ? rules.end : on;
  const payGroupId = await payGroupOfPerson(payroll, { personId: me.personId, date: within });
  if (!payGroupId) return { status: 'not_in_payroll' };

  const window = await activeWindow(s, rules.label);
  const windowMonth = window ? Number(window.verifiedOnlyFrom.slice(5, 7)) : undefined;
  const decisions =
    (await latestDecisions(s, [me.personId], rules.label)).get(me.personId) ?? new Map();

  const project = (regime: Regime) => {
    const declaredBy: DeclarationReader = async (_s, query) =>
      declaredTaxOf({
        regime,
        data,
        decisions,
        notCounted: draft ? {} : (inForce?.notCounted ?? {}),
        proofsOnly: proofsOnlyOn(
          rules.start,
          query.payDate,
          windowMonth ?? query.policyProofsFromMonth,
        ),
        // A comparison shows either regime whatever was applied so far.
        regimeReopened: true,
        ...(windowMonth !== undefined ? { proofsFromMonth: windowMonth } : {}),
      });
    return projectTaxYear(payroll, {
      personId: me.personId,
      payGroupId,
      taxYear: { start: rules.start, end: rules.end },
      declaredBy,
    });
  };
  const newer = await project('new');
  const older = await project('old');
  // A failed projection still carries the last locked month's sheet: never show that as this answer.
  if (!newer.sheet || !older.sheet || newer.problems.length > 0 || older.problems.length > 0)
    return { status: 'cannot_compute', problems: newer.problems.concat(older.problems) };

  const applied = chosen ?? rules.defaultRegime;
  const sides = { new: sideOf('new', newer), old: sideOf('old', older) };
  const months = sides[applied].months.filter((m) => !m.actual);
  const first = months.findIndex((m) => m.proofsOnly);
  const recovery =
    first > 0 && BigInt(months[first]!.tds) > BigInt(months[first - 1]!.tds)
      ? {
          fromMonth: months[first]!.month,
          before: months[first - 1]!.tds,
          after: months[first]!.tds,
        }
      : null;
  const taxNew = BigInt(sides.new.annualTax);
  const taxOld = BigInt(sides.old.annualTax);
  return {
    status: 'ok',
    taxYear: rules.label,
    basis: draft ? 'draft' : 'submitted',
    applied,
    lower: taxNew < taxOld ? 'new' : taxOld < taxNew ? 'old' : 'equal',
    difference: String(taxNew > taxOld ? taxNew - taxOld : taxOld - taxNew),
    ...sides,
    rentMonthsWithoutPay: Math.max(newer.rentMonthsWithoutPay, older.rentMonthsWithoutPay),
    recovery,
    ...(newer.earlierMissing ? { earlierMissing: true } : {}),
  };
}
