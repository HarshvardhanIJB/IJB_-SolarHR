import { hasPermission, type ScopedSession } from '@solarhr/core';
import { settlementPermissions as p } from './permissions';
import { prepareQueue } from './pure';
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
  const out: SettlementWork = { prepare: null, pay: null };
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
  return out;
}
