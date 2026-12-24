import { and, asc, desc, eq, gte, inArray, isNull, notInArray, or, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  benefitDeductions,
  benefitDependants,
  benefitEnrolmentMembers,
  benefitEnrolments,
  benefitEsiCover,
  benefitMembers,
  benefitPolicies,
  benefitPolicyVersions,
  benefitWindows,
  documentTypes,
  documents,
  familyMembers,
  benefitClaims,
  benefitPremiumRecoveries,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  hasPermission,
  submitForApproval,
  withdrawRequest,
  type ApprovalOutcomeContext,
  type ScopedSession,
} from '@solarhr/core';
import { z } from 'zod';
import {
  AUDIT,
  DEPENDANT_CLASSES,
  DOCUMENT_TYPES,
  ENROLMENT_ENTITY,
  LIFE_EVENTS,
  PROOF_OWNER,
  type EnrolmentStatus,
  type EsiCheck,
  type HoldReason,
  type LifeEvent,
  type MemberClass,
  type PartMonth,
  type WindowReason,
} from './constants';
import {
  employmentChains,
  orgToday,
  ownPersonId,
  parse,
  personFacts,
  personNames,
  requirePermission,
  subjectPerson,
  visiblePeople,
  findOwnPerson,
  type PersonFacts,
} from './context';
import { eligibility, openWindows, type OpenWindow } from './eligibility';
import { checkEsi } from './esi';
import { applyWriteOff } from './leavers';
import { lockPremiums } from './payroll';
import {
  periodOf,
  policyRow,
  readWindowDays,
  termsOn,
  type PolicyRow,
  type PolicyTerms,
} from './policies';
import {
  addDays,
  classOfRelation,
  coverProblems,
  later,
  monthEnd,
  monthStart,
  usualShare,
  quote,
  sortByClass,
  type CoverProblem,
} from './pure';
import { benefitPermissions as p } from './permissions';

/*
 * Enrolment (BEN-02). Inside a window the person (or HR for them) picks who to cover; the figures come
 * from the policy's rates; a second user approves; approval makes the members (effective-dated, what
 * the insurer is told) and the deduction row payroll reads.
 */

const id = z.uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// --------------------------------------------------------------------------------------- dependants

export type DependantRow = typeof benefitDependants.$inferSelect;

export const dependantInput = z.object({
  personId: id.optional(),
  relationship: z.enum(DEPENDANT_CLASSES),
  fullName: z.string().trim().min(2).max(120),
  dateOfBirth: isoDate,
  familyMemberId: id.nullable().optional(),
  proofDocumentId: id,
});
export type DependantInput = z.input<typeof dependantInput>;

/** A proof belongs to the person it is about: its owner is checked, never taken on trust. */
export async function requireProof(
  s: ScopedSession,
  personId: string,
  documentId: string,
): Promise<void> {
  const [row] = await s.tx
    .select({ id: documents.id })
    .from(documents)
    .innerJoin(documentTypes, eq(documentTypes.id, documents.documentTypeId))
    .where(
      and(
        eq(documents.orgId, s.actor.orgId),
        eq(documents.id, documentId),
        eq(documents.ownerEntityType, PROOF_OWNER),
        eq(documents.ownerEntityId, personId),
        eq(documentTypes.key, DOCUMENT_TYPES.proof),
      ),
    );
  if (!row) throw new ValidationError('errors.benefits.proofRequired');
}

export async function addDependant(s: ScopedSession, raw: DependantInput): Promise<{ id: string }> {
  const input = parse(dependantInput, raw);
  const personId = await subjectPerson(s, input.personId, p['benefits.enrolment.manage']);
  const today = await orgToday(s.tx, s.actor.orgId);
  if (input.dateOfBirth > today) throw new ValidationError('errors.benefits.bornInFuture');
  await requireProof(s, personId, input.proofDocumentId);
  if (input.familyMemberId) {
    const [member] = await s.tx
      .select({ id: familyMembers.id })
      .from(familyMembers)
      .where(
        and(
          eq(familyMembers.orgId, s.actor.orgId),
          eq(familyMembers.personId, personId),
          eq(familyMembers.id, input.familyMemberId),
        ),
      );
    if (!member) throw new NotFoundError();
  }
  const [row] = await s.tx
    .insert(benefitDependants)
    .values({
      orgId: s.actor.orgId,
      personId,
      relationship: input.relationship,
      fullName: input.fullName,
      dateOfBirth: input.dateOfBirth,
      familyMemberId: input.familyMemberId ?? null,
      proofDocumentId: input.proofDocumentId,
      createdBy: s.actor.userId,
    })
    .returning({ id: benefitDependants.id });
  // The audit row names no dependant: not who, not what relation, not a date of birth.
  await s.audit({
    action: 'benefits.dependant.add',
    entityType: AUDIT.member,
    entityId: row!.id,
    metadata: { personId },
  });
  return row!;
}

export async function listDependants(s: ScopedSession, personId: string): Promise<DependantRow[]> {
  return s.tx
    .select()
    .from(benefitDependants)
    .where(
      and(
        eq(benefitDependants.orgId, s.actor.orgId),
        eq(benefitDependants.personId, personId),
        eq(benefitDependants.active, true),
      ),
    )
    .orderBy(asc(benefitDependants.createdAt));
}

export interface FamilySuggestion {
  familyMemberId: string;
  relationship: Exclude<MemberClass, 'self'>;
  fullName: string;
  dateOfBirth: string | null;
}

/** People already on the person's family list who are not yet dependants here, to pick from. */
export async function familySuggestions(
  s: ScopedSession,
  personId: string,
  dependants: readonly DependantRow[],
): Promise<FamilySuggestion[]> {
  const rows = await s.tx
    .select()
    .from(familyMembers)
    .where(
      and(
        eq(familyMembers.orgId, s.actor.orgId),
        eq(familyMembers.personId, personId),
        eq(familyMembers.active, true),
      ),
    )
    .orderBy(asc(familyMembers.createdAt));
  const known = new Set(dependants.map((d) => d.familyMemberId));
  const names = new Set(dependants.map((d) => d.fullName.toLowerCase()));
  return rows.flatMap((row) => {
    const relationship = classOfRelation(row.relation);
    if (!relationship || relationship === 'self') return [];
    if (known.has(row.id) || names.has(row.fullName.toLowerCase())) return [];
    return [
      {
        familyMemberId: row.id,
        relationship,
        fullName: row.fullName,
        dateOfBirth: row.dateOfBirth,
      },
    ];
  });
}

// ----------------------------------------------------------------------------------------- windows

export const lifeEventInput = z.object({
  personId: id.optional(),
  event: z.enum(LIFE_EVENTS),
  eventDate: isoDate,
  proofDocumentId: id,
});
export type LifeEventInput = z.input<typeof lifeEventInput>;

/** A marriage, birth, death or divorce, with its proof, opens a window for the person. */
export async function declareLifeEvent(
  s: ScopedSession,
  raw: LifeEventInput,
): Promise<{ id: string; closesOn: string }> {
  const input = parse(lifeEventInput, raw);
  const personId = await subjectPerson(s, input.personId, p['benefits.enrolment.manage']);
  const today = await orgToday(s.tx, s.actor.orgId);
  if (input.eventDate > today) throw new ValidationError('errors.benefits.eventInFuture');
  const days = await readWindowDays(s);
  const closesOn = addDays(input.eventDate, days.eventWindowDays - 1);
  if (closesOn < today) throw new ValidationError('errors.benefits.eventTooOld');
  await requireProof(s, personId, input.proofDocumentId);
  const [used] = await s.tx
    .select({ id: benefitWindows.id })
    .from(benefitWindows)
    .where(
      and(
        eq(benefitWindows.orgId, s.actor.orgId),
        eq(benefitWindows.proofDocumentId, input.proofDocumentId),
        eq(benefitWindows.reason, 'life_event'),
      ),
    )
    .limit(1);
  if (used) throw new ConflictError('errors.benefits.proofUsed');
  const [row] = await s.tx
    .insert(benefitWindows)
    .values({
      orgId: s.actor.orgId,
      personId,
      reason: 'life_event',
      event: input.event,
      eventDate: input.eventDate,
      opensOn: today,
      closesOn,
      proofDocumentId: input.proofDocumentId,
      createdBy: s.actor.userId,
    })
    // The same proof sent twice at once: the second finds the first one's row.
    .onConflictDoNothing()
    .returning({ id: benefitWindows.id });
  if (!row) throw new ConflictError('errors.benefits.proofUsed');
  // No event, date or closing day here: for a birth they give away a date of birth.
  await s.audit({
    action: 'benefits.window.event',
    entityType: AUDIT.window,
    entityId: row!.id,
    metadata: { personId },
  });
  return { id: row!.id, closesOn };
}

export const hrWindowInput = z.object({
  personId: id,
  policyId: id.nullable(),
  closesOn: isoDate,
  note: z.string().trim().min(5).max(300),
});
export type HrWindowInput = z.input<typeof hrWindowInput>;

/** HR opens a window outside the usual ones, with a reason. */
export async function openWindow(s: ScopedSession, raw: HrWindowInput): Promise<{ id: string }> {
  requirePermission(s, p['benefits.enrolment.manage']);
  const input = parse(hrWindowInput, raw);
  if (!(await visiblePeople(s, [input.personId], p['benefits.enrolment.manage'])).size)
    throw new NotFoundError();
  const today = await orgToday(s.tx, s.actor.orgId);
  if (input.closesOn < today) throw new ValidationError('errors.benefits.closesInPast');
  if (input.policyId) await policyRow(s, input.policyId);
  const [row] = await s.tx
    .insert(benefitWindows)
    .values({
      orgId: s.actor.orgId,
      personId: input.personId,
      policyId: input.policyId,
      reason: 'hr',
      opensOn: today,
      closesOn: input.closesOn,
      note: input.note,
      createdBy: s.actor.userId,
    })
    .returning({ id: benefitWindows.id });
  await s.audit({
    action: 'benefits.window.open',
    entityType: AUDIT.window,
    entityId: row!.id,
    // The reason is kept on the window, not here: free text can say anything about a family.
    metadata: { personId: input.personId, closesOn: input.closesOn },
  });
  return row!;
}

// --------------------------------------------------------------------------------------- enrolment

export const enrolmentInput = z.object({
  policyId: id,
  /** Who besides the employee. */
  dependantIds: z.array(id).max(20),
});
export type EnrolmentInput = z.input<typeof enrolmentInput>;

export interface EnrolmentLine {
  dependantId: string | null;
  fullName: string;
  memberClass: MemberClass;
  dateOfBirth: string | null;
  sumInsuredPaise: bigint;
  premiumPaise: bigint;
  employeePaise: bigint;
}

export interface EnrolmentPreview {
  window: OpenWindow | null;
  effectiveFrom: string;
  lines: EnrolmentLine[];
  problems: { dependantId: string | null; problem: CoverProblem | 'unrated' }[];
  annualPremiumPaise: bigint;
  annualEmployeePaise: bigint;
  /** The share of the first month the deduction would be taken for. */
  monthlyEmployeePaise: bigint;
  previousEmployeePaise: bigint;
  /**
   * Set where the policy is not offered under ESI: what payroll says (not known, or a check that
   * failed, holds the enrolment for HR).
   */
  esi: EsiCheck | null;
}

interface Worked {
  personId: string;
  facts: PersonFacts;
  policy: PolicyRow;
  terms: PolicyTerms;
  today: string;
  preview: EnrolmentPreview;
}

async function openDeduction(s: ScopedSession, personId: string, policyId: string) {
  const [row] = await s.tx
    .select()
    .from(benefitDeductions)
    .where(
      and(
        eq(benefitDeductions.orgId, s.actor.orgId),
        eq(benefitDeductions.personId, personId),
        eq(benefitDeductions.policyId, policyId),
        isNull(benefitDeductions.toDate),
      ),
    );
  return row ?? null;
}

function effectiveDate(
  window: OpenWindow | null,
  policy: PolicyRow,
  facts: PersonFacts,
  today: string,
): string {
  const period = periodOf(policy);
  if (window?.reason === 'joining') return later(facts.joinedOn, period.from);
  if (window?.reason === 'renewal') return period.from;
  if (window?.reason === 'life_event' && window.eventDate)
    return later(later(window.eventDate, period.from), facts.joinedOn);
  return later(later(today, period.from), facts.joinedOn);
}

async function work(
  s: ScopedSession,
  raw: EnrolmentInput,
  purpose: 'preview' | 'submit',
): Promise<Worked> {
  const input = parse(enrolmentInput, raw);
  // Only the person enrols themselves: HR opens windows, it does not choose for anyone.
  requirePermission(s, p['benefits.self.manage']);
  const personId = await ownPersonId(s);
  const today = await orgToday(s.tx, s.actor.orgId);
  const policy = await policyRow(s, input.policyId);
  const facts = await personFacts(s, personId, today);
  if (!facts) throw new ConflictError('errors.benefits.noEmployment');
  const terms = await termsOn(s, policy.id, today);
  const why = eligibility(policy, facts, terms, 'not_covered', today);
  if (why || !terms) throw new ConflictError(`errors.benefits.eligibility.${why ?? 'not_active'}`);
  // A preview says "covered" rather than failing, so the answer it found is kept.
  const esi = policy.excludesEsi
    ? await checkEsi(s, facts, today, { reuseToday: purpose === 'preview' })
    : null;
  const windows = await openWindows(s, facts, policy, await readWindowDays(s), today);
  const window = windows[0] ?? null;
  const effectiveFrom = effectiveDate(window, policy, facts, today);

  const dependants = await listDependants(s, personId);
  const chosen = [...new Set(input.dependantIds)].map((dependantId) => {
    const found = dependants.find((d) => d.id === dependantId);
    if (!found) throw new NotFoundError();
    return found;
  });
  const selected = [
    {
      key: 'self',
      dependantId: null as string | null,
      memberClass: 'self' as MemberClass,
      fullName: facts.fullName,
      dateOfBirth: facts.dateOfBirth,
    },
    ...sortByClass(
      chosen.map((d) => ({
        key: d.id,
        dependantId: d.id as string | null,
        memberClass: d.relationship as MemberClass,
        fullName: d.fullName,
        dateOfBirth: d.dateOfBirth as string | null,
      })),
    ),
  ];
  const priced = quote(selected, terms.rates, facts.gradeId);
  const problems: EnrolmentPreview['problems'] = [
    ...coverProblems(selected, terms.covers, effectiveFrom).map((x) => ({
      dependantId: x.key === 'self' ? null : x.key,
      problem: x.problem,
    })),
    ...priced.unrated.map((key) => ({
      dependantId: key === 'self' ? null : key,
      problem: 'unrated' as const,
    })),
  ];
  const lines = priced.lines.map((line) => {
    const who = selected.find((x) => x.key === line.key)!;
    return {
      dependantId: who.dependantId,
      fullName: who.fullName,
      memberClass: who.memberClass,
      dateOfBirth: who.dateOfBirth,
      sumInsuredPaise: line.rate.sumInsuredPaise,
      premiumPaise: line.rate.premiumPaise,
      employeePaise: line.rate.employeePaise,
    };
  });
  const open = await openDeduction(s, personId, policy.id);
  return {
    personId,
    facts,
    policy,
    terms,
    today,
    preview: {
      window,
      effectiveFrom,
      lines,
      problems,
      annualPremiumPaise: priced.premiumPaise,
      annualEmployeePaise: priced.employeePaise,
      monthlyEmployeePaise: usualShare(
        priced.employeePaise,
        periodOf(policy),
        effectiveFrom,
        terms.version.partMonth as PartMonth,
      ),
      previousEmployeePaise: open?.annualEmployeePaise ?? 0n,
      esi,
    },
  };
}

/** What the person will pay, before they confirm. */
export async function previewEnrolment(
  s: ScopedSession,
  raw: EnrolmentInput,
): Promise<EnrolmentPreview> {
  return (await work(s, raw, 'preview')).preview;
}

export async function submitEnrolment(
  s: ScopedSession,
  raw: EnrolmentInput,
): Promise<{ id: string; approvalRequestId: string }> {
  const { personId, facts, policy, terms, preview } = await work(s, raw, 'submit');
  if (preview.esi === 'covered') throw new ConflictError('errors.benefits.eligibility.esi');
  if (!preview.window) throw new ConflictError('errors.benefits.noWindow');
  if (preview.effectiveFrom > policy.periodTo)
    throw new ConflictError('errors.benefits.eligibility.ended');
  const problem = preview.problems[0];
  if (problem) throw new ValidationError(`errors.benefits.cover.${problem.problem}`);

  const [open] = await s.tx
    .select()
    .from(benefitEnrolments)
    .where(
      and(
        eq(benefitEnrolments.orgId, s.actor.orgId),
        eq(benefitEnrolments.personId, personId),
        eq(benefitEnrolments.policyId, policy.id),
        inArray(benefitEnrolments.status, ['pending', 'sent_back']),
      ),
    )
    .for('update');
  if (open) {
    if (open.status === 'pending') throw new ConflictError('errors.benefits.alreadyWaiting');
    // Sent back: the new enrolment takes its place.
    await withdrawEnrolment(s, open.id);
  }

  const [row] = await s.tx
    .insert(benefitEnrolments)
    .values({
      orgId: s.actor.orgId,
      personId,
      employmentId: facts.employmentId,
      legalEntityId: facts.legalEntityId,
      departmentId: facts.departmentId,
      policyId: policy.id,
      versionId: terms.version.id,
      windowReason: preview.window.reason,
      windowId: preview.window.windowId,
      holdReason:
        preview.esi === 'unknown'
          ? 'esi_unknown'
          : preview.esi === 'failed'
            ? 'esi_check_failed'
            : null,
      effectiveFrom: preview.effectiveFrom,
      annualPremiumPaise: preview.annualPremiumPaise,
      annualEmployeePaise: preview.annualEmployeePaise,
      previousEmployeePaise: preview.previousEmployeePaise,
      createdBy: s.actor.userId,
    })
    .returning({ id: benefitEnrolments.id });
  await s.tx.insert(benefitEnrolmentMembers).values(
    preview.lines.map((line) => ({
      orgId: s.actor.orgId,
      enrolmentId: row!.id,
      personId,
      ...line,
    })),
  );
  await s.audit({
    action: 'benefits.enrolment.submit',
    entityType: AUDIT.enrolment,
    entityId: row!.id,
    after: {
      personId,
      policyId: policy.id,
      annualEmployeePaise: preview.annualEmployeePaise.toString(),
    },
  });
  const request = await submitForApproval(s, {
    entityType: ENROLMENT_ENTITY,
    entityId: row!.id,
    makerId: s.actor.userId!,
    title: `Insurance enrolment: ${facts.fullName}`.slice(0, 200),
    facts: {
      subjectId: personId,
      ...(facts.legalEntityId ? { legalEntityId: facts.legalEntityId } : {}),
      ...(facts.departmentId ? { departmentId: facts.departmentId } : {}),
    },
  });
  return { id: row!.id, approvalRequestId: request.id };
}

async function enrolmentRow(s: ScopedSession, enrolmentId: string) {
  const [row] = await s.tx
    .select()
    .from(benefitEnrolments)
    .where(and(eq(benefitEnrolments.orgId, s.actor.orgId), eq(benefitEnrolments.id, enrolmentId)));
  if (!row) throw new NotFoundError();
  return row;
}

export async function withdrawEnrolment(s: ScopedSession, enrolmentId: string): Promise<void> {
  const row = await enrolmentRow(s, enrolmentId);
  requirePermission(s, p['benefits.self.manage']);
  if (row.personId !== (await findOwnPerson(s))) throw new AccessDeniedError();
  if (row.status !== 'pending' && row.status !== 'sent_back')
    throw new ConflictError('errors.benefits.notWaiting');
  const [request] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, ENROLMENT_ENTITY),
        eq(approvalRequests.entityId, enrolmentId),
      ),
    )
    .orderBy(desc(approvalRequests.createdAt))
    .limit(1);
  if (!request) throw new NotFoundError();
  // The handler sets the enrolment's status (the engine refuses anyone but the maker).
  await withdrawRequest(s, request.id, { comment: null });
}

// ------------------------------------------------------------------------------------ ending cover

export const endCoverInput = z.object({
  personId: id,
  policyId: id,
  /** The first day without cover. */
  from: isoDate,
});
export type EndCoverInput = z.input<typeof endCoverInput>;

/**
 * Cover is never ended inside a month already charged for (nothing refunds a deduction), or before
 * the admission of a claim that still stands.
 */
async function refuseEndTooEarly(
  s: ScopedSession,
  personId: string,
  policyId: string,
  from: string,
): Promise<void> {
  const [billed] = await s.tx
    .select({ month: benefitPremiumRecoveries.month })
    .from(benefitPremiumRecoveries)
    .where(
      and(
        eq(benefitPremiumRecoveries.orgId, s.actor.orgId),
        eq(benefitPremiumRecoveries.personId, personId),
        eq(benefitPremiumRecoveries.policyId, policyId),
      ),
    )
    .orderBy(desc(benefitPremiumRecoveries.month))
    .limit(1);
  if (billed && from <= monthEnd(billed.month))
    throw new ValidationError('errors.benefits.endDateBilled');
  const [claim] = await s.tx
    .select({ id: benefitClaims.id })
    .from(benefitClaims)
    .where(
      and(
        eq(benefitClaims.orgId, s.actor.orgId),
        eq(benefitClaims.personId, personId),
        eq(benefitClaims.policyId, policyId),
        gte(benefitClaims.admittedOn, from),
        notInArray(benefitClaims.status, ['withdrawn', 'rejected']),
      ),
    )
    .limit(1);
  if (claim) throw new ValidationError('errors.benefits.endDateClaim');
}

/**
 * HR proposes to end a person's cover on a policy (for example when ESI now covers them). It changes
 * what payroll takes, so a second person approves it; nothing ends before that.
 */
export async function proposeEndOfCover(
  s: ScopedSession,
  raw: EndCoverInput,
): Promise<{ id: string; approvalRequestId: string }> {
  requirePermission(s, p['benefits.enrolment.manage']);
  const input = parse(endCoverInput, raw);
  if (!(await visiblePeople(s, [input.personId], p['benefits.enrolment.manage'])).size)
    throw new NotFoundError();
  const today = await orgToday(s.tx, s.actor.orgId);
  const facts = await personFacts(s, input.personId, today);
  if (!facts) throw new ConflictError('errors.benefits.noEmployment');
  const policy = await policyRow(s, input.policyId);
  const open = await openDeduction(s, input.personId, policy.id);
  if (!open) throw new ConflictError('errors.benefits.notCovered');
  if (policy.excludesEsi) await checkEsi(s, facts, today);
  if (input.from < policy.periodFrom || input.from > policy.periodTo)
    throw new ValidationError('errors.benefits.endDate');
  await refuseEndTooEarly(s, input.personId, policy.id, input.from);
  const terms = await termsOn(s, policy.id, today);
  const [waiting] = await s.tx
    .select({ id: benefitEnrolments.id })
    .from(benefitEnrolments)
    .where(
      and(
        eq(benefitEnrolments.orgId, s.actor.orgId),
        eq(benefitEnrolments.personId, input.personId),
        eq(benefitEnrolments.policyId, policy.id),
        inArray(benefitEnrolments.status, ['pending', 'sent_back']),
      ),
    );
  if (waiting) throw new ConflictError('errors.benefits.alreadyWaiting');
  const [row] = await s.tx
    .insert(benefitEnrolments)
    .values({
      orgId: s.actor.orgId,
      personId: input.personId,
      employmentId: facts.employmentId,
      legalEntityId: facts.legalEntityId,
      departmentId: facts.departmentId,
      policyId: policy.id,
      versionId: terms!.version.id,
      windowReason: 'hr',
      effectiveFrom: input.from,
      annualPremiumPaise: 0n,
      annualEmployeePaise: 0n,
      previousEmployeePaise: open.annualEmployeePaise,
      createdBy: s.actor.userId,
    })
    .returning({ id: benefitEnrolments.id });
  await s.audit({
    action: 'benefits.enrolment.end_cover',
    entityType: AUDIT.enrolment,
    entityId: row!.id,
    after: { personId: input.personId, policyId: policy.id },
  });
  const request = await submitForApproval(s, {
    entityType: ENROLMENT_ENTITY,
    entityId: row!.id,
    makerId: s.actor.userId!,
    title: `Insurance cover to end: ${facts.fullName}`.slice(0, 200),
    facts: {
      subjectId: input.personId,
      ...(facts.legalEntityId ? { legalEntityId: facts.legalEntityId } : {}),
      ...(facts.departmentId ? { departmentId: facts.departmentId } : {}),
    },
  });
  return { id: row!.id, approvalRequestId: request.id };
}

// ------------------------------------------------------------------------------------------- reads

export interface EnrolmentRow {
  id: string;
  personId: string;
  fullName: string;
  employeeCode: string | null;
  policyId: string;
  policyName: string;
  status: EnrolmentStatus;
  windowReason: WindowReason;
  effectiveFrom: string;
  annualEmployeePaise: bigint;
  previousEmployeePaise: bigint;
  members: number;
  holdReason: HoldReason | null;
  /** Set where the record asks to write off a leaver's unpaid share. */
  writeOffPaise: bigint | null;
}

async function listRows(s: ScopedSession, where: ReturnType<typeof and>): Promise<EnrolmentRow[]> {
  const rows = await s.tx
    .select({
      e: benefitEnrolments,
      policyName: benefitPolicies.name,
      members: sql<number>`(select count(*)::int from ${benefitEnrolmentMembers} m
        where m.enrolment_id = ${benefitEnrolments}.id)`,
    })
    .from(benefitEnrolments)
    .innerJoin(benefitPolicies, eq(benefitPolicies.id, benefitEnrolments.policyId))
    .where(where)
    .orderBy(desc(benefitEnrolments.createdAt))
    .limit(500);
  const names = await personNames(
    s,
    rows.map((r) => r.e.personId),
  );
  return rows.map(({ e, policyName, members }) => ({
    id: e.id,
    personId: e.personId,
    fullName: names.get(e.personId)?.fullName ?? '',
    employeeCode: names.get(e.personId)?.employeeCode ?? null,
    policyId: e.policyId,
    policyName,
    status: e.status,
    windowReason: e.windowReason as WindowReason,
    effectiveFrom: e.effectiveFrom,
    annualEmployeePaise: e.annualEmployeePaise,
    previousEmployeePaise: e.previousEmployeePaise,
    members,
    holdReason: e.holdReason as HoldReason | null,
    writeOffPaise: e.writeOffPaise,
  }));
}

export async function listEnrolments(
  s: ScopedSession,
  filter: { waiting?: boolean } = {},
): Promise<EnrolmentRow[]> {
  requirePermission(s, p['benefits.enrolment.read']);
  const rows = await listRows(
    s,
    and(
      eq(benefitEnrolments.orgId, s.actor.orgId),
      filter.waiting ? inArray(benefitEnrolments.status, ['pending', 'sent_back']) : undefined,
    ),
  );
  const visible = await visiblePeople(
    s,
    rows.map((r) => r.personId),
    p['benefits.enrolment.read'],
  );
  return rows.filter((r) => visible.has(r.personId));
}

export interface EnrolmentDetail extends EnrolmentRow {
  lines: (EnrolmentLine & { proofDocumentId: string | null })[];
  annualPremiumPaise: bigint;
  eventProofDocumentId: string | null;
  /** The life event behind the window and the day it happened (what the proof has to show). */
  lifeEvent: { event: LifeEvent; date: string } | null;
  windowNote: string | null;
  approvalRequestId: string | null;
  own: boolean;
}

export async function getEnrolment(
  s: ScopedSession,
  enrolmentId: string,
): Promise<EnrolmentDetail> {
  const found = await enrolmentRow(s, enrolmentId);
  const mine = await findOwnPerson(s);
  const own = mine === found.personId;
  if (!own || !hasPermission(s.actor, p['benefits.self.manage'])) {
    requirePermission(s, p['benefits.enrolment.read']);
    if (!(await visiblePeople(s, [found.personId], p['benefits.enrolment.read'])).size)
      throw new NotFoundError();
  }
  const [row] = await listRows(
    s,
    and(eq(benefitEnrolments.orgId, s.actor.orgId), eq(benefitEnrolments.id, enrolmentId)),
  );
  const lines = await s.tx
    .select({ line: benefitEnrolmentMembers, proof: benefitDependants.proofDocumentId })
    .from(benefitEnrolmentMembers)
    .leftJoin(benefitDependants, eq(benefitDependants.id, benefitEnrolmentMembers.dependantId))
    .where(eq(benefitEnrolmentMembers.enrolmentId, enrolmentId));
  const [window] = found.windowId
    ? await s.tx.select().from(benefitWindows).where(eq(benefitWindows.id, found.windowId))
    : [];
  const [request] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, ENROLMENT_ENTITY),
        eq(approvalRequests.entityId, enrolmentId),
      ),
    )
    .orderBy(desc(approvalRequests.createdAt))
    .limit(1);
  return {
    ...row!,
    annualPremiumPaise: found.annualPremiumPaise,
    lines: sortByClass(
      lines.map(({ line, proof }) => ({
        dependantId: line.dependantId,
        fullName: line.fullName,
        memberClass: line.memberClass,
        dateOfBirth: line.dateOfBirth,
        sumInsuredPaise: line.sumInsuredPaise,
        premiumPaise: line.premiumPaise,
        employeePaise: line.employeePaise,
        proofDocumentId: proof,
      })),
    ),
    eventProofDocumentId: window?.proofDocumentId ?? null,
    lifeEvent:
      window?.event && window.eventDate
        ? { event: window.event as LifeEvent, date: window.eventDate }
        : null,
    windowNote: window?.note ?? null,
    approvalRequestId: request?.id ?? null,
    own,
  };
}

// ---------------------------------------------------------------------------------------- approval

async function lockEnrolment({ trusted, request }: ApprovalOutcomeContext) {
  const [row] = await trusted.tx
    .select()
    .from(benefitEnrolments)
    .where(
      and(eq(benefitEnrolments.orgId, request.orgId), eq(benefitEnrolments.id, request.entityId)),
    )
    .for('update');
  if (!row) throw new NotFoundError();
  return row;
}

/**
 * The approval (or its outcome) is carried out whatever the approver may otherwise read: the database
 * lets this one person's rows through for the rest of the transaction.
 */
async function actFor(s: ScopedSession, personId: string): Promise<void> {
  await s.tx.execute(sql`select set_config('solarhr.benefits_apply', ${personId}, true)`);
}
const actDone = (s: ScopedSession) =>
  s.tx.execute(sql`select set_config('solarhr.benefits_apply', '', true)`);

const newMemberNumber = () => `M-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

export async function onEnrolmentApproved(context: ApprovalOutcomeContext): Promise<void> {
  const { session, trusted, request } = context;
  const userId = session.actor.userId;
  await actFor(trusted, String(request.subjectId));
  const row = await lockEnrolment(context);
  if (row.status !== 'pending') throw new ConflictError('errors.benefits.notWaiting');
  if (row.writeOffPaise !== null) {
    await trusted.tx
      .update(benefitEnrolments)
      .set({ status: 'approved', decidedAt: new Date(), decidedBy: userId, updatedBy: userId })
      .where(eq(benefitEnrolments.id, row.id));
    await applyWriteOff(trusted, { ...row, writeOffPaise: row.writeOffPaise });
    await session.audit({
      action: 'benefits.premium.write_off',
      entityType: AUDIT.enrolment,
      entityId: row.id,
      after: { personId: row.personId, amountPaise: row.writeOffPaise.toString() },
    });
    await actDone(trusted);
    return;
  }
  const today = await orgToday(trusted.tx, request.orgId);
  const facts = await personFacts(trusted, row.personId, today);
  if (!facts || facts.employmentId !== row.employmentId)
    throw new ConflictError('errors.benefits.noEmployment');

  await trusted.tx
    .update(benefitEnrolments)
    .set({ status: 'approved', decidedAt: new Date(), decidedBy: userId, updatedBy: userId })
    .where(eq(benefitEnrolments.id, row.id));

  const policy = await policyRow(trusted, row.policyId);
  if (policy.status !== 'active' && row.annualPremiumPaise > 0n)
    throw new ConflictError('errors.benefits.policyNotActive');
  // Known to be under ESI now: the policy is not for them. Not known: HR has decided. A check that
  // could not be made is neither, and nothing is approved on it.
  if (policy.excludesEsi && row.annualPremiumPaise > 0n) {
    const esi = await checkEsi(trusted, facts, today, { asker: session });
    if (esi === 'covered') throw new ConflictError('errors.benefits.eligibility.esi');
    if (esi === 'failed') throw new ConflictError('errors.benefits.esiCheckFailed');
  }
  const [version] = await trusted.tx
    .select()
    .from(benefitPolicyVersions)
    .where(eq(benefitPolicyVersions.id, row.versionId));
  const wanted = await trusted.tx
    .select()
    .from(benefitEnrolmentMembers)
    .where(eq(benefitEnrolmentMembers.enrolmentId, row.id));
  // A run may have billed another month since this was asked.
  if (wanted.length === 0) {
    await lockPremiums(trusted, row.personId);
    await refuseEndTooEarly(trusted, row.personId, row.policyId, row.effectiveFrom);
  }
  const found = await trusted.tx
    .select({ m: benefitMembers, employmentId: benefitEnrolments.employmentId })
    .from(benefitMembers)
    .innerJoin(benefitEnrolments, eq(benefitEnrolments.id, benefitMembers.addedByEnrolmentId))
    .where(
      and(
        eq(benefitMembers.orgId, request.orgId),
        eq(benefitMembers.policyId, row.policyId),
        eq(benefitMembers.personId, row.personId),
      ),
    )
    .orderBy(asc(benefitMembers.coverFrom), asc(benefitMembers.createdAt))
    .for('update', { of: benefitMembers });
  const history = found.map((x) => x.m);
  // Cover left open by an employment that ended (a rehire since) ends where that one did.
  const chains = await employmentChains(trusted, [row.personId]);
  const stale = new Set<string>();
  for (const { m, employmentId } of found) {
    const chain = chains.get(employmentId);
    if (m.coverTo !== null || !chain?.endsOn || chain.ids.has(row.employmentId)) continue;
    stale.add(m.id);
    await trusted.tx
      .update(benefitMembers)
      .set({ coverTo: chain.endsOn > m.coverFrom ? chain.endsOn : m.coverFrom, updatedBy: userId })
      .where(eq(benefitMembers.id, m.id));
  }
  const keyOf = (x: { dependantId: string | null }) => x.dependantId ?? 'self';
  const current = new Map(
    history.filter((m) => m.coverTo === null && !stale.has(m.id)).map((m) => [keyOf(m), m]),
  );
  const lastNumber = new Map(history.map((m) => [keyOf(m), m.memberNumber]));
  const end = (m: (typeof history)[number]) => {
    // Never covered when the change starts on or before the day this cover began.
    const before = addDays(row.effectiveFrom, -1);
    const floor = addDays(m.coverFrom, -1);
    return trusted.tx
      .update(benefitMembers)
      .set({
        coverTo: before > floor ? before : floor,
        endedByEnrolmentId: row.id,
        updatedBy: userId,
      })
      .where(eq(benefitMembers.id, m.id));
  };
  const keep = new Set<string>();
  for (const line of wanted) {
    const key = keyOf(line);
    keep.add(key);
    const held = current.get(key);
    if (
      held &&
      held.sumInsuredPaise === line.sumInsuredPaise &&
      held.memberClass === line.memberClass
    )
      continue;
    if (held) await end(held);
    await trusted.tx.insert(benefitMembers).values({
      orgId: request.orgId,
      policyId: row.policyId,
      personId: row.personId,
      dependantId: line.dependantId,
      memberClass: line.memberClass,
      memberNumber: lastNumber.get(key) ?? newMemberNumber(),
      fullName: line.fullName,
      dateOfBirth: line.dateOfBirth,
      sumInsuredPaise: line.sumInsuredPaise,
      coverFrom: row.effectiveFrom,
      addedByEnrolmentId: row.id,
      createdBy: userId,
    });
  }
  for (const [key, member] of current) if (!keep.has(key)) await end(member);

  // The deduction: from the cover date, or from the month of approval where the policy says so.
  const fromDate =
    version!.deductionStart === 'approval_month'
      ? later(row.effectiveFrom, monthStart(today))
      : row.effectiveFrom;
  // Every row still running on or after that date stops the day before it (an earlier change may
  // have closed a row later than this one now starts).
  const running = await trusted.tx
    .select()
    .from(benefitDeductions)
    .where(
      and(
        eq(benefitDeductions.orgId, request.orgId),
        eq(benefitDeductions.personId, row.personId),
        eq(benefitDeductions.policyId, row.policyId),
        or(isNull(benefitDeductions.toDate), gte(benefitDeductions.toDate, fromDate)),
      ),
    )
    .for('update');
  for (const old of running) {
    const last = addDays(fromDate, -1);
    const floor = addDays(old.fromDate, -1);
    await trusted.tx
      .update(benefitDeductions)
      .set({ toDate: last > floor ? last : floor, updatedBy: userId })
      .where(eq(benefitDeductions.id, old.id));
  }
  // The part-month rule is the policy's from its first deduction: under two rules the months of
  // the period would no longer add up to the share.
  const [first] = await trusted.tx
    .select({ partMonth: benefitDeductions.partMonth })
    .from(benefitDeductions)
    .where(
      and(eq(benefitDeductions.orgId, request.orgId), eq(benefitDeductions.policyId, row.policyId)),
    )
    .orderBy(asc(benefitDeductions.createdAt))
    .limit(1);
  // Ending cover altogether only closes rows: a new one at nothing would waive the month it ends in.
  if (wanted.length === 0) {
    // A review of ESI cover is decided only by ending the last cover it is about.
    const [left] = await trusted.tx
      .select({ id: benefitDeductions.id })
      .from(benefitDeductions)
      .innerJoin(benefitPolicies, eq(benefitPolicies.id, benefitDeductions.policyId))
      .where(
        and(
          eq(benefitDeductions.orgId, request.orgId),
          eq(benefitDeductions.personId, row.personId),
          isNull(benefitDeductions.toDate),
          eq(benefitPolicies.excludesEsi, true),
        ),
      )
      .limit(1);
    if (!left)
      await trusted.tx
        .update(benefitEsiCover)
        .set({ changedOn: null, decidedBy: userId, decidedAt: new Date() })
        .where(
          and(eq(benefitEsiCover.orgId, request.orgId), eq(benefitEsiCover.personId, row.personId)),
        );
  } else
    await trusted.tx.insert(benefitDeductions).values({
      orgId: request.orgId,
      personId: row.personId,
      employmentId: row.employmentId,
      policyId: row.policyId,
      enrolmentId: row.id,
      kind: policy.kind,
      annualEmployeePaise: row.annualEmployeePaise,
      periodFrom: policy.periodFrom,
      periodTo: policy.periodTo,
      fromDate,
      approvedOn: today,
      deductionStart: version!.deductionStart,
      partMonth: first?.partMonth ?? version!.partMonth,
      unpaidLeave: version!.unpaidLeave,
      exitCover: version!.exitCover,
      createdBy: userId,
    });
  await session.audit({
    action: 'benefits.enrolment.approve',
    entityType: AUDIT.enrolment,
    entityId: row.id,
    before: { annualEmployeePaise: row.previousEmployeePaise.toString() },
    after: {
      personId: row.personId,
      annualEmployeePaise: row.annualEmployeePaise.toString(),
    },
  });
  await actDone(trusted);
}

async function settle(context: ApprovalOutcomeContext, status: EnrolmentStatus): Promise<void> {
  const { session, trusted, request } = context;
  await actFor(trusted, String(request.subjectId));
  const row = await lockEnrolment(context);
  if (row.status !== 'pending' && row.status !== 'sent_back')
    throw new ConflictError('errors.benefits.notWaiting');
  await trusted.tx
    .update(benefitEnrolments)
    .set({
      status,
      ...(status === 'sent_back' ? {} : { decidedAt: new Date(), decidedBy: session.actor.userId }),
      updatedBy: session.actor.userId,
    })
    .where(eq(benefitEnrolments.id, row.id));
  await session.audit({
    action: `benefits.enrolment.${status}`,
    entityType: AUDIT.enrolment,
    entityId: row.id,
  });
  await actDone(trusted);
}

export const onEnrolmentRejected = (c: ApprovalOutcomeContext) => settle(c, 'rejected');
export const onEnrolmentWithdrawn = (c: ApprovalOutcomeContext) => settle(c, 'withdrawn');
export const onEnrolmentSentBack = (c: ApprovalOutcomeContext) => settle(c, 'sent_back');
