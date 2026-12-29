import { and, asc, eq, inArray, ne } from '@solarhr/db/orm';
import {
  absencePayChoices,
  auditLog,
  payrollPayGroups,
  payrollRunPeople,
  payrollRuns,
} from '@solarhr/db';
import { defineResource, type ScopedSession } from '@solarhr/core';
import { AUDIT } from './constants';
import { can, userNames } from './context';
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

/** How a row left out for an approved absence choice reads, before who decided. */
export const ABSENCE_WORDS = 'Left out by an absence case';

/** Offboarding's permission to read an absence case; payroll does not depend on that module. */
const ABSENCE_READ = 'offboarding.absence.read';

/** A pay choice, for who may read the words written with it (the scope of its case). */
const absenceChoiceWords = defineResource({
  type: 'offboarding.absence',
  table: absencePayChoices,
  permissions: {
    read: ABSENCE_READ,
    create: ABSENCE_READ,
    update: ABSENCE_READ,
    delete: ABSENCE_READ,
  },
  scope: {
    entity: absencePayChoices.legalEntityId,
    department: absencePayChoices.departmentId,
    subject: absencePayChoices.personId,
  },
});

/**
 * The same words, with what HR wrote on the absence choice added for those the viewer may read the
 * case of. A payroll reader is told that a case left the person out and who decided, no more.
 */
export async function withAbsenceReasons(
  s: ScopedSession,
  periodFrom: string,
  words: ReadonlyMap<string, string>,
): Promise<Map<string, string>> {
  const out = new Map(words);
  const absent = [...words].filter(([, w]) => w.startsWith(ABSENCE_WORDS)).map(([id]) => id);
  if (absent.length === 0 || !can(s, ABSENCE_READ)) return out;
  const choices = await leaveOutChoices(s, periodFrom, absent);
  for (const c of choices)
    if (await s.allows(absenceChoiceWords, ABSENCE_READ, c))
      out.set(c.personId, `${out.get(c.personId)}: ${c.reason}`);
  return out;
}

/** The approved absence choices that leave these people out of a month. */
export function leaveOutChoices(
  s: ScopedSession,
  periodFrom: string,
  personIds: readonly string[],
) {
  return s.tx
    .select()
    .from(absencePayChoices)
    .where(
      and(
        eq(absencePayChoices.orgId, s.actor.orgId),
        inArray(absencePayChoices.personId, [...personIds]),
        eq(absencePayChoices.month, periodFrom),
        eq(absencePayChoices.status, 'approved'),
        eq(absencePayChoices.choice, 'leave_out'),
      ),
    );
}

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
  const choices = await leaveOutChoices(s, run.periodFrom, personIds);
  const byHand = await lastByHand(s, run, personIds);
  const names = await userNames(s, [
    ...choices.map((c) => c.decidedBy),
    ...[...byHand.values()].map((d) => d.userId),
  ]);
  const by = (userId: string | null | undefined) => {
    const name = userId ? names.get(userId) : undefined;
    return name ? ` by ${name}` : '';
  };
  for (const c of choices) out.set(c.personId, `${ABSENCE_WORDS}, approved${by(c.decidedBy)}`);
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
 * person writes these on the audit trail: a row a run lists as left out by itself has none. A
 * leave-out stands even where its run was cancelled; an include made in a cancelled run paid nobody
 * and decides nothing.
 */
export async function lastByHand(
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
      status: payrollRuns.status,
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
    const leftOut = e.action === 'payroll.run.person_excluded';
    if (!leftOut && row.status === 'cancelled') continue;
    out.set(row.personId, {
      leftOut,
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
