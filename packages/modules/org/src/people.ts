import { and, eq, gt, ne } from '@solarhr/db/orm';
import { employments, people, positions } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { orgPermissions as p } from './permissions';
import { positionsResource } from './resources';
import { loadNodes } from './structure';
import { assertDate, holdsOrgWide, orgToday } from './util';

/*
 * People and employment. A person is an individual, an employment puts one person in one seat for
 * a date range: neither is a column of the position. Phone numbers are personal data: masked for
 * viewers without `org.person.contact.read` and never written to the audit log.
 */

const PERSONAL = ['phone', 'workEmail', 'fullName'];

/** `+91 98765 43210` → `+91 ••••• ••210`; anything else keeps only its last three digits. */
export function maskPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '••••';
  const last = digits.slice(-3);
  return digits.length > 10
    ? `+${digits.slice(0, digits.length - 10)} ••••• ••${last}`
    : `••••• ••${last}`;
}

/** Normalises an Indian mobile number to `+91XXXXXXXXXX`; null when it is not a valid one. */
export function normalizeIndianMobile(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : null;
}

export interface NewPerson {
  fullName: string;
  workEmail?: string | null;
  phone?: string | null;
  importRef?: string | null;
}

/** Creates a person. Organisation-wide work: needs `org.position.manage` at "all" scope. */
export async function createPerson(s: ScopedSession, input: NewPerson) {
  if (!holdsOrgWide(s, p['org.position.manage'])) throw new AccessDeniedError();
  const fullName = input.fullName.trim();
  if (!fullName || fullName.length > 200) throw new ValidationError('errors.org.badName');
  const phone = input.phone ? normalizeIndianMobile(input.phone) : null;
  if (input.phone && !phone) throw new ValidationError('errors.org.badPhone');
  const [row] = await s.tx
    .insert(people)
    .values({
      orgId: s.actor.orgId,
      fullName,
      workEmail: input.workEmail?.trim().toLowerCase() || null,
      phone,
      importRef: input.importRef ?? null,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'create',
    entityType: 'org.person',
    entityId: row!.id,
    after: row as Record<string, unknown>,
    sensitiveKeys: PERSONAL,
  });
  return row!;
}

/** Puts a person in a seat from `startDate`. The seat is held by one person at a time. */
export async function startEmployment(
  s: ScopedSession,
  input: { personId: string; positionId: string; startDate: string; source?: string },
) {
  assertDate(input.startDate);
  const asOf = await orgToday(s.tx, s.actor.orgId);
  const scope = await s.where(positionsResource, p['org.position.manage']);
  const [node] = await loadNodes(
    s.tx,
    s.actor.orgId,
    input.startDate > asOf ? input.startDate : asOf,
    and(scope, eq(positions.id, input.positionId)),
  );
  if (!node) throw new NotFoundError();
  if (node.status === 'closed') throw new ValidationError('errors.org.positionClosed');
  const [person] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, input.personId)));
  if (!person) throw new NotFoundError();
  // Serialise changes to one seat so two holders can never overlap.
  await s.tx
    .select({ id: positions.id })
    .from(positions)
    .where(eq(positions.id, input.positionId))
    .for('update');
  try {
    const [row] = await s.tx
      .insert(employments)
      .values({
        orgId: s.actor.orgId,
        personId: input.personId,
        positionId: input.positionId,
        startDate: input.startDate,
        source: input.source ?? 'manual',
        createdBy: s.actor.userId,
        updatedBy: s.actor.userId,
      })
      .returning();
    await s.audit({
      action: 'org.employment.start',
      entityType: 'org.employment',
      entityId: row!.id,
      after: { positionId: input.positionId, personId: input.personId, startDate: input.startDate },
    });
    return row!;
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === '23P01' || String(cause?.message).includes('already has a holder')) {
      throw new ConflictError('errors.org.seatHeld');
    }
    throw error;
  }
}

/**
 * Takes back an end recorded on an employment when the step that recorded it is cancelled (WP-37:
 * a final settlement opened in error). Only the exact end given is taken back, never an end someone
 * changed since, and never when the seat has a later holder. Audited.
 */
export async function reopenEmployment(
  s: ScopedSession,
  employmentId: string,
  input: { endDate: string; endReason: string | null },
) {
  const [row] = await s.tx
    .select()
    .from(employments)
    .where(and(eq(employments.orgId, s.actor.orgId), eq(employments.id, employmentId)))
    .for('update');
  if (!row) throw new NotFoundError();
  const scope = await s.where(positionsResource, p['org.position.manage']);
  const nodes = await loadNodes(
    s.tx,
    s.actor.orgId,
    row.startDate,
    and(scope, eq(positions.id, row.positionId)),
  );
  if (nodes.length === 0) throw new NotFoundError();
  // As when starting an employment: nobody returns to a position that is closed now.
  const asOf = await orgToday(s.tx, s.actor.orgId);
  const [current] = await loadNodes(
    s.tx,
    s.actor.orgId,
    input.endDate > asOf ? input.endDate : asOf,
    eq(positions.id, row.positionId),
  );
  if (!current || current.status === 'closed')
    throw new ValidationError('errors.org.positionClosed');
  if (row.endDate !== input.endDate || (row.endReason ?? null) !== input.endReason)
    throw new ConflictError('errors.org.endChanged');
  const later = await s.tx
    .select({ id: employments.id })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        eq(employments.positionId, row.positionId),
        ne(employments.id, row.id),
        gt(employments.startDate, input.endDate),
      ),
    );
  if (later.length > 0) throw new ConflictError('errors.org.seatTaken');
  const [updated] = await s.tx
    .update(employments)
    .set({ endDate: null, endReason: null, updatedBy: s.actor.userId })
    .where(eq(employments.id, employmentId))
    .returning();
  await s.audit({
    action: 'org.employment.reopen',
    entityType: 'org.employment',
    entityId: employmentId,
    before: { endDate: row.endDate },
    after: { endDate: null },
  });
  return updated!;
}

/** Ends an employment on `endDate` (the last day in the seat). */
export async function endEmployment(
  s: ScopedSession,
  employmentId: string,
  input: { endDate: string; reason?: string },
) {
  assertDate(input.endDate);
  const [row] = await s.tx
    .select()
    .from(employments)
    .where(and(eq(employments.orgId, s.actor.orgId), eq(employments.id, employmentId)))
    .for('update');
  if (!row) throw new NotFoundError();
  const scope = await s.where(positionsResource, p['org.position.manage']);
  const nodes = await loadNodes(
    s.tx,
    s.actor.orgId,
    input.endDate > row.startDate ? input.endDate : row.startDate,
    and(scope, eq(positions.id, row.positionId)),
  );
  if (nodes.length === 0) throw new NotFoundError();
  if (row.endDate && row.endDate < input.endDate)
    throw new ValidationError('errors.org.alreadyEnded');
  if (input.endDate < row.startDate) throw new ValidationError('errors.org.badDate');
  const [updated] = await s.tx
    .update(employments)
    .set({
      endDate: input.endDate,
      endReason: input.reason?.slice(0, 200) ?? null,
      updatedBy: s.actor.userId,
    })
    .where(eq(employments.id, employmentId))
    .returning();
  await s.audit({
    action: 'org.employment.end',
    entityType: 'org.employment',
    entityId: employmentId,
    before: { endDate: row.endDate },
    after: { endDate: input.endDate },
  });
  return updated!;
}
