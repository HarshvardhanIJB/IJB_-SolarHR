import { and, eq, inArray, sql } from '@solarhr/db/orm';
import { settlements } from '@solarhr/db';
import { hasPermission, type ScopedSession } from '@solarhr/core';
import { lateAssetRecoveries } from './late';
import { settlementPermissions as p } from './permissions';
import { prepareQueue } from './pure';
import { settlementsResource } from './resources';
import { listSettlements } from './settlements';

export interface SettlementWorkItem {
  count: number;
  /** The nearest pay-by date among them. */
  earliestDue: string | null;
  /** Any of them is past its pay-by date. */
  overdue: boolean;
}

export interface SettlementWork {
  /** Drafts waiting for someone who prepares settlements (never their own). */
  prepare: SettlementWorkItem | null;
  /** Approved settlements waiting for the payroll run that pays them. */
  pay: SettlementWorkItem | null;
  /** Fixed figures an asset recovery approved since is not in (for who prepares). */
  late: SettlementWorkItem | null;
}

/**
 * What the home asks: settlements waiting at the preparer's desk and approved ones waiting to be
 * paid, under the person's own permissions and scope. Verification and approval arrive as approvals
 * in the inbox, so they are not counted here.
 */
export async function settlementWork(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<SettlementWork> {
  const out: SettlementWork = { prepare: null, pay: null, late: null };
  const prepare = hasPermission(s.actor, p['settlements.settlement.prepare']);
  const pay = hasPermission(s.actor, 'payroll.run.prepare');
  if (!hasPermission(s.actor, p['settlements.settlement.read']) || (!prepare && !pay)) return out;
  const { rows } = await listSettlements(s, { status: 'open' }, options);
  const item = (list: typeof rows): SettlementWorkItem | null =>
    list.length === 0
      ? null
      : {
          count: list.length,
          earliestDue:
            list
              .map((r) => r.dueOn)
              .filter((d): d is string => !!d)
              .sort()[0] ?? null,
          overdue: list.some((r) => r.deadline === 'overdue'),
        };
  // Never the reader's own settlement (rows carry `mine`: the leaver's login is the reader).
  if (prepare) out.prepare = item(prepareQueue(rows));
  if (pay) out.pay = item(rows.filter((r) => r.status === 'approved' && !r.onHold));
  if (prepare) {
    const count = await lateCount(s);
    out.late = count > 0 ? { count, earliestDue: null, overdue: false } : null;
  }
  return out;
}

/** Settlements, paid ones included, with a recovery approved after they were computed. */
async function lateCount(s: ScopedSession): Promise<number> {
  const candidates = await s.tx
    .select()
    .from(settlements)
    .where(
      and(
        eq(settlements.orgId, s.actor.orgId),
        inArray(settlements.status, ['verifying', 'verified', 'approved', 'paid']),
        sql`exists (select 1 from asset_clearances c
             where c.org_id = ${settlements.orgId} and c.person_id = ${settlements.personId}
               and c.status = 'approved' and c.decided_at > ${settlements.computedAt})`,
      ),
    );
  let count = 0;
  for (const row of candidates) {
    if (row.personUserId === s.actor.userId) continue;
    const allowed = await s.allows(settlementsResource, p['settlements.settlement.prepare'], {
      orgId: row.orgId,
      legalEntityId: row.legalEntityId,
      departmentId: row.departmentId,
      personId: row.personId,
    });
    if (allowed && (await lateAssetRecoveries(s, row)).some((l) => !l.recorded)) count += 1;
  }
  return count;
}
