import { and, desc, eq, inArray, lte, lt, ne } from '@solarhr/db/orm';
import {
  employmentDetails,
  employments,
  people,
  personOvertimeClasses,
  type Executor,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  defineApprovalEntity,
  NotFoundError,
  overtimeDefaults,
  submitForApproval,
  ValidationError,
  type ApprovalOutcomeContext,
  type OvertimeClass,
  type ScopedSession,
} from '@solarhr/core';
import { z } from 'zod';
import { peoplePermissions as p } from './permissions';
import { personCondition, today } from './scope';

/*
 * A person's overtime class: `eligible` for statutory overtime, or `exempt` (comp off only, never
 * money). Decided person by person on the role's actual duties and wages, proposed with a reason by
 * one user and approved by another, from the start of an attendance period. A joiner with no record
 * takes the company's default in force on their joining day; with neither, the person is unclassed and
 * attendance and pay treat them as they did before classes.
 */

export const OVERTIME_CLASS_ENTITY = 'people.overtime_class';

/** The dates a person's class may change from (first days of attendance periods). */
export type ClassStarts = (
  s: ScopedSession,
  personId: string,
) => Promise<{ options: string[]; next: string | null }>;

let classStarts: ClassStarts | null = null;

/** Registered by the module that keeps the attendance periods, at import. */
export function registerClassStarts(starts: ClassStarts): void {
  classStarts = starts;
}

async function startsFor(s: ScopedSession, personId: string) {
  if (!classStarts) throw new ConflictError('errors.people.classNoPeriods');
  return classStarts(s, personId);
}

export interface ClassOn {
  overtimeClass: OvertimeClass;
  /** `record`: decided for this person; `default`: the company's default for new joiners. */
  source: 'record' | 'default';
}

/**
 * The class of people on a date: their approved record in force then, or else the company's default on
 * the day they joined. Someone with neither is absent from the map. For an attendance period give its
 * first day and `periodTo`: a person who joins inside it is classed as of their joining day, so the
 * period's overtime, its close and each day's holiday work all see the same class.
 */
export async function overtimeClassesOn(
  ex: Executor,
  orgId: string,
  personIds: readonly string[],
  date: string,
  options: {
    periodTo?: string;
    /** Leave out one record, and whatever was decided after it: the class there was before it. */
    before?: { id: string; decidedAt: Date | null };
  } = {},
): Promise<Map<string, ClassOn>> {
  const out = new Map<string, ClassOn>();
  if (personIds.length === 0) return out;
  const last = options.periodTo ?? date;
  const rows = await ex
    .select({
      personId: personOvertimeClasses.personId,
      overtimeClass: personOvertimeClasses.overtimeClass,
      effectiveFrom: personOvertimeClasses.effectiveFrom,
    })
    .from(personOvertimeClasses)
    .where(
      and(
        eq(personOvertimeClasses.orgId, orgId),
        inArray(personOvertimeClasses.personId, [...personIds]),
        eq(personOvertimeClasses.status, 'approved'),
        lte(personOvertimeClasses.effectiveFrom, last),
        options.before ? ne(personOvertimeClasses.id, options.before.id) : undefined,
        options.before?.decidedAt
          ? lt(personOvertimeClasses.decidedAt, options.before.decidedAt)
          : undefined,
      ),
    )
    .orderBy(desc(personOvertimeClasses.decidedAt), desc(personOvertimeClasses.id));
  // While the company has chosen no default, nobody's joining date matters for one.
  const defaultOn = await overtimeDefaults(ex, orgId);
  if (rows.length === 0 && !defaultOn) return out;
  const jobs = await ex
    .select({
      personId: employments.personId,
      joined: employmentDetails.dateOfJoining,
      started: employments.startDate,
    })
    .from(employments)
    .leftJoin(employmentDetails, eq(employmentDetails.employmentId, employments.id))
    .where(and(eq(employments.orgId, orgId), inArray(employments.personId, [...personIds])));
  // The first day they joined: a later seat move does not make them a new joiner.
  const joinedOn = new Map<string, string>();
  for (const job of jobs) {
    const day = job.joined ?? job.started;
    const known = joinedOn.get(job.personId);
    if (!known || day < known) joinedOn.set(job.personId, day);
  }
  const asOf = (personId: string) => {
    const joined = joinedOn.get(personId);
    return joined && joined > date && joined <= last ? joined : date;
  };
  for (const row of rows)
    if (!out.has(row.personId) && row.effectiveFrom <= asOf(row.personId))
      out.set(row.personId, {
        overtimeClass: row.overtimeClass as OvertimeClass,
        source: 'record',
      });
  if (!defaultOn) return out;
  for (const [personId, day] of joinedOn) {
    if (out.has(personId) || day > asOf(personId)) continue;
    const value = defaultOn(day);
    if (value) out.set(personId, { overtimeClass: value, source: 'default' });
  }
  return out;
}

/** The person, when the caller's grant of a permission covers them; NotFound otherwise. */
async function personFor(s: ScopedSession, personId: string, permission: string) {
  const [person] = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(and(eq(people.id, personId), await personCondition(s, permission)));
  if (!person) throw new NotFoundError();
  return person;
}

export interface OvertimeClassView {
  current: ClassOn | null;
  /** Whether the reader may propose a change for this person. */
  canPropose: boolean;
  /** The dates a change may start from and the one offered first; empty for those who only read. */
  starts: string[];
  next: string | null;
  history: {
    id: string;
    overtimeClass: OvertimeClass;
    effectiveFrom: string;
    reason: string;
    status: string;
  }[];
}

export async function getOvertimeClass(
  s: ScopedSession,
  personId: string,
): Promise<OvertimeClassView> {
  await personFor(s, personId, p['people.profile.read']);
  const orgId = s.actor.orgId;
  const current =
    (await overtimeClassesOn(s.tx, orgId, [personId], await today(s.tx, orgId))).get(personId) ??
    null;
  const rows = await s.tx
    .select()
    .from(personOvertimeClasses)
    .where(
      and(eq(personOvertimeClasses.orgId, orgId), eq(personOvertimeClasses.personId, personId)),
    )
    .orderBy(desc(personOvertimeClasses.createdAt));
  // No grant that manages employment, or none covering this person: read, not proposed for.
  const mayPropose = await personFor(s, personId, p['people.employment.manage']).then(
    () => true,
    (error: unknown) => {
      if (error instanceof NotFoundError || error instanceof AccessDeniedError) return false;
      throw error;
    },
  );
  const { options, next } = mayPropose ? await startsFor(s, personId) : { options: [], next: null };
  return {
    current,
    canPropose: mayPropose,
    starts: options,
    next,
    history: rows.map((r) => ({
      id: r.id,
      overtimeClass: r.overtimeClass as OvertimeClass,
      effectiveFrom: r.effectiveFrom,
      reason: r.reason,
      status: r.status,
    })),
  };
}

export const overtimeClassSchema = z.object({
  personId: z.uuid(),
  overtimeClass: z.enum(['eligible', 'exempt']),
  from: z.iso.date().optional(),
  reason: z.string().trim().min(3).max(1000),
});
export type OvertimeClassProposal = z.input<typeof overtimeClassSchema>;

/** Proposes a person's class from the start of a period; a second user approves it. */
export async function proposeOvertimeClass(s: ScopedSession, raw: OvertimeClassProposal) {
  const parsed = overtimeClassSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.people.classInvalid');
  const input = parsed.data;
  const person = await personFor(s, input.personId, p['people.employment.manage']);
  const { options, next } = await startsFor(s, person.id);
  const from = input.from ?? next;
  if (!from || !options.includes(from)) throw new ConflictError('errors.people.classStart');
  const orgId = s.actor.orgId;
  const before = (await overtimeClassesOn(s.tx, orgId, [person.id], from)).get(person.id);
  if (before?.source === 'record' && before.overtimeClass === input.overtimeClass)
    throw new ValidationError('errors.people.classUnchanged');
  const [open] = await s.tx
    .select({ id: personOvertimeClasses.id })
    .from(personOvertimeClasses)
    .where(
      and(
        eq(personOvertimeClasses.orgId, orgId),
        eq(personOvertimeClasses.personId, person.id),
        eq(personOvertimeClasses.status, 'pending'),
      ),
    );
  if (open) throw new ConflictError('errors.people.changePending');
  const [row] = await s.tx
    .insert(personOvertimeClasses)
    .values({
      orgId,
      personId: person.id,
      overtimeClass: input.overtimeClass,
      effectiveFrom: from,
      reason: input.reason,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'people.overtime_class.propose',
    entityType: OVERTIME_CLASS_ENTITY,
    entityId: row!.id,
    after: { personId: person.id, overtimeClass: input.overtimeClass, from },
  });
  const request = await submitForApproval(s, {
    entityType: OVERTIME_CLASS_ENTITY,
    entityId: row!.id,
    makerId: s.actor.userId!,
    title: `Overtime class of ${person.name}: ${input.overtimeClass}`,
    facts: { subjectId: person.id },
  });
  return { id: row!.id, approvalRequestId: request.id };
}

async function settle(
  c: ApprovalOutcomeContext,
  status: 'approved' | 'rejected' | 'withdrawn',
): Promise<void> {
  const [row] = await c.trusted.tx
    .select()
    .from(personOvertimeClasses)
    .where(
      and(
        eq(personOvertimeClasses.orgId, c.session.actor.orgId),
        eq(personOvertimeClasses.id, c.request.entityId),
      ),
    )
    .for('update');
  if (!row || row.status !== 'pending') throw new ConflictError('errors.people.notPending');
  // The period may have closed, or had a day worked, while the change waited.
  if (status === 'approved') {
    const { options } = await startsFor(c.trusted, row.personId);
    if (!options.includes(row.effectiveFrom)) throw new ConflictError('errors.people.classStart');
  }
  await c.trusted.tx
    .update(personOvertimeClasses)
    .set({
      status,
      decidedAt: new Date(),
      decidedBy: c.session.actor.userId,
      updatedBy: c.session.actor.userId,
    })
    .where(eq(personOvertimeClasses.id, row.id));
  if (status === 'approved')
    await c.session.audit({
      action: 'people.overtime_class.approve',
      entityType: OVERTIME_CLASS_ENTITY,
      entityId: row.id,
      after: {
        personId: row.personId,
        overtimeClass: row.overtimeClass,
        from: row.effectiveFrom,
      },
    });
}

/** What an approver needs to see before deciding a class. */
export interface OvertimeClassFacts {
  from: OvertimeClass | null;
  to: OvertimeClass;
  effectiveFrom: string;
  reason: string;
}

/** For a reader of the person's record (`people.profile.read`); null when there is no such proposal. */
export async function overtimeClassFacts(
  s: ScopedSession,
  id: string,
): Promise<OvertimeClassFacts | null> {
  const orgId = s.actor.orgId;
  const [row] = await s.tx
    .select()
    .from(personOvertimeClasses)
    .where(and(eq(personOvertimeClasses.orgId, orgId), eq(personOvertimeClasses.id, id)));
  if (!row) return null;
  await personFor(s, row.personId, p['people.profile.read']);
  // The class there was before this change: as of the day it starts, or for someone joining later
  // their joining day, and never counting the change itself once it is decided.
  const held = await overtimeClassesOn(s.tx, orgId, [row.personId], row.effectiveFrom, {
    periodTo: '9999-12-31',
    before: { id: row.id, decidedAt: row.decidedAt },
  });
  return {
    from: held.get(row.personId)?.overtimeClass ?? null,
    to: row.overtimeClass as OvertimeClass,
    effectiveFrom: row.effectiveFrom,
    reason: row.reason,
  };
}

let registered = false;

export function registerOvertimeClassApproval(): void {
  if (registered) return;
  registered = true;
  defineApprovalEntity({
    entityType: OVERTIME_CLASS_ENTITY,
    subject: 'person',
    readPermission: p['people.employment.manage'],
    onApproved: (c) => settle(c, 'approved'),
    // Sent back, the record stays pending: it is sent again, or withdrawn and proposed afresh.
    onRejected: (c) => settle(c, 'rejected'),
    onWithdrawn: (c) => settle(c, 'withdrawn'),
  });
}
