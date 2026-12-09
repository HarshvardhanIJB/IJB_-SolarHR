import { and, eq, inArray, sql } from '@solarhr/db/orm';
import { payrollRunPeople, payrollRuns, settlements, type bonusRuns } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { employmentFactsList } from '@solarhr/module-compensation';
import { runsResource } from '@solarhr/module-payroll-run';
import { claimLive, holderOf, type BonusRow } from './claims';
import { can, delegated, trustedSession, unsealJson } from './context';
import { settlementPermissions as p } from './permissions';
import { SEAL } from './constants';
import { bonusPayer, unpaidNext, type UnpaidActionCode, type UnpaidCannotCode } from './pure';
import { settlementsResource } from './resources';
import { payerSettlements } from './service';
import { carriedByLockedRun, type StoredInput } from './settlements';

/*
 * "Not yet paid" on an approved bonus run (reviews 3 and 4 of WP-37): each payable row still unpaid,
 * with who has claimed it, or, when nobody has, the one action the code accepts for that person now,
 * or why nothing can (a blocked settlement, a locked run, a former employee). Claim details name a
 * settlement's stage or a payroll run: shown only to someone who may read that settlement or run,
 * otherwise "claimed elsewhere". Reads only.
 */

export type UnpaidClaim =
  | { kind: 'settlement'; settlementId: string; status: string }
  | {
      kind: 'run';
      runId: string;
      runKind: string;
      month: string;
      runStatus: string;
      /** The pay is held in that run: paid when the hold is released. */
      held: boolean;
    }
  /** Claimed by a settlement or run the viewer may not read. */
  | { kind: 'elsewhere' };

export type UnpaidAction = UnpaidActionCode;
/** settlement_elsewhere: a settlement the viewer may not read is to pay it. */
export type UnpaidCannot = UnpaidCannotCode | 'settlement_elsewhere';

export interface BonusUnpaidRow {
  personId: string;
  name: string;
  claim: UnpaidClaim | null;
  action: UnpaidAction | null;
  cannot: UnpaidCannot | null;
  /** The settlement concerned, only when the viewer may read it. */
  settlementId: string | null;
}

/** The last day of the month that starts on `month` (YYYY-MM-01). */
const monthEnd = (month: string): string => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month.slice(0, 8)}${String(last).padStart(2, '0')}`;
};

export async function bonusUnpaid(
  s: ScopedSession,
  run: Pick<typeof bonusRuns.$inferSelect, 'status' | 'legalEntityId' | 'payMonth'>,
  rows: readonly BonusRow[],
  names: ReadonlyMap<string, string>,
): Promise<BonusUnpaidRow[]> {
  if (run.status !== 'approved') return [];
  const t = trustedSession(s);
  const open = rows.filter(
    (r) => r.outcome !== 'excluded' && !r.settledElsewhere && r.paidRunId === null,
  );
  if (open.length === 0) return [];
  const personIds = open.map((r) => r.personId);
  const payers = await payerSettlements(t, personIds);

  // Who may see a settlement or a run (its stage, a hold) named on this page.
  const mayReadSettlement = async (row: typeof settlements.$inferSelect) =>
    can(s, p['settlements.settlement.read']) &&
    (await s.allows(settlementsResource, p['settlements.settlement.read'], row));
  const mayReadRun = async (row: typeof payrollRuns.$inferSelect) =>
    await s.allows(runsResource, 'payroll.run.read', row);

  // Employed in the run's legal entity during the pay month: the only people a payroll run of that
  // month (regular or supplementary) can include.
  const to = monthEnd(run.payMonth);
  const facts = await employmentFactsList(
    delegated(t, ['compensation.payroll_input.read']),
    to,
    'compensation.payroll_input.read',
    sql`e.person_id in (${sql.join(
      personIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`,
  );
  const employed = new Set(
    facts
      .filter(
        (f) =>
          f.legalEntityId === run.legalEntityId &&
          f.startDate <= to &&
          (f.endDate === null || f.endDate >= run.payMonth),
      )
      .map((f) => f.personId),
  );
  // Their rows in the pay month's regular run(s) of this legal entity.
  const regular = await t.tx
    .select({
      personId: payrollRunPeople.personId,
      state: payrollRunPeople.state,
      status: payrollRuns.status,
    })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRuns.orgId, s.actor.orgId),
        eq(payrollRuns.legalEntityId, run.legalEntityId),
        eq(payrollRuns.kind, 'regular'),
        eq(payrollRuns.periodFrom, run.payMonth),
        inArray(payrollRunPeople.personId, personIds),
      ),
    );
  const payMonthRun = new Map<string, { status: string; personState: string }>();
  for (const r of regular)
    if (r.status !== 'cancelled' || !payMonthRun.has(r.personId))
      payMonthRun.set(r.personId, { status: r.status, personState: r.state });

  const out: BonusUnpaidRow[] = [];
  for (const row of open) {
    const base = { personId: row.personId, name: names.get(row.personId) ?? '' };
    const holder = holderOf(row);
    if (holder && (await claimLive(t, row))) {
      if (holder.kind === 'settlement') {
        const [st] = await t.tx
          .select()
          .from(settlements)
          .where(eq(settlements.id, holder.settlementId));
        const visible = await mayReadSettlement(st!);
        out.push({
          ...base,
          claim: visible
            ? { kind: 'settlement', settlementId: st!.id, status: st!.status }
            : { kind: 'elsewhere' },
          action: null,
          cannot: null,
          settlementId: visible ? st!.id : null,
        });
      } else {
        const [rp] = await t.tx
          .select({ person: payrollRunPeople, run: payrollRuns })
          .from(payrollRunPeople)
          .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
          .where(eq(payrollRunPeople.id, holder.runPersonId));
        out.push({
          ...base,
          claim: (await mayReadRun(rp!.run))
            ? {
                kind: 'run',
                runId: rp!.run.id,
                runKind: rp!.run.kind,
                month: rp!.run.periodFrom,
                runStatus: rp!.run.status,
                held: rp!.person.state === 'held',
              }
            : { kind: 'elsewhere' },
          action: null,
          cannot: null,
          settlementId: null,
        });
      }
      continue;
    }
    const shouldId = bonusPayer(row, payers.get(row.personId) ?? []);
    let should: Parameters<typeof unpaidNext>[0]['should'] = null;
    let visible = true;
    if (shouldId) {
      const [st] = await t.tx.select().from(settlements).where(eq(settlements.id, shouldId));
      visible = await mayReadSettlement(st!);
      const problems = st!.inputEnc
        ? (await unsealJson<StoredInput>(t, SEAL.input, st!.inputEnc)).problems
        : [];
      should = {
        status: st!.status,
        blocked: problems.length > 0,
        runLocked: st!.status === 'approved' && (await carriedByLockedRun(t, st!)),
      };
    }
    const next = unpaidNext({
      should,
      employedInPayMonth: employed.has(row.personId),
      payMonthRun: payMonthRun.get(row.personId) ?? null,
    });
    out.push({
      ...base,
      claim: null,
      ...(shouldId && !visible
        ? { action: null, cannot: 'settlement_elsewhere' as const }
        : { action: next.action, cannot: next.cannot }),
      settlementId: shouldId && visible ? shouldId : null,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
