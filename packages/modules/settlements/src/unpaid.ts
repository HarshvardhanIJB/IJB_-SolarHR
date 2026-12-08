import { and, eq, inArray } from '@solarhr/db/orm';
import { payrollRunPeople, payrollRuns, settlements, type bonusRuns } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { claimLive, holderOf, type BonusRow } from './claims';
import { trustedSession } from './context';
import { bonusPayer, unpaidAction, type UnpaidActionCode } from './pure';
import { payerSettlements } from './service';

/*
 * "Not yet paid" on an approved bonus run (review 3 of WP-37): each payable row still unpaid, with
 * who has claimed it, or, when nobody has, the one action that gets it paid. Reads only.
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
    };

/**
 * compute_settlement: the person's draft settlement takes it when computed again;
 * reopen_settlement: send the settlement back or reopen it, and compute again;
 * pay_month_run: the regular run of the pay month takes it when it computes the person;
 * supplementary_run: add the person to a supplementary run for one-off payments.
 */
export type UnpaidAction = UnpaidActionCode;

export interface BonusUnpaidRow {
  personId: string;
  name: string;
  claim: UnpaidClaim | null;
  action: UnpaidAction | null;
  /** The settlement the action is on, when it is a settlement's. */
  settlementId: string | null;
}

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
  const payers = await payerSettlements(
    t,
    open.map((r) => r.personId),
  );
  // People the regular run of the pay month has already locked in full: that run will not take it.
  const locked = await t.tx
    .select({ personId: payrollRunPeople.personId })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRuns.orgId, s.actor.orgId),
        eq(payrollRuns.legalEntityId, run.legalEntityId),
        eq(payrollRuns.kind, 'regular'),
        eq(payrollRuns.periodFrom, run.payMonth),
        inArray(payrollRuns.status, ['locked', 'paid']),
        inArray(
          payrollRunPeople.personId,
          open.map((r) => r.personId),
        ),
      ),
    );
  const pastPayMonth = new Set(locked.map((l) => l.personId));
  const out: BonusUnpaidRow[] = [];
  for (const row of open) {
    const base = { personId: row.personId, name: names.get(row.personId) ?? '' };
    const holder = holderOf(row);
    if (holder && (await claimLive(t, row))) {
      if (holder.kind === 'settlement') {
        const [st] = await t.tx
          .select({ status: settlements.status })
          .from(settlements)
          .where(eq(settlements.id, holder.settlementId));
        out.push({
          ...base,
          claim: { kind: 'settlement', settlementId: holder.settlementId, status: st!.status },
          action: null,
          settlementId: holder.settlementId,
        });
      } else {
        const [rp] = await t.tx
          .select({ person: payrollRunPeople, run: payrollRuns })
          .from(payrollRunPeople)
          .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
          .where(eq(payrollRunPeople.id, holder.runPersonId));
        out.push({
          ...base,
          claim: {
            kind: 'run',
            runId: rp!.run.id,
            runKind: rp!.run.kind,
            month: rp!.run.periodFrom,
            runStatus: rp!.run.status,
            held: rp!.person.state === 'held',
          },
          action: null,
          settlementId: null,
        });
      }
      continue;
    }
    const should = bonusPayer(row, payers.get(row.personId) ?? []);
    out.push({
      ...base,
      claim: null,
      action: unpaidAction({
        shouldSettlementStatus: should
          ? payers.get(row.personId)!.find((x) => x.id === should)!.status
          : null,
        pastPayMonth: pastPayMonth.has(row.personId),
      }),
      settlementId: should,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
