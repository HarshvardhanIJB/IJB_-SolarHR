import { and, eq } from '@solarhr/db/orm';
import {
  allowanceExceptions,
  contributionSettings,
  gradeStructureMaps,
  grades,
  payAssignments,
  payRevisions,
  salaryStructureVersions,
} from '@solarhr/db';
import { ConflictError, defineApprovalEntity, type ApprovalOutcomeContext } from '@solarhr/core';
import { closeCurrent, orgToday } from './common';
import {
  ALLOWANCE_EXCEPTION,
  AUDIT,
  CONTRIBUTION_SETTING,
  GRADE_STRUCTURE,
  INCREMENT_ITEM,
  PAY_ASSIGNMENT,
  STRUCTURE_VERSION,
  compensationPermissions as p,
} from './permissions';
import { annualPayOf } from './assignments';
import { bandPosition, policyBook, salaryBand } from './policy';
import { assertTaxYearOpen } from './revisions';
import { StructureInvalidError, validateForGrade, validateVersionContent } from './structures';
import { validateAtPay } from './validate';
import { employmentFacts } from './common';
import { onIncrementApproved, onIncrementRejected, onIncrementWithdrawn } from './increments';

/*
 * What an approval decision does to the record. Every handler runs in the decision's transaction
 * (a throw rolls the decision back). Only an approval makes a row `active`; the row it continues
 * is ended the day before. Approving a structure or a pay assignment re-runs the wage rule against
 * the rules in force now, so a rule change between submission and approval cannot slip through.
 */

type Table =
  | typeof salaryStructureVersions
  | typeof gradeStructureMaps
  | typeof payAssignments
  | typeof contributionSettings
  | typeof allowanceExceptions;

async function settle(
  { session, trusted, request }: ApprovalOutcomeContext,
  table: Table,
  status: 'rejected' | 'withdrawn' | 'draft',
  action: string,
  entityType: string,
) {
  const t = table as typeof payAssignments;
  const [row] = await trusted.tx
    .update(t)
    .set({
      status,
      ...(status === 'draft' ? {} : { decidedAt: new Date() }),
      updatedBy: session.actor.userId,
    })
    .where(and(eq(t.orgId, request.orgId), eq(t.id, request.entityId), eq(t.status, 'pending')))
    .returning({ id: t.id });
  if (row) {
    await session.audit({
      action: `compensation.${action}.${status}`,
      entityType,
      entityId: request.entityId,
      metadata: { requestId: request.id },
    });
  }
}

async function lockPending<T extends Table>(
  { trusted, request }: ApprovalOutcomeContext,
  table: T,
): Promise<T['$inferSelect']> {
  const t = table as typeof payAssignments;
  const [row] = await trusted.tx
    .select()
    .from(t)
    .where(and(eq(t.orgId, request.orgId), eq(t.id, request.entityId)))
    .for('update');
  if (!row || row.status !== 'pending') throw new ConflictError('errors.compensation.notPending');
  return row as T['$inferSelect'];
}

async function activate({ session, trusted }: ApprovalOutcomeContext, table: Table, id: string) {
  const t = table as typeof payAssignments;
  await trusted.tx
    .update(t)
    .set({ status: 'active', decidedAt: new Date(), updatedBy: session.actor.userId })
    .where(eq(t.id, id));
}

async function onStructureApproved(context: ApprovalOutcomeContext) {
  const { session, trusted, request } = context;
  const row = await lockPending(context, salaryStructureVersions);
  const report = await validateVersionContent(trusted, {
    components: row.components,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: null,
    grades: row.validation?.grades ?? [],
    levels: row.validation?.levels ?? [],
  });
  if (!report.ok) throw new StructureInvalidError(report);
  await closeCurrent(
    trusted.tx,
    'salary_structure_versions',
    'structure_id',
    row.structureId,
    row.effectiveFrom,
    session.actor.userId,
    row.orgId,
  );
  await activate(context, salaryStructureVersions, row.id);
  await session.audit({
    action: 'compensation.structure.approve',
    entityType: AUDIT.structure,
    entityId: row.structureId,
    metadata: { versionId: row.id, versionNo: row.versionNo, requestId: request.id },
  });
}

async function onGradeMapApproved(context: ApprovalOutcomeContext) {
  const { session, trusted, request } = context;
  const row = await lockPending(context, gradeStructureMaps);
  const [grade] = await trusted.tx
    .select({ code: grades.code })
    .from(grades)
    .where(eq(grades.id, row.gradeId));
  const inForce = await trusted.tx
    .select()
    .from(salaryStructureVersions)
    .where(eq(salaryStructureVersions.structureId, row.structureId));
  const covering = inForce.find(
    (v) =>
      (v.status === 'active' || v.status === 'superseded') &&
      v.effectiveFrom <= row.effectiveFrom &&
      (v.effectiveTo === null || v.effectiveTo >= row.effectiveFrom),
  );
  if (!covering || !grade) throw new ConflictError('errors.compensation.noApprovedVersion');
  const report = await validateForGrade(trusted, covering, grade.code, row.effectiveFrom);
  if (!report.ok) throw new StructureInvalidError(report);
  await closeCurrent(
    trusted.tx,
    'grade_structure_maps',
    'grade_id',
    row.gradeId,
    row.effectiveFrom,
    session.actor.userId,
    row.orgId,
  );
  await activate(context, gradeStructureMaps, row.id);
  await session.audit({
    action: 'compensation.grade_structure.approve',
    entityType: AUDIT.gradeMap,
    entityId: row.id,
    metadata: { gradeId: row.gradeId, structureId: row.structureId, requestId: request.id },
  });
}

async function onPayApproved(context: ApprovalOutcomeContext) {
  const { session, trusted, request } = context;
  const row = await lockPending(context, payAssignments);
  const [version] = await trusted.tx
    .select()
    .from(salaryStructureVersions)
    .where(eq(salaryStructureVersions.id, row.structureVersionId));
  if (!version) throw new ConflictError('errors.compensation.noApprovedVersion');
  const facts = await employmentFacts(
    trusted,
    row.employmentId,
    row.effectiveFrom,
    p['compensation.pay.manage'],
  );
  const report = validateAtPay(await policyBook(trusted), {
    components: version.components,
    effectiveFrom: row.effectiveFrom,
    annualPaise: await annualPayOf(trusted, row),
    gradeCode: facts.gradeCode,
    state: facts.stateCode,
  });
  if (!report.ok) throw new StructureInvalidError(report);
  await recheckRevision(context, row, facts.gradeCode);
  await closeCurrent(
    trusted.tx,
    'pay_assignments',
    'employment_id',
    row.employmentId,
    row.effectiveFrom,
    session.actor.userId,
    row.orgId,
  );
  await activate(context, payAssignments, row.id);
  // A revision's letter is made once its pay is approved (WP-38).
  await trusted.tx
    .update(payRevisions)
    .set({ letterStatus: 'queued' })
    .where(
      and(eq(payRevisions.assignmentId, row.id), eq(payRevisions.letterStatus, 'waiting_approval')),
    );
  await session.audit({
    action: 'compensation.pay.approve',
    entityType: AUDIT.pay,
    entityId: row.employmentId,
    metadata: { recordId: row.id, effectiveFrom: row.effectiveFrom, requestId: request.id },
  });
}

async function onContributionApproved(context: ApprovalOutcomeContext) {
  const { session, trusted, request } = context;
  const row = await lockPending(context, contributionSettings);
  await closeCurrent(
    trusted.tx,
    'contribution_settings',
    'employment_id',
    row.employmentId,
    row.effectiveFrom,
    session.actor.userId,
    row.orgId,
  );
  await activate(context, contributionSettings, row.id);
  await session.audit({
    action: 'compensation.contribution.approve',
    entityType: AUDIT.contribution,
    entityId: row.employmentId,
    metadata: { recordId: row.id, effectiveFrom: row.effectiveFrom, requestId: request.id },
  });
}

async function onExceptionApproved(context: ApprovalOutcomeContext) {
  const { session, request } = context;
  const row = await lockPending(context, allowanceExceptions);
  await activate(context, allowanceExceptions, row.id);
  await session.audit({
    action: 'compensation.exception.approve',
    entityType: AUDIT.exception,
    entityId: row.employmentId,
    metadata: { recordId: row.id, allowance: row.allowanceKey, requestId: request.id },
  });
}

/**
 * What a revision was judged on when it was proposed is judged again when it takes effect: the tax
 * year may have closed, and the grade or its band may have moved.
 */
async function recheckRevision(
  { trusted, request }: ApprovalOutcomeContext,
  assignment: typeof payAssignments.$inferSelect,
  gradeCode: string,
) {
  const [revision] = await trusted.tx
    .select({ bandState: payRevisions.bandState })
    .from(payRevisions)
    .where(
      and(eq(payRevisions.orgId, request.orgId), eq(payRevisions.assignmentId, assignment.id)),
    );
  if (!revision) return;
  await assertTaxYearOpen(
    trusted,
    assignment.effectiveFrom,
    await orgToday(trusted.tx, request.orgId),
  );
  const band = salaryBand(await policyBook(trusted), gradeCode, assignment.effectiveFrom);
  if (!band) return;
  const outside = bandPosition(band, await annualPayOf(trusted, assignment)).state !== 'within';
  if (outside && revision.bandState !== 'below' && revision.bandState !== 'above')
    throw new ConflictError('errors.revisions.bandChanged');
}

/** A revision that never took effect has no letter. */
async function noLetter({ trusted, request }: ApprovalOutcomeContext) {
  await trusted.tx
    .update(payRevisions)
    .set({ letterStatus: 'none' })
    .where(
      and(eq(payRevisions.orgId, request.orgId), eq(payRevisions.assignmentId, request.entityId)),
    );
}

let registered = false;

/** Declares the approval entities of this module with the engine (idempotent). */
export function registerCompensationApprovals(): void {
  if (registered) return;
  registered = true;
  defineApprovalEntity({
    entityType: STRUCTURE_VERSION,
    subject: 'none',
    noSubjectReason: 'A salary structure applies to grades, not to one person.',
    readPermission: p['compensation.structure.read'],
    onApproved: onStructureApproved,
    onRejected: (c) => settle(c, salaryStructureVersions, 'rejected', 'structure', AUDIT.structure),
    onWithdrawn: (c) =>
      settle(c, salaryStructureVersions, 'withdrawn', 'structure', AUDIT.structure),
    // Sent back: the version becomes a draft again so its maker can change it and resubmit.
    onSentBack: (c) => settle(c, salaryStructureVersions, 'draft', 'structure', AUDIT.structure),
  });
  defineApprovalEntity({
    entityType: GRADE_STRUCTURE,
    subject: 'none',
    noSubjectReason: 'A grade default structure applies to a grade, not to one person.',
    readPermission: p['compensation.structure.read'],
    onApproved: onGradeMapApproved,
    onRejected: (c) => settle(c, gradeStructureMaps, 'rejected', 'grade_structure', AUDIT.gradeMap),
    onWithdrawn: (c) =>
      settle(c, gradeStructureMaps, 'withdrawn', 'grade_structure', AUDIT.gradeMap),
  });
  defineApprovalEntity({
    entityType: PAY_ASSIGNMENT,
    subject: 'person',
    // A rise that waits, or was refused, does not reach the person it is about.
    hiddenFromSubject: true,
    readPermission: p['compensation.pay.read'],
    onApproved: onPayApproved,
    onRejected: async (c) => {
      await settle(c, payAssignments, 'rejected', 'pay', AUDIT.pay);
      await noLetter(c);
    },
    onWithdrawn: async (c) => {
      await settle(c, payAssignments, 'withdrawn', 'pay', AUDIT.pay);
      await noLetter(c);
    },
  });
  defineApprovalEntity({
    entityType: INCREMENT_ITEM,
    subject: 'person',
    // A proposed rise, or a refused one, is not shown to the person it is about.
    hiddenFromSubject: true,
    // The request is about one person's rise: reading it takes the pay permission.
    readPermission: p['compensation.pay.read'],
    onApproved: onIncrementApproved,
    onRejected: onIncrementRejected,
    onWithdrawn: onIncrementWithdrawn,
  });
  defineApprovalEntity({
    entityType: CONTRIBUTION_SETTING,
    subject: 'person',
    readPermission: p['compensation.contribution.read'],
    onApproved: onContributionApproved,
    onRejected: (c) =>
      settle(c, contributionSettings, 'rejected', 'contribution', AUDIT.contribution),
    onWithdrawn: (c) =>
      settle(c, contributionSettings, 'withdrawn', 'contribution', AUDIT.contribution),
  });
  defineApprovalEntity({
    entityType: ALLOWANCE_EXCEPTION,
    subject: 'person',
    readPermission: p['compensation.exception.read'],
    onApproved: onExceptionApproved,
    onRejected: (c) => settle(c, allowanceExceptions, 'rejected', 'exception', AUDIT.exception),
    onWithdrawn: (c) => settle(c, allowanceExceptions, 'withdrawn', 'exception', AUDIT.exception),
  });
}
