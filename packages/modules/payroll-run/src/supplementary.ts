import { and, asc, eq, inArray, ne } from '@solarhr/db/orm';
import {
  absencePayChoices,
  auditLog,
  payrollPayGroups,
  payrollRunPeople,
  payrollRuns,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { AUDIT } from './constants';
import { userNames } from './context';
import type { RunRow } from './gather';

/*
 * Who a supplementary run takes in: everyone not yet paid for the month, except the people a
 * decision keeps out. Someone who was simply not there when the month's run was made (a joiner
 * recorded late, a settlement approved since) is taken in; someone left out on purpose is listed as
 * left out, with why and who decided, until HR includes them.
 */

/**
 * The version of the rule above, kept in a supplementary run's fingerprint: a draft calculated
 * before a change of rule is out of date.
 */
export const SUPPLEMENTARY_RULE = 2;

/**
 * The pay group whose locked run has already paid each of these people the month in full, by person
 * (none for someone not yet paid). Another run than this one, of this legal entity.
 */
export async function monthPaidBy(
  s: ScopedSession,
  run: Pick<RunRow, 'id' | 'legalEntityId' | 'periodFrom'>,
  personIds: readonly string[],
): Promise<Map<string, string>> {
  if (personIds.length === 0) return new Map();
  const rows = await s.tx
    .select({ personId: payrollRunPeople.personId, payGroupId: payrollRuns.payGroupId })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        inArray(payrollRunPeople.personId, [...personIds]),
        ne(payrollRuns.id, run.id),
        eq(payrollRuns.legalEntityId, run.legalEntityId),
        eq(payrollRuns.periodFrom, run.periodFrom),
        inArray(payrollRuns.status, ['locked', 'paid']),
        eq(payrollRunPeople.mode, 'full'),
        ne(payrollRunPeople.state, 'excluded'),
      ),
    );
  return new Map(rows.map((r) => [r.personId, r.payGroupId]));
}

/**
 * Who of these people a decision keeps out of the month, with the words to show: the latest thing HR
 * did by hand with them, in any regular or supplementary run of the month (a cancelled one too), was
 * to leave them out; or their absence case has an approved choice to leave the month out.
 */
export async function leftOutOnPurpose(
  s: ScopedSession,
  run: Pick<RunRow, 'legalEntityId' | 'periodFrom'>,
  personIds: readonly string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (personIds.length === 0) return out;
  const choices = await s.tx
    .select()
    .from(absencePayChoices)
    .where(
      and(
        eq(absencePayChoices.orgId, s.actor.orgId),
        inArray(absencePayChoices.personId, [...personIds]),
        eq(absencePayChoices.month, run.periodFrom),
        eq(absencePayChoices.status, 'approved'),
        eq(absencePayChoices.choice, 'leave_out'),
      ),
    );
  const byHand = await lastByHand(s, run, personIds);
  const names = await userNames(s, [
    ...choices.map((c) => c.decidedBy),
    ...[...byHand.values()].map((d) => d.userId),
  ]);
  const by = (userId: string | null | undefined) => {
    const name = userId ? names.get(userId) : undefined;
    return name ? ` by ${name}` : '';
  };
  for (const c of choices)
    out.set(c.personId, `Left out for their absence, approved${by(c.decidedBy)}: ${c.reason}`);
  // HR's own leave-out says more than the choice it may have followed.
  for (const [personId, d] of byHand) {
    if (!d.leftOut) continue;
    const from = d.kind === 'regular' ? 'the regular run' : 'a supplementary run';
    out.set(personId, `Left out of ${from}${by(d.userId)}${d.reason ? `: ${d.reason}` : ''}`);
  }
  return out;
}

/**
 * The latest leave-out or include HR did by hand for each of these people in the month. Only a
 * person writes these on the audit trail: a row a run lists as left out by itself has none.
 */
async function lastByHand(
  s: ScopedSession,
  run: Pick<RunRow, 'legalEntityId' | 'periodFrom'>,
  personIds: readonly string[],
) {
  const rows = await s.tx
    .select({
      rowId: payrollRunPeople.id,
      personId: payrollRunPeople.personId,
      reason: payrollRunPeople.reason,
      kind: payrollRuns.kind,
    })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        inArray(payrollRunPeople.personId, [...personIds]),
        // A removal from a row that pays one-offs only says nothing about the month.
        eq(payrollRunPeople.mode, 'full'),
        inArray(payrollRuns.kind, ['regular', 'supplementary']),
        eq(payrollRuns.legalEntityId, run.legalEntityId),
        eq(payrollRuns.periodFrom, run.periodFrom),
      ),
    );
  const out = new Map<
    string,
    { leftOut: boolean; userId: string | null; reason: string | null; kind: string }
  >();
  if (rows.length === 0) return out;
  const byId = new Map(rows.map((r) => [r.rowId, r]));
  const events = await s.tx
    .select({ rowId: auditLog.entityId, action: auditLog.action, userId: auditLog.actorUserId })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, s.actor.orgId),
        eq(auditLog.entityType, AUDIT.person),
        inArray(auditLog.entityId, [...byId.keys()]),
        inArray(auditLog.action, ['payroll.run.person_excluded', 'payroll.run.person_included']),
      ),
    )
    .orderBy(asc(auditLog.seq));
  // In the order they happened, so the last one for a person stands.
  for (const e of events) {
    const row = byId.get(e.rowId)!;
    out.set(row.personId, {
      leftOut: e.action === 'payroll.run.person_excluded',
      userId: e.userId,
      reason: row.reason,
      kind: row.kind,
    });
  }
  return out;
}

/** "Paid by <group> for this month", for each of these pay groups. */
export async function paidByWords(
  s: ScopedSession,
  payGroupIds: readonly string[],
): Promise<Map<string, string>> {
  if (payGroupIds.length === 0) return new Map();
  const groups = await s.tx
    .select({ id: payrollPayGroups.id, name: payrollPayGroups.name })
    .from(payrollPayGroups)
    .where(
      and(
        eq(payrollPayGroups.orgId, s.actor.orgId),
        inArray(payrollPayGroups.id, [...new Set(payGroupIds)]),
      ),
    );
  return new Map(groups.map((g) => [g.id, `Paid by ${g.name} for this month`]));
}
