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
 * Who of these people a decision keeps out of the month, with the words to show: HR left them out of
 * the month's regular run by hand (nothing else leaves anyone out of a regular run), or their
 * absence case has an approved choice to leave the month out.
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
  const byHand = await s.tx
    .select({
      rowId: payrollRunPeople.id,
      personId: payrollRunPeople.personId,
      reason: payrollRunPeople.reason,
    })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        inArray(payrollRunPeople.personId, [...personIds]),
        eq(payrollRuns.kind, 'regular'),
        eq(payrollRuns.legalEntityId, run.legalEntityId),
        eq(payrollRuns.periodFrom, run.periodFrom),
        ne(payrollRuns.status, 'cancelled'),
        eq(payrollRunPeople.state, 'excluded'),
      ),
    );
  // Who left each row out is on the audit trail; the latest, where it was done more than once.
  const events = byHand.length
    ? await s.tx
        .select({ rowId: auditLog.entityId, userId: auditLog.actorUserId })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.orgId, s.actor.orgId),
            eq(auditLog.entityType, AUDIT.person),
            inArray(
              auditLog.entityId,
              byHand.map((r) => r.rowId),
            ),
            eq(auditLog.action, 'payroll.run.person_excluded'),
          ),
        )
        .orderBy(asc(auditLog.seq))
    : [];
  const actor = new Map(events.map((e) => [e.rowId, e.userId]));
  const names = await userNames(s, [...choices.map((c) => c.decidedBy), ...actor.values()]);
  const by = (userId: string | null | undefined) => {
    const name = userId ? names.get(userId) : undefined;
    return name ? ` by ${name}` : '';
  };
  for (const c of choices)
    out.set(c.personId, `Left out for their absence, approved${by(c.decidedBy)}: ${c.reason}`);
  // HR's own leave-out says more than the choice it may have followed.
  for (const r of byHand)
    out.set(r.personId, `Left out of the regular run${by(actor.get(r.rowId))}: ${r.reason}`);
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
