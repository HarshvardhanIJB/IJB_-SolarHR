import { and, eq, gt, gte, inArray, isNotNull, isNull, ne, notExists } from '@solarhr/db/orm';
import {
  employments,
  payrollAdjustments,
  payrollAdjustmentTypes,
  payrollRunPeople,
  payrollRuns,
  settlementOvertimeOwed,
  settlements,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import {
  priceClosedMonth,
  registerAfterExitWaiting,
  registerPayrollInputSource,
  registerRunLockedHook,
  type MonthWages,
  type PayrollInputItem,
} from '@solarhr/module-payroll-run';
import {
  closedPersonMonth,
  holdsMore,
  paysExtra,
  personMonthAsOf,
  removeEmptyOwedReadBy,
  type ExtraWorkMonth,
} from '@solarhr/module-period-close';
import { AUDIT, OVERTIME_OWED_SOURCE, OVERTIME_OWED_SOURCE_LABEL, SEAL } from './constants';
import { sealJson, trustedSession, unsealJson } from './context';
import type { SettlementRow } from './settlements';

/*
 * A leaver's extra work that their settlement went ahead without: recorded by attendance month as
 * owed, and paid after exit (WP-39) by a supplementary run once that month is closed. It stays on
 * record, and on every month's close checks, until a locked run has paid it. No amount is kept: the
 * money is the closed month's hours at the wages of the settlement.
 */

/**
 * Replaces what a settlement records as owed with what it does not hold now; paid months stay. A
 * month unchanged is left as it is; one recorded, replaced or removed is audited (never an amount).
 */
export async function recordOvertimeOwed(
  s: ScopedSession,
  row: SettlementRow,
  months: readonly ExtraWorkMonth[],
  wages: MonthWages | undefined,
): Promise<void> {
  const t = trustedSession(s);
  const own = and(
    eq(settlementOvertimeOwed.orgId, t.actor.orgId),
    eq(settlementOvertimeOwed.settlementId, row.id),
  );
  const rows = await t.tx.select().from(settlementOvertimeOwed).where(own);
  const paid = new Set(rows.filter((x) => x.paidAt !== null).map((x) => x.periodFrom));
  const before = new Map(rows.filter((x) => x.paidAt === null).map((x) => [x.periodFrom, x]));
  const after = new Map(months.filter((m) => !paid.has(m.from)).map((m) => [m.from, m]));
  // A result that is ok was worked from wages: without them the money could never be worked out.
  if (after.size > 0 && !wages) throw new Error('No wages to record the overtime owed with.');
  const note = (action: string, periodFrom: string) =>
    s.audit({
      action: `settlements.overtime_owed.${action}`,
      entityType: AUDIT.settlement,
      entityId: row.id,
      metadata: { personId: row.personId, periodFrom },
    });
  const unchanged = async (from: string) => {
    const had = before.get(from);
    const is = after.get(from);
    if (!had || !is || !wages) return false;
    const kept = await unsealJson<MonthWages>(t, SEAL.overtimeWages, had.wagesEnc);
    return (
      had.periodTo === is.to &&
      had.minutes === is.minutes &&
      had.days === is.days &&
      kept.ordinary === wages.ordinary &&
      kept.code === wages.code &&
      kept.state === wages.state
    );
  };
  for (const from of new Set([...before.keys(), ...after.keys()])) {
    if (await unchanged(from)) continue;
    const month = after.get(from);
    if (before.has(from))
      await t.tx
        .delete(settlementOvertimeOwed)
        .where(and(own, eq(settlementOvertimeOwed.periodFrom, from)));
    if (!month) {
      await note('removed', from);
      continue;
    }
    await t.tx.insert(settlementOvertimeOwed).values({
      orgId: t.actor.orgId,
      settlementId: row.id,
      personId: row.personId,
      legalEntityId: row.legalEntityId,
      periodFrom: month.from,
      periodTo: month.to,
      minutes: month.minutes,
      days: month.days,
      wagesEnc: await sealJson(t, SEAL.overtimeWages, wages!),
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    });
    await note(before.has(from) ? 'replaced' : 'recorded', from);
  }
}

/**
 * Open owed months of settlements approved or paid (a draft may still take them in itself), of people
 * not taken on again since.
 */
async function payable(t: ScopedSession, personIds: readonly string[], legalEntityId: string) {
  if (personIds.length === 0) return [];
  return t.tx
    .select({ owed: settlementOvertimeOwed })
    .from(settlementOvertimeOwed)
    .innerJoin(settlements, eq(settlements.id, settlementOvertimeOwed.settlementId))
    .where(
      and(
        eq(settlementOvertimeOwed.orgId, t.actor.orgId),
        eq(settlementOvertimeOwed.legalEntityId, legalEntityId),
        inArray(settlementOvertimeOwed.personId, [...personIds]),
        isNull(settlementOvertimeOwed.paidAt),
        inArray(settlements.status, ['approved', 'paid']),
        // Taken on again since: what was owed is settled by hand (the month's close lists it), and
        // is never paid by a later payment after exit.
        notExists(
          t.tx
            .select({ id: employments.id })
            .from(employments)
            .where(
              and(
                eq(employments.orgId, settlementOvertimeOwed.orgId),
                eq(employments.personId, settlementOvertimeOwed.personId),
                gt(employments.startDate, settlements.lastWorkingDay),
              ),
            ),
        ),
      ),
    )
    .orderBy(settlementOvertimeOwed.periodFrom);
}

/** A month HR settles by hand, with the hours to settle once it is closed. */
export interface OwedToSettle {
  id: string;
  periodFrom: string;
  periodTo: string;
  /**
   * `rehired`: owed to someone since taken on again, whom no payment after exit will pay.
   * `difference`: the month was closed again holding more than was paid.
   */
  kind: 'rehired' | 'difference';
  /** Until the month is closed nobody knows what there is to settle, and it cannot be closed. */
  closed: boolean;
  minutes: number;
  /** Days off worked that are paid as holiday work. */
  days: number;
}

type ClosedMonth = NonNullable<Awaited<ReturnType<typeof closedPersonMonth>>>;

/** The overtime hours a closed month pays: the company's count, or the statute's where chosen. */
const minutesOf = (month: ClosedMonth) =>
  month.overtimeStatutory &&
  !month.overtimeStatutory.rejected &&
  month.overtimeStatutory.statutoryHours
    ? month.overtimeStatutory.minutes
    : month.overtimeMinutes;

/** A settlement's owed months that are settled by hand. */
export async function owedToSettle(s: ScopedSession, row: SettlementRow): Promise<OwedToSettle[]> {
  if (row.status !== 'approved' && row.status !== 'paid') return [];
  const t = trustedSession(s);
  const rows = await t.tx
    .select()
    .from(settlementOvertimeOwed)
    .where(
      and(
        eq(settlementOvertimeOwed.orgId, t.actor.orgId),
        eq(settlementOvertimeOwed.settlementId, row.id),
      ),
    )
    .orderBy(settlementOvertimeOwed.periodFrom);
  if (rows.length === 0) return [];
  const [again] = await t.tx
    .select({ id: employments.id })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, t.actor.orgId),
        eq(employments.personId, row.personId),
        gt(employments.startDate, row.lastWorkingDay),
      ),
    )
    .limit(1);
  const out: OwedToSettle[] = [];
  for (const owed of rows) {
    const at = {
      personId: owed.personId,
      legalEntityId: owed.legalEntityId,
      periodFrom: owed.periodFrom,
    };
    const month = await closedPersonMonth(t, at);
    const base = { id: owed.id, periodFrom: owed.periodFrom, periodTo: owed.periodTo };
    if (owed.paidAt === null) {
      if (!again) continue;
      out.push({
        ...base,
        kind: 'rehired',
        closed: month !== null,
        minutes: month ? minutesOf(month) : 0,
        days: month?.holidayWork.length ?? 0,
      });
    } else if (owed.paidRunId && month) {
      const paid = await personMonthAsOf(t, { ...at, at: owed.paidAt });
      if (!paid || !holdsMore(month, paid)) continue;
      out.push({
        ...base,
        kind: 'difference',
        closed: true,
        minutes: Math.max(0, minutesOf(month) - minutesOf(paid)),
        days: Math.max(0, month.holidayWork.length - paid.holidayWork.length),
      });
    }
  }
  return out;
}

/**
 * The money a month to be settled by hand comes to at the settlement's wages, as a run would price
 * it: the whole month, or for a difference what it holds beyond what was paid. Null while the month
 * is open or where it cannot be priced.
 */
export async function owedAmount(
  s: ScopedSession,
  item: OwedToSettle,
  payDate: string,
): Promise<bigint | null> {
  if (!item.closed) return null;
  const t = trustedSession(s);
  const [owed] = await t.tx
    .select()
    .from(settlementOvertimeOwed)
    .where(
      and(eq(settlementOvertimeOwed.orgId, t.actor.orgId), eq(settlementOvertimeOwed.id, item.id)),
    );
  if (!owed) return null;
  const input = {
    personId: owed.personId,
    legalEntityId: owed.legalEntityId,
    periodFrom: owed.periodFrom,
    payDate,
    wages: await unsealJson<MonthWages>(t, SEAL.overtimeWages, owed.wagesEnc),
  };
  const total = async (asOf?: Date) => {
    const money = await priceClosedMonth(t, { ...input, ...(asOf ? { asOf } : {}) });
    return money ? money.overtime + money.holiday : null;
  };
  const now = await total();
  if (now === null || item.kind === 'rehired' || !owed.paidAt) return now;
  const before = await total(owed.paidAt);
  return before === null ? null : now > before ? now - before : 0n;
}

/** The owed months of a settlement HR has settled by hand, by the month's first day. */
export async function handClosedMonths(
  s: ScopedSession,
  settlementId: string,
): Promise<Set<string>> {
  const t = trustedSession(s);
  const rows = await t.tx
    .select({ periodFrom: settlementOvertimeOwed.periodFrom })
    .from(settlementOvertimeOwed)
    .where(
      and(
        eq(settlementOvertimeOwed.orgId, t.actor.orgId),
        eq(settlementOvertimeOwed.settlementId, settlementId),
        isNotNull(settlementOvertimeOwed.adjustedAt),
      ),
    );
  return new Set(rows.map((r) => r.periodFrom));
}

/** Marks an owed month as settled by HR: no run pays it, and no list shows it again. */
export async function closeOwedByHand(
  s: ScopedSession,
  owedId: string,
  input: { at: Date; reference: string },
): Promise<void> {
  await trustedSession(s)
    .tx.update(settlementOvertimeOwed)
    .set({
      paidAt: input.at,
      adjustedAt: input.at,
      adjustmentRef: input.reference,
      updatedAt: input.at,
      updatedBy: s.actor.userId,
    })
    .where(eq(settlementOvertimeOwed.id, owedId));
}

/**
 * The approved payroll adjustments of a person in runs from an owed month on, offered as what may
 * have paid it. No amounts. One is not required: a run of the same month may have paid the hours.
 */
export async function adjustmentsFor(
  s: ScopedSession,
  personId: string,
  item: OwedToSettle,
): Promise<{ id: string; month: string; type: string }[]> {
  const t = trustedSession(s);
  const rows = await t.tx
    .select({
      id: payrollAdjustments.id,
      month: payrollRuns.periodFrom,
      type: payrollAdjustmentTypes.label,
    })
    .from(payrollAdjustments)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollAdjustments.runId))
    .innerJoin(payrollAdjustmentTypes, eq(payrollAdjustmentTypes.id, payrollAdjustments.typeId))
    .where(
      and(
        eq(payrollAdjustments.orgId, t.actor.orgId),
        eq(payrollAdjustments.personId, personId),
        eq(payrollAdjustments.status, 'approved'),
        ne(payrollRuns.status, 'cancelled'),
        gte(payrollRuns.periodTo, item.periodFrom),
      ),
    )
    .orderBy(payrollRuns.periodFrom)
    .limit(20);
  return rows.map((r) => ({ id: r.id, month: r.month.slice(0, 7), type: r.type }));
}

/** Each owed row whose month can be paid now, with its money. */
async function priced(
  t: ScopedSession,
  personIds: readonly string[],
  legalEntityId: string,
  payDate: string,
) {
  const out = [];
  for (const { owed } of await payable(t, personIds, legalEntityId)) {
    const money = await priceClosedMonth(t, {
      personId: owed.personId,
      legalEntityId,
      periodFrom: owed.periodFrom,
      payDate,
      wages: await unsealJson<MonthWages>(t, SEAL.overtimeWages, owed.wagesEnc),
    });
    if (money) out.push({ owed, money });
  }
  return out;
}

/** Whether a settlement has owed extra work in a closed month that would be paid something. */
export async function owedExtraPayable(t: ScopedSession, row: SettlementRow): Promise<boolean> {
  const rows = await priced(t, [row.personId], row.legalEntityId, row.lastWorkingDay);
  return rows.some(
    (r) => r.owed.settlementId === row.id && r.money.overtime + r.money.holiday > 0n,
  );
}

/** The payroll source and the lock hook that pay what is owed to people paid after exit. */
export function registerOvertimeOwedPayroll(): void {
  registerPayrollInputSource({
    key: OVERTIME_OWED_SOURCE,
    label: OVERTIME_OWED_SOURCE_LABEL,
    async load(s, { run, people }) {
      const out = new Map<string, PayrollInputItem[]>();
      if (run.kind === 'off_cycle') return out;
      const leavers = people.filter((p) => p.afterExit).map((p) => p.personId);
      const rows = await priced(trustedSession(s), leavers, run.legalEntityId, run.payDate);
      for (const personId of new Set(rows.map((r) => r.owed.personId))) {
        const mine = rows.filter((r) => r.owed.personId === personId);
        const total = (pick: (m: (typeof mine)[number]['money']) => bigint) =>
          mine.reduce((sum, r) => sum + pick(r.money), 0n);
        const { category } = mine[0]!.money;
        const items: PayrollInputItem[] = [];
        const add = (code: string, label: string, amount: bigint, kind: string) => {
          if (amount > 0n)
            items.push({ code, label, kind: 'earning', amount, category: kind, taxable: true });
        };
        add(
          'ot.overtime',
          'Overtime, owed on leaving',
          total((m) => m.overtime),
          category.overtime,
        );
        add(
          'ot.holiday_work',
          'Work on a holiday, owed on leaving',
          total((m) => m.holiday),
          category.holiday,
        );
        if (items.length > 0) out.set(personId, items);
      }
      return out;
    },
  });

  // Each owed month the run has no money for, so that one priced month never hides another.
  registerAfterExitWaiting(async (s, { legalEntityId, personIds, payDate }) => {
    const t = trustedSession(s);
    const waiting = new Set<string>();
    for (const { owed } of await payable(t, personIds, legalEntityId)) {
      const month = await closedPersonMonth(t, {
        personId: owed.personId,
        legalEntityId,
        periodFrom: owed.periodFrom,
      });
      if (month && !paysExtra(month)) continue;
      const money = month
        ? await priceClosedMonth(t, {
            personId: owed.personId,
            legalEntityId,
            periodFrom: owed.periodFrom,
            payDate,
            wages: await unsealJson<MonthWages>(t, SEAL.overtimeWages, owed.wagesEnc),
          })
        : null;
      if (!money || money.overtime + money.holiday === 0n) waiting.add(owed.personId);
    }
    return [...waiting];
  });

  // Low 4: an empty owed month goes only once a run has read its month, which can then no longer be
  // reopened: until then a request approved after a reopen still has its row.
  registerRunLockedHook(async (s, event) => {
    if (event.kind === 'off_cycle') return;
    await removeEmptyOwedReadBy(trustedSession(s), event.runId);
  });

  // Locked with the person paid after exit: the months the source gave are paid. A month that
  // closed since the run was computed makes the run stale, so it cannot be locked without them.
  registerRunLockedHook(async (s, event) => {
    if (event.kind === 'off_cycle') return;
    const t = trustedSession(s);
    const leavers = await t.tx
      .select({ personId: payrollRunPeople.personId })
      .from(payrollRunPeople)
      .where(
        and(
          eq(payrollRunPeople.orgId, t.actor.orgId),
          eq(payrollRunPeople.runId, event.runId),
          eq(payrollRunPeople.afterExit, true),
          // Held counts too: what is released later is this run's result, the owed money in it. A
          // release pays an earlier result, so it marks nothing.
          inArray(payrollRunPeople.state, ['included', 'held']),
          ne(payrollRunPeople.mode, 'release'),
        ),
      );
    // Only what the run paid money for: a month priced at nothing stays owed.
    const rows = (
      await priced(
        t,
        leavers.map((x) => x.personId),
        event.legalEntityId,
        event.payDate,
      )
    ).filter((r) => r.money.overtime + r.money.holiday > 0n);
    if (rows.length === 0) return;
    await t.tx
      .update(settlementOvertimeOwed)
      .set({ paidRunId: event.runId, paidAt: new Date(), updatedAt: new Date() })
      .where(
        inArray(
          settlementOvertimeOwed.id,
          rows.map((r) => r.owed.id),
        ),
      );
    for (const { owed } of rows)
      await t.audit({
        action: 'settlements.overtime_owed.paid',
        entityType: AUDIT.settlement,
        entityId: owed.settlementId,
        metadata: { personId: owed.personId, periodFrom: owed.periodFrom, runId: event.runId },
      });
  });
}
