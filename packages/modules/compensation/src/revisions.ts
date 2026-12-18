import { and, desc, eq, inArray, lte } from '@solarhr/db/orm';
import { payAssignments, payRevisions, people, salaryStructureVersions } from '@solarhr/db';
import {
  AccessDeniedError,
  maskSensitive,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { z } from 'zod';
import { annualPayOf, proposeAssignmentAs, type BandPlace } from './assignments';
import {
  approvalIdsFor,
  employmentFacts,
  employmentFactsList,
  orgToday,
  parsePaise,
  requireDate,
  requirePermission,
} from './common';
import { COUNTRY } from './packs';
import { AUDIT, PAY_ASSIGNMENT, compensationPermissions as p } from './permissions';
import { bandPosition, policyBook, salaryBand } from './policy';
import { versionInForce } from './structures';

/*
 * Pay revisions (CMP-08). A revision is a pay assignment (WP-30) proposed with a reason and an
 * effective date, plus a row here for what a revision needs: where the new pay sits in the grade
 * band (outside it only with a stated exception), the revision it corrects, and its letter. It is
 * approved by someone other than its proposer through the same approval as any pay assignment.
 *
 * The effective date may fall in a month that was already paid: nothing is done about it here. The
 * pay version is effective-dated, so the next payroll run recomputes the paid months under the new
 * pay and shows the difference as arrears (the engine's arrears). A date in a closed tax year is
 * refused. A wrong revision is never edited: a new one with a later date corrects it.
 */

export const REVISION_REASONS = ['revision', 'promotion', 'correction'] as const;

export const revisionInput = z.strictObject({
  /** New annual pay in paise, as text. */
  annualPay: z.string().regex(/^\d{1,15}$/),
  effectiveFrom: z.string(),
  reason: z.enum(REVISION_REASONS),
  note: z.string().trim().max(300).nullish(),
  /** Required exactly when the new pay is outside the grade band. */
  exceptionNote: z.string().trim().max(300).nullish(),
  /** The earlier revision this one corrects. */
  correctsRevisionId: z.uuid().nullish(),
});
export type RevisionInput = z.input<typeof revisionInput>;

export type BandVerdict = 'within' | 'below' | 'above' | 'none';

/** First day of the tax year a date falls in, from the income-tax pack in force that day. */
export async function taxYearStartOn(s: ScopedSession, date: string): Promise<string | null> {
  const book = await policyBook(s);
  try {
    return book.resolve('income_tax', { date, scope: { country: COUNTRY } }).date('tax_year_start');
  } catch {
    return null;
  }
}

/** Refuses an effective date before the tax year of today began: that year is closed. */
export async function assertTaxYearOpen(
  s: ScopedSession,
  effectiveFrom: string,
  today: string,
): Promise<string> {
  const start = await taxYearStartOn(s, today);
  if (!start) throw new ValidationError('errors.revisions.noTaxYear');
  if (effectiveFrom < start) throw new ValidationError('errors.revisions.closedYear');
  return start;
}

/** The person the signed-in login is, or null. */
export async function ownPersonId(s: ScopedSession): Promise<string | null> {
  if (!s.actor.userId) return null;
  const [row] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, s.actor.userId)));
  return row?.id ?? null;
}

/** The assignment in force on a date (approved, dated on or before it, latest first). */
export async function assignmentInForce(
  s: ScopedSession,
  employmentId: string,
  on: string,
): Promise<typeof payAssignments.$inferSelect | null> {
  const [row] = await s.tx
    .select()
    .from(payAssignments)
    .where(
      and(
        eq(payAssignments.orgId, s.actor.orgId),
        eq(payAssignments.employmentId, employmentId),
        inArray(payAssignments.status, ['active', 'superseded']),
        lte(payAssignments.effectiveFrom, on),
      ),
    )
    .orderBy(desc(payAssignments.effectiveFrom))
    .limit(1);
  return row ?? null;
}

/**
 * Whether this employment has approved pay already. Changing it is then a revision, with its band
 * verdict, closed-year refusal and letter: the screens' first-pay route refuses it.
 */
export async function hasApprovedPay(s: ScopedSession, employmentId: string): Promise<boolean> {
  const [row] = await s.tx
    .select({ id: payAssignments.id })
    .from(payAssignments)
    .where(
      and(
        eq(payAssignments.orgId, s.actor.orgId),
        eq(payAssignments.employmentId, employmentId),
        inArray(payAssignments.status, ['active', 'superseded']),
      ),
    )
    .limit(1);
  return Boolean(row);
}

export interface RevisionPreview {
  bandState: BandVerdict;
  /** The grade's band on the effective date (policy, not personal). */
  band: { minPaise: string; maxPaise: string } | null;
  taxYearStart: string | null;
  /** The date falls before today's month: a run already paid it, so arrears follow. */
  retroactive: boolean;
  closedYear: boolean;
}

/** What a revision would be judged as, before it is proposed. No amount is returned. */
export async function previewRevision(
  s: ScopedSession,
  employmentId: string,
  input: { annualPay: string; effectiveFrom: string },
): Promise<RevisionPreview> {
  requirePermission(s, p['compensation.revision.propose']);
  const effectiveFrom = requireDate(input.effectiveFrom);
  const annual = parsePaise(input.annualPay);
  const today = await orgToday(s.tx, s.actor.orgId);
  const facts = await employmentFacts(
    s,
    employmentId,
    effectiveFrom,
    p['compensation.revision.propose'],
  );
  const band = salaryBand(await policyBook(s), facts.gradeCode, effectiveFrom);
  const start = await taxYearStartOn(s, today);
  return {
    bandState: band ? bandPosition(band, annual).state : 'none',
    band: band ? { minPaise: band.minPaise.toString(), maxPaise: band.maxPaise.toString() } : null,
    taxYearStart: start,
    retroactive: effectiveFrom < `${today.slice(0, 7)}-01`,
    closedYear: start === null || effectiveFrom < start,
  };
}

/** Proposes a pay revision; pending until a second person approves it. */
export async function proposeRevision(
  s: ScopedSession,
  employmentId: string,
  raw: RevisionInput,
): Promise<{
  id: string;
  assignmentId: string;
  approvalRequestId: string;
  bandState: BandVerdict;
}> {
  requirePermission(s, p['compensation.revision.propose']);
  const parsed = revisionInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.revisions.invalid');
  const input = parsed.data;
  const effectiveFrom = requireDate(input.effectiveFrom);
  const annual = parsePaise(input.annualPay);
  const today = await orgToday(s.tx, s.actor.orgId);
  await assertTaxYearOpen(s, effectiveFrom, today);
  const facts = await employmentFacts(
    s,
    employmentId,
    effectiveFrom,
    p['compensation.revision.propose'],
  );
  // Nobody revises their own pay.
  if ((await ownPersonId(s)) === facts.personId)
    throw new AccessDeniedError('errors.revisions.own');

  const previous = await assignmentInForce(s, employmentId, effectiveFrom);
  if (!previous) throw new ValidationError('errors.revisions.noCurrentPay');

  let corrects: typeof payRevisions.$inferSelect | null = null;
  if (input.correctsRevisionId) {
    const [row] = await s.tx
      .select()
      .from(payRevisions)
      .where(
        and(
          eq(payRevisions.orgId, s.actor.orgId),
          eq(payRevisions.id, input.correctsRevisionId),
          eq(payRevisions.employmentId, employmentId),
        ),
      );
    if (!row) throw new NotFoundError();
    // Corrected by a later revision: it continues the line, it does not rewrite it.
    if (effectiveFrom <= row.effectiveFrom)
      throw new ValidationError('errors.revisions.correctionDate');
    corrects = row;
  }

  const book = await policyBook(s);
  const band = salaryBand(book, facts.gradeCode, effectiveFrom);
  const bandState: BandVerdict = band ? bandPosition(band, annual).state : 'none';
  const outside = bandState === 'below' || bandState === 'above';
  const exceptionNote = outside ? (input.exceptionNote ?? '').trim() : '';
  if (outside && exceptionNote.length < 5)
    throw new ValidationError('errors.revisions.needsException');

  // The same structure as before, at the version in force on the new date.
  const [prevVersion] = await s.tx
    .select({ structureId: salaryStructureVersions.structureId })
    .from(salaryStructureVersions)
    .where(eq(salaryStructureVersions.id, previous.structureVersionId));
  const version = prevVersion
    ? await versionInForce(s, prevVersion.structureId, effectiveFrom)
    : null;

  const created = await proposeAssignmentAs(
    s,
    employmentId,
    {
      annualPay: input.annualPay,
      effectiveFrom,
      reason: input.reason,
      note: input.note ?? null,
      ...(version ? { structureVersionId: version.id } : {}),
    },
    p['compensation.revision.propose'],
    'Pay revision',
  );
  const [row] = await s.tx
    .insert(payRevisions)
    .values({
      orgId: s.actor.orgId,
      employmentId,
      personId: facts.personId,
      legalEntityId: facts.legalEntityId,
      departmentId: facts.departmentId,
      assignmentId: created.id,
      previousAssignmentId: previous.id,
      effectiveFrom,
      bandState,
      exceptionNote: outside ? exceptionNote : null,
      correctsRevisionId: corrects?.id ?? null,
      letterStatus: 'waiting_approval',
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: payRevisions.id });
  // No amount in the audit entry.
  await s.audit({
    action: 'compensation.revision.propose',
    entityType: AUDIT.revision,
    entityId: employmentId,
    metadata: {
      recordId: row!.id,
      assignmentId: created.id,
      effectiveFrom,
      reason: input.reason,
      bandState,
      correctsRevisionId: corrects?.id ?? null,
    },
  });
  return {
    id: row!.id,
    assignmentId: created.id,
    approvalRequestId: created.approvalRequestId,
    bandState,
  };
}

export interface RevisionRow {
  id: string;
  employmentId: string;
  personId: string;
  personName: string;
  employeeCode: string | null;
  title: string;
  gradeCode: string;
  effectiveFrom: string;
  reason: string;
  note: string | null;
  /** pending | active | superseded | rejected | withdrawn: the state of its pay assignment. */
  status: string;
  bandState: BandVerdict;
  exceptionNote: string | null;
  correctsRevisionId: string | null;
  letterStatus: string;
  requestedBy: string | null;
  assignmentId: string;
  approvalRequestId: string | null;
  /** Always the mask. The amount is revealed through `revealPayAssignment` with a reason. */
  amount: string;
  place: BandPlace | null;
}

/** Revisions of the people in scope, newest first; optionally those of one employment. */
export async function listRevisions(
  s: ScopedSession,
  filter: { employmentId?: string | undefined; status?: string | undefined } = {},
): Promise<RevisionRow[]> {
  requirePermission(s, p['compensation.revision.read']);
  const today = await orgToday(s.tx, s.actor.orgId);
  const facts = await employmentFactsList(s, today, p['compensation.revision.read']);
  const byEmployment = new Map(facts.map((f) => [f.employmentId, f]));
  if (byEmployment.size === 0) return [];
  const rows = await s.tx
    .select({ r: payRevisions, a: payAssignments })
    .from(payRevisions)
    .innerJoin(payAssignments, eq(payAssignments.id, payRevisions.assignmentId))
    .where(
      and(
        eq(payRevisions.orgId, s.actor.orgId),
        inArray(payRevisions.employmentId, [...byEmployment.keys()]),
        ...(filter.employmentId ? [eq(payRevisions.employmentId, filter.employmentId)] : []),
      ),
    )
    .orderBy(desc(payRevisions.effectiveFrom), desc(payRevisions.createdAt));
  const approvals = await approvalIdsFor(
    s,
    PAY_ASSIGNMENT,
    rows.map((x) => x.a.id),
  );
  const book = await policyBook(s);
  const me = await ownPersonId(s);
  const out: RevisionRow[] = [];
  for (const { r, a } of rows) {
    if (filter.status && a.status !== filter.status) continue;
    // One's own revision appears once it is approved, never while it waits or after a refusal.
    if (r.personId === me && a.status !== 'active' && a.status !== 'superseded') continue;
    const f = byEmployment.get(r.employmentId)!;
    const band = salaryBand(book, f.gradeCode, r.effectiveFrom);
    let place: BandPlace | null = null;
    if (band) {
      const position = bandPosition(band, await annualPayOf(s, a));
      place = {
        state: position.state,
        fifth:
          position.state === 'within'
            ? Math.min(5, Math.floor(position.basisPoints / 2000) + 1)
            : null,
        band: { gradeCode: f.gradeCode, asOf: r.effectiveFrom },
      };
    }
    out.push({
      id: r.id,
      employmentId: r.employmentId,
      personId: r.personId,
      personName: f.personName,
      employeeCode: f.employeeCode,
      title: f.title,
      gradeCode: f.gradeCode,
      effectiveFrom: r.effectiveFrom,
      reason: a.reason,
      note: a.note,
      status: a.status,
      bandState: r.bandState as BandVerdict,
      exceptionNote: r.exceptionNote,
      correctsRevisionId: r.correctsRevisionId,
      letterStatus: r.letterStatus,
      requestedBy: r.createdBy,
      assignmentId: a.id,
      approvalRequestId: approvals.get(a.id) ?? null,
      amount: maskSensitive('salary', null),
      place,
    });
  }
  return out;
}

/** One revision with the same masked shape; out of scope is "not found". */
export async function getRevision(s: ScopedSession, id: string): Promise<RevisionRow> {
  requirePermission(s, p['compensation.revision.read']);
  const [head] = await s.tx
    .select({ employmentId: payRevisions.employmentId })
    .from(payRevisions)
    .where(and(eq(payRevisions.orgId, s.actor.orgId), eq(payRevisions.id, id)));
  if (!head) throw new NotFoundError();
  const found = (await listRevisions(s, { employmentId: head.employmentId })).find(
    (r) => r.id === id,
  );
  if (!found) throw new NotFoundError();
  return found;
}
