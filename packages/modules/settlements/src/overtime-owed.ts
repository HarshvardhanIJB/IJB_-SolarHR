import { and, eq, gt, inArray, isNull, ne, notExists } from '@solarhr/db/orm';
import { employments, payrollRunPeople, settlementOvertimeOwed, settlements } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import {
  priceClosedMonth,
  registerPayrollInputSource,
  registerRunLockedHook,
  type MonthWages,
  type PayrollInputItem,
} from '@solarhr/module-payroll-run';
import type { ExtraWorkMonth } from '@solarhr/module-period-close';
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

/**
 * A settlement's open owed months, where the person has since been taken on again: no payment after
 * exit will pay them, so HR settles each by an adjustment and closes it.
 */
export async function rehiredOwed(
  s: ScopedSession,
  row: SettlementRow,
): Promise<{ id: string; periodFrom: string; periodTo: string }[]> {
  const t = trustedSession(s);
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
  if (!again || (row.status !== 'approved' && row.status !== 'paid')) return [];
  return t.tx
    .select({
      id: settlementOvertimeOwed.id,
      periodFrom: settlementOvertimeOwed.periodFrom,
      periodTo: settlementOvertimeOwed.periodTo,
    })
    .from(settlementOvertimeOwed)
    .where(
      and(
        eq(settlementOvertimeOwed.orgId, t.actor.orgId),
        eq(settlementOvertimeOwed.settlementId, row.id),
        isNull(settlementOvertimeOwed.paidAt),
      ),
    )
    .orderBy(settlementOvertimeOwed.periodFrom);
}

/** Marks an owed month as no longer owed, with no run: HR settled it by an adjustment. */
export async function closeOwedByHand(s: ScopedSession, owedId: string, at: Date): Promise<void> {
  await trustedSession(s)
    .tx.update(settlementOvertimeOwed)
    .set({ paidAt: at, updatedAt: at, updatedBy: s.actor.userId })
    .where(eq(settlementOvertimeOwed.id, owedId));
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
