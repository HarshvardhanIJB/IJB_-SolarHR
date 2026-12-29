import { and, eq, inArray, isNull } from '@solarhr/db/orm';
import { payrollRunPeople, settlementOvertimeOwed, settlements } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import {
  priceClosedMonth,
  registerPayrollInputSource,
  registerRunLockedHook,
  type MonthWages,
  type PayrollInputItem,
} from '@solarhr/module-payroll-run';
import type { ExtraWorkMonth } from '@solarhr/module-period-close';
import { OVERTIME_OWED_SOURCE, OVERTIME_OWED_SOURCE_LABEL, SEAL } from './constants';
import { sealJson, trustedSession, unsealJson } from './context';
import type { SettlementRow } from './settlements';

/*
 * A leaver's extra work that their settlement went ahead without: recorded by attendance month as
 * owed, and paid after exit (WP-39) by a supplementary run once that month is closed. It stays on
 * record, and on every month's close checks, until a locked run has paid it. No amount is kept: the
 * money is the closed month's hours at the wages of the settlement.
 */

/** Replaces what a settlement records as owed with what it does not hold now; paid months stay. */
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
  const paid = new Set(
    (
      await t.tx
        .select({
          from: settlementOvertimeOwed.periodFrom,
          run: settlementOvertimeOwed.paidRunId,
        })
        .from(settlementOvertimeOwed)
        .where(own)
    )
      .filter((x) => x.run !== null)
      .map((x) => x.from),
  );
  await t.tx
    .delete(settlementOvertimeOwed)
    .where(and(own, isNull(settlementOvertimeOwed.paidRunId)));
  const owed = months.filter((m) => !paid.has(m.from));
  if (owed.length === 0) return;
  // A result that is ok was worked from wages: without them the money could never be worked out.
  if (!wages) throw new Error('No wages to record the overtime owed with.');
  const wagesEnc = await sealJson(t, SEAL.overtimeWages, wages);
  await t.tx.insert(settlementOvertimeOwed).values(
    owed.map((m) => ({
      orgId: t.actor.orgId,
      settlementId: row.id,
      personId: row.personId,
      legalEntityId: row.legalEntityId,
      periodFrom: m.from,
      periodTo: m.to,
      minutes: m.minutes,
      days: m.days,
      wagesEnc,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })),
  );
}

/** Unpaid owed months of settlements approved or paid: a draft may still take them in itself. */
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
        isNull(settlementOvertimeOwed.paidRunId),
        inArray(settlements.status, ['approved', 'paid']),
      ),
    )
    .orderBy(settlementOvertimeOwed.periodFrom);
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
          eq(payrollRunPeople.state, 'included'),
        ),
      );
    const rows = await priced(
      t,
      leavers.map((x) => x.personId),
      event.legalEntityId,
      event.payDate,
    );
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
  });
}
