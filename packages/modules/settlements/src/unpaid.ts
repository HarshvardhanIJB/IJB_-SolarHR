import { and, eq, inArray, ne, sql } from '@solarhr/db/orm';
import { payrollRunPeople, payrollRuns, settlements, type bonusRuns } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { employmentFactsList } from '@solarhr/module-compensation';
import { payGroupsOfPeople, runsResource } from '@solarhr/module-payroll-run';
import type { SettlementResult } from '@solarhr/payroll';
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
  /**
   * settlement_blocked: what blocks its last compute, as codes (`problem.*` keys for gather
   * problems; `ENGINE:<code>` for a blocking issue of the engine's result). Empty otherwise.
   */
  blockedBy: string[];
}

/** The codes that block a draft settlement's last compute (problems, then engine issues). */
async function blockersOf(
  t: ScopedSession,
  st: typeof settlements.$inferSelect,
): Promise<string[]> {
  const problems = st.inputEnc
    ? (await unsealJson<StoredInput>(t, SEAL.input, st.inputEnc)).problems
    : [];
  const issues = st.resultEnc
    ? (await unsealJson<SettlementResult>(t, SEAL.result, st.resultEnc)).issues
        .filter((i) => i.severity === 'blocking')
        .map((i) => `ENGINE:${i.code}`)
    : [];
  const all = [...new Set([...problems, ...issues])];
  return all.length > 0 ? all : ['other'];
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
  // The pay groups whose runs of the pay month would include them (the run's own membership rule),
  // and each group's regular run of that month (not cancelled), with their state in it.
  const groupsOf = await payGroupsOfPeople(delegated(t, ['payroll.run.read']), {
    legalEntityId: run.legalEntityId,
    periodFrom: run.payMonth,
    periodTo: to,
    personIds: [...employed],
  });
  const groupIds = [...new Set([...groupsOf.values()].flat())];
  const regularRuns = groupIds.length
    ? await t.tx
        .select({
          id: payrollRuns.id,
          payGroupId: payrollRuns.payGroupId,
          status: payrollRuns.status,
        })
        .from(payrollRuns)
        .where(
          and(
            eq(payrollRuns.orgId, s.actor.orgId),
            eq(payrollRuns.kind, 'regular'),
            eq(payrollRuns.periodFrom, run.payMonth),
            inArray(payrollRuns.payGroupId, groupIds),
            ne(payrollRuns.status, 'cancelled'),
          ),
        )
    : [];
  const statesIn = regularRuns.length
    ? await t.tx
        .select({
          runId: payrollRunPeople.runId,
          personId: payrollRunPeople.personId,
          state: payrollRunPeople.state,
        })
        .from(payrollRunPeople)
        .where(
          and(
            inArray(
              payrollRunPeople.runId,
              regularRuns.map((r) => r.id),
            ),
            inArray(payrollRunPeople.personId, personIds),
          ),
        )
    : [];
  const payMonthRunOf = (personId: string): { status: string; personState: string } | null => {
    for (const groupId of groupsOf.get(personId) ?? []) {
      const r = regularRuns.find((x) => x.payGroupId === groupId);
      if (!r) continue;
      const mine = statesIn.find((x) => x.runId === r.id && x.personId === personId);
      return { status: r.status, personState: mine?.state ?? 'absent' };
    }
    return null;
  };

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
          blockedBy: [],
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
          blockedBy: [],
        });
      }
      continue;
    }
    const shouldId = bonusPayer(row, payers.get(row.personId) ?? []);
    let should: Parameters<typeof unpaidNext>[0]['should'] = null;
    let visible = true;
    let blockedBy: string[] = [];
    if (shouldId) {
      const [st] = await t.tx.select().from(settlements).where(eq(settlements.id, shouldId));
      visible = await mayReadSettlement(st!);
      // A draft whose last compute was not ok takes no claim: a gather problem, a failure or a
      // result the engine blocked (review 5). What blocks it is named, never an amount.
      const blocked = st!.status === 'draft' && st!.resultStatus !== 'ok';
      if (blocked) blockedBy = await blockersOf(t, st!);
      should = {
        status: st!.status,
        blocked,
        runLocked: st!.status === 'approved' && (await carriedByLockedRun(t, st!)),
      };
    }
    const next = unpaidNext({
      should,
      employedInPayMonth: employed.has(row.personId),
      inPayGroup: (groupsOf.get(row.personId) ?? []).length > 0,
      payMonthRun: payMonthRunOf(row.personId),
    });
    out.push({
      ...base,
      claim: null,
      ...(shouldId && !visible
        ? { action: null, cannot: 'settlement_elsewhere' as const }
        : { action: next.action, cannot: next.cannot }),
      settlementId: shouldId && visible ? shouldId : null,
      blockedBy: visible && next.cannot === 'settlement_blocked' ? blockedBy : [],
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
