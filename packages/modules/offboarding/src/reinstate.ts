import { and, desc, eq } from '@solarhr/db/orm';
import { auditLog, type ExitCaseRow } from '@solarhr/db';
import {
  ConflictError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { writeTypedExit } from './apply';
import { requireInScope } from './cases';
import { restoreAccess } from './changes';
import { AUDIT } from './constants';
import { orgToday, requireUser, trustedSession } from './context';
import { caseRow, employmentRow, event, liveCaseOf, personUser, updateCase } from './load';
import { offboardingPermissions as p } from './permissions';
import { employmentReopened } from './pure/stages';

/*
 * Reinstatement after an approved exit (WP-54): the employment the case ended is open again (the
 * settlement was cancelled with the end put back, or HR reopened it in the organisation screens).
 * The case notices it from the employment itself, says so, and moves to `reinstated`, so it no longer
 * counts as an exit. Access is never given back by itself: who gets which roles back is a decision,
 * taken with one audited action by someone who manages exits and is not the person.
 */

export interface Reopened {
  reopened: boolean;
  /** The organisation's date the end was taken back, when the organisation module recorded it. */
  reopenedOn: string | null;
}

export async function reopenedState(s: ScopedSession, row: ExitCaseRow): Promise<Reopened> {
  const job = await employmentRow(s, row.employmentId);
  const reopened = employmentReopened({
    stage: row.stage,
    lastDay: row.approvedLastDay,
    endDate: job.endDate,
  });
  if (!reopened) return { reopened: false, reopenedOn: null };
  // A later case on this employment means the person is leaving again: the old one restores nothing.
  const current = await liveCaseOf(s, row.employmentId);
  if (current && current.id !== row.id) return { reopened: false, reopenedOn: null };
  const [audit] = await trustedSession(s)
    .tx.select({ at: auditLog.occurredAt })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, s.actor.orgId),
        eq(auditLog.entityId, row.employmentId),
        eq(auditLog.action, 'org.employment.reopen'),
      ),
    )
    .orderBy(desc(auditLog.occurredAt))
    .limit(1);
  return {
    reopened: true,
    reopenedOn: audit ? await orgToday(s.tx, s.actor.orgId, audit.at) : null,
  };
}

/** Moves a case whose employment is open again to `reinstated` (idempotent). */
export async function markReinstated(s: ScopedSession, row: ExitCaseRow): Promise<ExitCaseRow> {
  if (row.stage === 'reinstated') return row;
  // Nothing is left to try on a login the exit never changed.
  const updated = await updateCase(s, row, {
    stage: 'reinstated',
    accessProblem: row.accessState === 'staff' ? null : row.accessProblem,
  });
  // The exit no longer counts, so neither does the date it wrote on the job facts.
  await writeTypedExit(s, row.employmentId, null);
  await event(s, row, 'reinstated');
  await s.audit({
    action: 'offboarding.exit.reinstated',
    entityType: AUDIT.case,
    entityId: row.id,
    before: { stage: row.stage },
    after: { stage: 'reinstated' },
  });
  return updated;
}

/**
 * Gives a reinstated person their staff access back through core's one account function. Needs
 * `offboarding.case.raise` in scope; never the person themself; only while the employment is open
 * again. A second press changes nothing (`restored: false`).
 */
export async function restoreAccessAfterReinstatement(
  s: ScopedSession,
  input: { caseId: string; reason: string },
): Promise<{ restored: boolean }> {
  const userId = requireUser(s);
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 300)
    throw new ValidationError('errors.offboarding.reasonRequired');
  let row = await caseRow(s, input.caseId, { lock: true });
  await requireInScope(s, row, p['offboarding.case.raise']);
  const subject = await personUser(s, row.personId);
  if (subject === userId) throw new ConflictError('errors.offboarding.ownExit');
  if (!(await reopenedState(s, row)).reopened)
    throw new ConflictError('errors.offboarding.notReopened');
  row = await markReinstated(s, row);
  if (row.accessState === 'staff') return { restored: false };
  await restoreAccess(s, row);
  await event(s, row, 'access_restored', { comment: reason });
  await s.audit({
    action: 'offboarding.exit.access_restored',
    entityType: AUDIT.case,
    entityId: row.id,
    before: { accessState: row.accessState },
    after: { accessState: 'staff' },
    metadata: { reason },
  });
  return { restored: true };
}
