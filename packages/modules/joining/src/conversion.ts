import { and, eq, ne, sql } from '@solarhr/db/orm';
import {
  joinings,
  joiningAcknowledgements,
  joiningConversions,
  joiningPolicies,
  joiningTasks,
  people,
  probationPeriods,
  users,
  type Database,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  defineApprovalEntity,
  getFieldCipher,
  NotFoundError,
  provisionStaffUser,
  ScopedSession,
  submitForApproval,
  ValidationError,
  withdrawRequest,
  type ApprovalOutcomeContext,
} from '@solarhr/core';
import { getPositionAsOf, startEmployment } from '@solarhr/module-org';
import { issueEmployeeCode, readProfile, updateEmploymentDetails } from '@solarhr/module-people';
import { proposeContribution, proposePayAssignment } from '@solarhr/module-compensation';
import { markApplicationHired } from '@solarhr/module-recruitment';
import { issueAppointmentLetter, offerTermsFor } from '@solarhr/module-offers';
import { onboardingStatusFor } from '@solarhr/module-onboarding';
import { z } from 'zod';
import {
  addEvent,
  auditJoining,
  delegated,
  orgName,
  requirePermission,
  sessionToday,
  staffJoining,
  trustedSession,
  type JoiningRow,
} from './context';
import { blockingTasksOpen, conversionBlockers, probationEndFor, type BlockerLine } from './logic';
import { managerForSeat } from './lookup';
import { joiningEvents, notifyQuietly, STAFF_LINKS } from './notify';
import {
  AUDIT,
  CONVERSION_APPROVAL,
  STARTER_EMPLOYEE_ROLE,
  joiningPermissions as p,
} from './permissions';
import { ensureAcknowledgements } from './policies';
import { reportOf } from './report';
import { usersWithPermission } from '@solarhr/module-recruitment';

/*
 * Conversion (ONB-09): the joining day turns a verified joiner into an employee in one checked step.
 * One person prepares it, another approves it through the approval engine, and the work runs inside
 * the approval's transaction, all or nothing: the employment on the offered seat, its details, the
 * employee code, the pay assignment and contribution settings (each goes for its own approval), the
 * staff login, the hired stage, the appointment letter and the probation. Pay passes straight from
 * the offer to compensation and is never shown or stored here.
 */

export type ConversionRow = typeof joiningConversions.$inferSelect;

/** What the conversion needs to read and write in other modules, added after the authority was checked. */
const CONVERSION_GRANTS = [
  'org.position.read',
  'org.position.manage',
  'org.person.read',
  'people.profile.read',
  'people.profile.manage',
  'people.employment.manage',
  'compensation.pay.manage',
  'compensation.contribution.manage',
  'compensation.policy.read',
  'offers.terms.read',
  'offers.offer.read',
  'offers.appointment.issue',
  'recruitment.pipeline.manage',
  'onboarding.case.read',
];

export const conversionInput = z
  .strictObject({
    workEmail: z.string().trim().toLowerCase().email().max(200),
    employmentType: z.enum(['permanent', 'fixed_term']),
    contractEndDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullish(),
  })
  .refine((v) => v.employmentType === 'permanent' || Boolean(v.contractEndDate), {
    path: ['contractEndDate'],
  });
export type ConversionInput = z.input<typeof conversionInput>;

// -------------------------------------------------------------------------------- the checks

export interface ConversionState {
  blockers: BlockerLine[];
  actualJoiningDate: string;
  toFollow: { label: string; dueDate: string | null }[];
}

/** Everything that must hold before converting, in plain facts. Needs a session that may read them. */
export async function conversionState(
  s: ScopedSession,
  joining: JoiningRow,
  today: string,
): Promise<ConversionState> {
  const t = trustedSession(s);
  const orgId = s.actor.orgId;
  const status = await onboardingStatusFor(
    delegated(s, ['onboarding.case.read']),
    joining.applicationId,
  );
  const tasks = await t.tx
    .select()
    .from(joiningTasks)
    .where(eq(joiningTasks.joiningId, joining.id));
  const acks = await t.tx
    .select({ status: joiningAcknowledgements.status, timing: joiningPolicies.timing })
    .from(joiningAcknowledgements)
    .innerJoin(joiningPolicies, eq(joiningPolicies.id, joiningAcknowledgements.policyId))
    .where(eq(joiningAcknowledgements.joiningId, joining.id));
  const report = await reportOf(t.tx, joining.id);
  const actual = report?.reportedDate ?? joining.joiningDate;
  const seat = await getPositionAsOf(t, joining.positionId, actual > today ? actual : today).catch(
    () => null,
  );
  const [pending] = await t.tx
    .select({ id: joiningConversions.id })
    .from(joiningConversions)
    .where(
      and(eq(joiningConversions.joiningId, joining.id), eq(joiningConversions.status, 'pending')),
    );
  const blockers = conversionBlockers({
    caseVerified: status?.verified === true,
    joiningStatus: joining.status as 'preparing' | 'joined' | 'did_not_join',
    blockingTasksOpen: blockingTasksOpen(
      tasks.map((task) => ({
        status: task.status as 'open' | 'done' | 'not_needed' | 'cancelled',
        dueDate: task.dueDate,
        blocksConversion: task.blocksConversion,
      })),
    ),
    beforeJoiningPoliciesUnsigned: acks.filter(
      (a) => a.timing === 'before_joining' && a.status !== 'signed',
    ).length,
    seatVacant: seat !== null && !seat.filled,
    joiningDate: actual,
    today,
    report: {
      recorded: report !== null,
      signed: report?.signState === 'signed',
      confirmed: report?.confirmedAt != null,
    },
    conversionPending: Boolean(pending),
  });
  void orgId;
  return {
    blockers,
    actualJoiningDate: actual,
    toFollow: (status?.toFollow ?? []).map((f) => ({ label: f.label, dueDate: f.dueDate })),
  };
}

export interface ConversionView {
  state: ConversionState;
  ready: boolean;
  probationMonths: number | null;
  pending: {
    id: string;
    workEmail: string;
    employmentType: string;
    contractEndDate: string | null;
    preparedByName: string | null;
    preparedByViewer: boolean;
    approvalRequestId: string | null;
  } | null;
  converted: { employmentId: string; convertedAt: string | null } | null;
}

export async function viewConversion(
  s: ScopedSession,
  joining: JoiningRow,
  today: string,
): Promise<ConversionView> {
  const state = await conversionState(s, joining, today);
  const rows = await s.tx
    .select()
    .from(joiningConversions)
    .where(eq(joiningConversions.joiningId, joining.id));
  const pending = rows.find((r) => r.status === 'pending');
  const preparer = pending?.preparedBy
    ? (
        await s.tx.select({ name: users.name }).from(users).where(eq(users.id, pending.preparedBy))
      )[0]
    : undefined;
  return {
    state,
    ready: state.blockers.length === 0,
    probationMonths: (joining.facts as { probationMonths?: number | null }).probationMonths ?? null,
    pending: pending
      ? {
          id: pending.id,
          workEmail: pending.workEmail,
          employmentType: pending.employmentType,
          contractEndDate: pending.contractEndDate,
          preparedByName: preparer?.name ?? null,
          preparedByViewer: pending.preparedBy === s.actor.userId,
          approvalRequestId: pending.approvalRequestId,
        }
      : null,
    converted: joining.employmentId
      ? {
          employmentId: joining.employmentId,
          convertedAt: joining.convertedAt?.toISOString() ?? null,
        }
      : null,
  };
}

// ---------------------------------------------------------------------------------- preparing

async function emailTaken(s: ScopedSession, email: string, personId: string): Promise<boolean> {
  const [user] = await s.tx.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (user) return true;
  const [person] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(
      and(eq(people.orgId, s.actor.orgId), eq(people.workEmail, email), ne(people.id, personId)),
    );
  return Boolean(person);
}

/**
 * One person prepares the conversion and sends it for approval: HR enters the work email and says
 * whether the post is regular or fixed-term. Everything else comes from the offer, the onboarding
 * case and the joining report. Refused while anything in the list of preconditions is open.
 */
export async function prepareConversion(
  s: ScopedSession,
  joiningId: string,
  raw: ConversionInput,
): Promise<{ conversionId: string; approvalRequestId: string }> {
  const joining = await staffJoining(s, joiningId, p['joining.record.manage'], { lock: true });
  const parsed = conversionInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.joining.invalidConversion');
  const input = parsed.data;
  const today = await sessionToday(s);
  const state = await conversionState(s, joining, today);
  if (state.blockers.length > 0) throw new ConflictError('errors.joining.notReady');
  if (input.contractEndDate && input.contractEndDate <= state.actualJoiningDate)
    throw new ValidationError('errors.joining.contractEnd');
  if (await emailTaken(s, input.workEmail, joining.personId))
    throw new ConflictError('errors.joining.emailTaken');
  const [row] = await s.tx
    .insert(joiningConversions)
    .values({
      orgId: s.actor.orgId,
      joiningId: joining.id,
      actualJoiningDate: state.actualJoiningDate,
      employmentType: input.employmentType,
      contractEndDate:
        input.employmentType === 'fixed_term' ? (input.contractEndDate ?? null) : null,
      workEmail: input.workEmail,
      preparedBy: s.actor.userId,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  const facts = joining.facts as { candidateName?: string };
  const request = await submitForApproval(s, {
    entityType: CONVERSION_APPROVAL,
    entityId: row!.id,
    makerId: s.actor.userId!,
    title: `Convert ${facts.candidateName ?? 'a joiner'} into an employee`,
    facts: {
      legalEntityId: joining.legalEntityId,
      departmentId: joining.departmentId,
      subjectId: joining.personId,
    },
  });
  await s.tx
    .update(joiningConversions)
    .set({ approvalRequestId: request.id })
    .where(eq(joiningConversions.id, row!.id));
  await addEvent(s, { joiningId: joining.id, kind: 'conversion_prepared' });
  await auditJoining(s, joining.id, 'joining.conversion.prepare', { conversionId: row!.id });
  return { conversionId: row!.id, approvalRequestId: request.id };
}

/** The person who prepared a conversion takes it back before it is decided. */
export async function withdrawConversion(s: ScopedSession, joiningId: string): Promise<void> {
  const joining = await staffJoining(s, joiningId, p['joining.record.manage'], { lock: true });
  const [pending] = await s.tx
    .select()
    .from(joiningConversions)
    .where(
      and(eq(joiningConversions.joiningId, joining.id), eq(joiningConversions.status, 'pending')),
    );
  if (!pending?.approvalRequestId) throw new NotFoundError();
  await withdrawRequest(s, pending.approvalRequestId, { comment: null });
}

// ------------------------------------------------------------------------------------ running

/** Runs `work` with the table owner's rights, then goes back to the application role (see the note in `createLogin`). */
async function asOwner<T>(s: ScopedSession, work: () => Promise<T>): Promise<T> {
  await s.tx.execute(sql`reset role`);
  try {
    return await work();
  } finally {
    await s.tx.execute(sql`set local role solarhr_app`).catch(() => undefined);
  }
}

/**
 * Makes the staff login of the new employee, with the starter employee role, and links it to the
 * person record. Core's `provisionStaffUser` runs on the owner connection because the application
 * role may not insert users; here it runs on the approval's own transaction (as the owner, for this
 * one call), so a failure later in the conversion takes the login away with everything else. No
 * password is set and no phone number is copied (the candidate login already holds it).
 */
async function createLogin(
  s: ScopedSession,
  input: { personId: string; name: string; email: string; from: string },
): Promise<string> {
  return asOwner(s, async () => {
    const { id } = await provisionStaffUser(s.tx as unknown as Database, s.actor, {
      name: input.name,
      email: input.email,
    });
    await s.tx.execute(sql`
      insert into role_assignments (org_id, user_id, role_id, scope_type, effective_from)
      select ${s.actor.orgId}::uuid, ${id}::uuid, r.id, 'all', ${input.from}::date
        from roles r where r.org_id = ${s.actor.orgId}::uuid and r.key = ${STARTER_EMPLOYEE_ROLE}`);
    const linked = await s.tx.execute<{ id: string }>(sql`
      update people set user_id = ${id}::uuid, work_email = ${input.email}, updated_by = ${s.actor.userId}
       where org_id = ${s.actor.orgId}::uuid and id = ${input.personId}::uuid and user_id is null
       returning id`);
    if (linked.rows.length === 0) throw new ConflictError('errors.joining.alreadyLinked');
    return id;
  });
}

export interface ConversionResult {
  employmentId: string;
  employeeCode: string;
  userId: string;
  contribution: 'proposed' | 'skipped';
  probationEnd: string | null;
}

/**
 * The conversion itself. It runs in the approval's transaction with the approver's session (`c.session`):
 * any refusal or failure throws and the decision rolls back with everything done so far. The approver
 * must hold `joining.conversion.approve`: core's `provisionStaffUser` expects its caller to have checked
 * authority, and this is that check.
 */
export async function runConversion(
  c: Pick<ApprovalOutcomeContext, 'session' | 'trusted' | 'request'>,
): Promise<ConversionResult> {
  const { session, trusted } = c;
  requirePermission(session, p['joining.conversion.approve']);
  const orgId = session.actor.orgId;
  const [conversion] = await trusted.tx
    .select()
    .from(joiningConversions)
    .where(and(eq(joiningConversions.orgId, orgId), eq(joiningConversions.id, c.request.entityId)))
    .for('update');
  if (!conversion || conversion.status !== 'pending')
    throw new ConflictError('errors.joining.notPending');
  const [joining] = await trusted.tx
    .select()
    .from(joinings)
    .where(eq(joinings.id, conversion.joiningId))
    .for('update');
  if (!joining) throw new NotFoundError();
  const today = await sessionToday(session);
  // The same checks again, on the day of the decision: nothing may have changed since it was prepared.
  const state = await conversionState(session, joining, today);
  const blockers = state.blockers.filter((b) => b.code !== 'conversion_pending');
  if (blockers.length > 0) throw new ConflictError('errors.joining.notReady');
  const actual = conversion.actualJoiningDate;
  const w = delegated(session, CONVERSION_GRANTS);
  const terms = await offerTermsFor(w, joining.applicationId);
  const facts = joining.facts as { candidateName?: string };
  const name = facts.candidateName ?? terms.candidateName;

  const employment = await startEmployment(w, {
    personId: joining.personId,
    positionId: joining.positionId,
    startDate: actual,
    source: 'joining',
  });
  await updateEmploymentDetails(w, employment.id, {
    dateOfJoining: actual,
    employmentType: conversion.employmentType,
  });
  const issued = await issueEmployeeCode(w, employment.id);

  // Pay goes straight from the offer to compensation: it is proposed for its own approval and never shown here.
  await proposePayAssignment(w, employment.id, {
    structureVersionId: terms.structure.versionId,
    annualPay: terms.annualPay,
    effectiveFrom: actual,
    reason: 'joining',
  });

  const contribution = await proposeContributionFromOnboarding(w, joining, employment.id, actual);
  const userId = await createLogin(session, {
    personId: joining.personId,
    name,
    email: conversion.workEmail,
    from: actual,
  });
  await markApplicationHired(w, joining.applicationId, { note: 'Joined' });
  const manager = await managerForSeat(trusted, joining.positionId, actual).catch(() => null);
  await issueAppointmentLetter(w, {
    applicationId: joining.applicationId,
    employeeCode: issued.employeeCode,
    ...(manager ? { reportingTo: manager.name } : {}),
    issueDate: today,
  });

  const months = terms.probationMonths;
  const probationEnd = months && months > 0 ? probationEndFor(actual, months) : null;
  if (probationEnd)
    await trusted.tx.insert(probationPeriods).values({
      orgId,
      employmentId: employment.id,
      personId: joining.personId,
      legalEntityId: joining.legalEntityId,
      departmentId: joining.departmentId,
      startDate: actual,
      endDate: probationEnd,
      effectiveFrom: actual,
      source: 'conversion',
      createdBy: session.actor.userId,
    });

  await trusted.tx
    .update(joiningConversions)
    .set({
      status: 'converted',
      employmentId: employment.id,
      decidedAt: new Date(),
      updatedBy: session.actor.userId,
    })
    .where(eq(joiningConversions.id, conversion.id));
  await trusted.tx
    .update(joinings)
    .set({
      status: 'joined',
      employmentId: employment.id,
      convertedAt: new Date(),
      joiningDate: actual,
      updatedBy: session.actor.userId,
    })
    .where(eq(joinings.id, joining.id));
  // Policies due after joining are asked now, counting from the day the person joined.
  const after = await ensureAcknowledgements(
    trusted,
    { ...joining, status: 'joined', joiningDate: actual },
    'after_joining',
    { today, from: actual, announce: false },
  );
  await addEvent(session, {
    joiningId: joining.id,
    kind: 'converted',
    detail: { contribution: contribution, policiesAsked: after.length },
  });
  await session.audit({
    action: 'joining.conversion.run',
    entityType: AUDIT.conversion,
    entityId: conversion.id,
    metadata: {
      joiningId: joining.id,
      employmentId: employment.id,
      employeeCode: issued.employeeCode,
      contribution,
      probationMonths: months ?? null,
    },
  });
  const hr = (await usersWithPermission(trusted.tx, orgId, p['joining.record.manage'], today)).map(
    (u) => u.id,
  );
  await notifyQuietly(
    trusted,
    joiningEvents.converted,
    [conversion.preparedBy, ...hr, manager?.userId],
    { joinerName: name, employeeCode: issued.employeeCode },
    STAFF_LINKS.joiner(joining.id),
  );
  await notifyQuietly(
    trusted,
    joiningEvents.welcome,
    [userId],
    { companyName: await orgName(trusted.tx, orgId) },
    STAFF_LINKS.welcome,
  );
  return {
    employmentId: employment.id,
    employeeCode: issued.employeeCode,
    userId,
    contribution,
    probationEnd,
  };
}

/**
 * Proposes the contribution settings from what the joiner gave in onboarding and what the seat tells:
 * provident fund membership from the PF declaration, the state of the seat, whether the joiner is a
 * woman (professional tax in some states). The proposal goes for its own approval. When onboarding
 * did not collect enough, or compensation refuses, nothing is proposed and the history says so: HR
 * sets the contribution settings on the employee's pay tab.
 */
async function proposeContributionFromOnboarding(
  w: ScopedSession,
  joining: JoiningRow,
  employmentId: string,
  from: string,
): Promise<'proposed' | 'skipped'> {
  const facts = joining.facts as { stateCode?: string | null };
  if (!facts.stateCode) return 'skipped';
  try {
    await w.tx.transaction(async (inner) => {
      const sess = new ScopedSession(inner, w.actor, getFieldCipher());
      const profile = await readProfile(sess, joining.personId);
      const gender = profile.level === 'full' ? (profile.details?.gender ?? null) : null;
      await proposeContribution(sess, employmentId, {
        effectiveFrom: from,
        pfMember: true,
        pfRestrictToCeiling: false,
        pfEpsMember: true,
        stateCode: facts.stateCode!,
        ptIsWoman: gender === 'female',
        note: 'Proposed from the joining formalities',
      });
    });
    return 'proposed';
  } catch (error) {
    if (error instanceof AccessDeniedError) throw error;
    return 'skipped';
  }
}

// ------------------------------------------------------------------------- approval entity

async function closeConversion(
  c: ApprovalOutcomeContext,
  status: 'rejected' | 'withdrawn',
  kind: string,
): Promise<void> {
  const [conversion] = await c.trusted.tx
    .select()
    .from(joiningConversions)
    .where(eq(joiningConversions.id, c.request.entityId));
  if (!conversion || conversion.status !== 'pending') return;
  await c.trusted.tx
    .update(joiningConversions)
    .set({ status, decidedAt: new Date() })
    .where(eq(joiningConversions.id, conversion.id));
  await addEvent(c.session, {
    joiningId: conversion.joiningId,
    kind,
    reason: c.comment,
  });
  await c.session.audit({
    action: `joining.conversion.${status}`,
    entityType: AUDIT.conversion,
    entityId: conversion.id,
    metadata: { joiningId: conversion.joiningId },
  });
}

defineApprovalEntity({
  entityType: CONVERSION_APPROVAL,
  onApproved: async (c) => {
    await runConversion(c);
  },
  onRejected: (c) => closeConversion(c, 'rejected', 'conversion_rejected'),
  onSentBack: (c) => closeConversion(c, 'rejected', 'conversion_sent_back'),
  onWithdrawn: (c) => closeConversion(c, 'withdrawn', 'conversion_withdrawn'),
});
