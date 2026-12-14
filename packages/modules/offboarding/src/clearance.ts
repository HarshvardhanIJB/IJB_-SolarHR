import { z } from 'zod';
import { and, asc, eq, inArray } from '@solarhr/db/orm';
import { exitCases, exitClearanceItems, people, type ExitCaseRow } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  hasPermission,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { clearanceView, outstandingAssets } from '@solarhr/module-assets';
import { AUDIT } from './constants';
import { casesResource, can, delegated, requireUser, trustedSession } from './context';
import { caseRow, event, personUser, updateCase } from './load';
import { CLEARANCE_PERMISSIONS, offboardingPermissions as p } from './permissions';
import { clearanceState, type AssetsState, type ClearanceState } from './pure/clearance';

/*
 * The clearance checklist (OFF-03). Items come from the policy pack and are copied into the case
 * when it is approved; each is signed off, cleared or not cleared with a note, by a holder of the
 * item's permission in a scope covering the person, never by the person. The assets item is the
 * asset register's own exit clearance (WP-55), read live and linked to its screen: nothing of it is
 * copied here.
 */

export const signOffInput = z.object({
  itemId: z.uuid(),
  status: z.enum(['cleared', 'not_cleared']),
  note: z.string().trim().max(500).nullish(),
});

/** The asset side of a person's exit, read through the asset register's own services. */
export async function assetsStateOf(s: ScopedSession, personId: string): Promise<AssetsState> {
  const d = delegated(s, ['assets.recovery.read']);
  const [held, view] = [await outstandingAssets(d, { personId }), await clearanceView(d, personId)];
  return { outstanding: held.length, clearanceStatus: view.clearance?.status ?? null };
}

export async function clearanceOf(
  s: ScopedSession,
  row: Pick<ExitCaseRow, 'id' | 'personId'>,
): Promise<{
  items: (typeof exitClearanceItems.$inferSelect)[];
  assets: AssetsState;
  state: ClearanceState;
}> {
  const items = await trustedSession(s)
    .tx.select()
    .from(exitClearanceItems)
    .where(and(eq(exitClearanceItems.orgId, s.actor.orgId), eq(exitClearanceItems.caseId, row.id)))
    .orderBy(asc(exitClearanceItems.sortOrder), asc(exitClearanceItems.itemKey));
  const assets = await assetsStateOf(s, row.personId);
  return {
    items,
    assets,
    state: clearanceState(items as { status: 'pending' | 'cleared' | 'not_cleared' }[], assets),
  };
}

/** Whether the actor may sign off an item of this permission for this person. */
export async function maySignOff(
  s: ScopedSession,
  item: Pick<
    typeof exitClearanceItems.$inferSelect,
    'permission' | 'legalEntityId' | 'departmentId' | 'personId'
  >,
  personUserId: string | null,
): Promise<boolean> {
  if (!s.actor.userId || personUserId === s.actor.userId) return false;
  if (!(CLEARANCE_PERMISSIONS as readonly string[]).includes(item.permission)) return false;
  if (!hasPermission(s.actor, item.permission)) return false;
  return s.allows(casesResource, item.permission, {
    orgId: s.actor.orgId,
    legalEntityId: item.legalEntityId,
    departmentId: item.departmentId,
    personId: item.personId,
  });
}

export async function signOffItem(
  s: ScopedSession,
  raw: z.input<typeof signOffInput>,
): Promise<void> {
  const input = signOffInput.parse(raw);
  const userId = requireUser(s);
  if (!CLEARANCE_PERMISSIONS.some((x) => can(s, x))) throw new AccessDeniedError();
  const where = and(
    eq(exitClearanceItems.orgId, s.actor.orgId),
    eq(exitClearanceItems.id, input.itemId),
  );
  const [found] = await trustedSession(s)
    .tx.select({ caseId: exitClearanceItems.caseId })
    .from(exitClearanceItems)
    .where(where);
  if (!found) throw new NotFoundError();
  // Lock order (LOCK ORDER, settlements/src/gates.ts): the exit case, then its item.
  const row = await caseRow(s, found.caseId, { lock: true });
  const [item] = await trustedSession(s)
    .tx.select()
    .from(exitClearanceItems)
    .where(where)
    .for('update');
  if (!item) throw new NotFoundError();
  const subject = await personUser(s, item.personId);
  if (subject === userId) throw new ConflictError('errors.offboarding.ownClearance');
  if (!(await maySignOff(s, item, subject))) throw new NotFoundError();
  if (!['approved', 'left'].includes(row.stage))
    throw new ConflictError('errors.offboarding.notApproved');
  const note = input.note?.trim() || null;
  if (input.status === 'not_cleared' && (!note || note.length < 3))
    throw new ValidationError('errors.offboarding.noteRequired');
  // Who signed and when change only with the status; a new note alone is just the note.
  const changed = item.status !== input.status;
  if (!changed && item.note === note) return;
  await trustedSession(s)
    .tx.update(exitClearanceItems)
    .set(
      changed
        ? { status: input.status, note, decidedBy: userId, decidedAt: new Date() }
        : { note },
    )
    .where(where);
  await event(s, row, input.status === 'cleared' ? 'item_cleared' : 'item_not_cleared', {
    comment: `${item.department}${note ? `: ${note}` : ''}`,
  });
  await s.audit({
    action: `offboarding.clearance.${input.status}`,
    entityType: AUDIT.case,
    entityId: row.id,
    before: { status: item.status },
    after: { status: input.status },
    metadata: { item: item.itemKey },
  });
}

export interface QueueRow {
  itemId: string;
  caseId: string;
  personId: string;
  personName: string;
  department: string;
  label: string;
  lastDay: string | null;
  status: 'pending' | 'cleared' | 'not_cleared';
}

/** Items the actor may sign off, of exits approved or recently left: pending first. */
export async function clearanceQueue(s: ScopedSession): Promise<QueueRow[]> {
  requireUser(s);
  const mine = CLEARANCE_PERMISSIONS.filter((x) => hasPermission(s.actor, x));
  if (mine.length === 0) throw new AccessDeniedError();
  const rows = await trustedSession(s)
    .tx.select({
      item: exitClearanceItems,
      lastDay: exitCases.approvedLastDay,
      name: people.fullName,
      userId: people.userId,
    })
    .from(exitClearanceItems)
    .innerJoin(exitCases, eq(exitCases.id, exitClearanceItems.caseId))
    .innerJoin(people, eq(people.id, exitClearanceItems.personId))
    .where(
      and(
        eq(exitClearanceItems.orgId, s.actor.orgId),
        inArray(exitClearanceItems.permission, mine),
        inArray(exitCases.stage, ['approved', 'left']),
      ),
    )
    .orderBy(
      asc(exitCases.approvedLastDay),
      asc(people.fullName),
      asc(exitClearanceItems.sortOrder),
    );
  const out: QueueRow[] = [];
  for (const r of rows) {
    if (!(await maySignOff(s, r.item, r.userId))) continue;
    out.push({
      itemId: r.item.id,
      caseId: r.item.caseId,
      personId: r.item.personId,
      personName: r.name,
      department: r.item.department,
      label: r.item.label,
      lastDay: r.lastDay,
      status: r.item.status as QueueRow['status'],
    });
  }
  return out.sort((a, b) => Number(a.status !== 'pending') - Number(b.status !== 'pending'));
}

/** Lets the settlement go ahead before every item is cleared: a reason, audited, shown on the case. */
export async function overrideClearance(
  s: ScopedSession,
  input: { caseId: string; reason: string },
): Promise<void> {
  const userId = requireUser(s);
  if (!can(s, p['offboarding.clearance.override'])) throw new AccessDeniedError();
  const row = await caseRow(s, input.caseId, { lock: true });
  const ok = await s.allows(casesResource, p['offboarding.clearance.override'], {
    orgId: s.actor.orgId,
    legalEntityId: row.legalEntityId,
    departmentId: row.departmentId,
    personId: row.personId,
  });
  if (!ok) throw new NotFoundError();
  if ((await personUser(s, row.personId)) === userId)
    throw new ConflictError('errors.offboarding.ownClearance');
  if (!['approved', 'left'].includes(row.stage))
    throw new ConflictError('errors.offboarding.notApproved');
  if (row.clearanceOverrideAt) throw new ConflictError('errors.offboarding.alreadyOverridden');
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 300)
    throw new ValidationError('errors.offboarding.reasonRequired');
  await updateCase(s, row, {
    clearanceOverrideReason: reason,
    clearanceOverrideBy: userId,
    clearanceOverrideAt: new Date(),
  });
  await event(s, row, 'clearance_overridden', { comment: reason });
  await s.audit({
    action: 'offboarding.clearance.overridden',
    entityType: AUDIT.case,
    entityId: row.id,
    after: { overridden: true },
    metadata: { reason },
  });
}
