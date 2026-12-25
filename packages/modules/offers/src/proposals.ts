import { z } from 'zod';
import { eq } from '@solarhr/db/orm';
import {
  offers,
  offerSettings,
  offerVersions,
  salaryStructures,
  salaryStructureVersions,
  type OfferChange,
} from '@solarhr/db';
import {
  ConflictError,
  getFieldCipher,
  hasPermission,
  NotFoundError,
  sealSensitive,
  submitForApproval,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import {
  AUDIT,
  CURRENT_PAY_PURPOSE,
  OFFER_APPROVAL,
  PAY_PURPOSE,
  offersPermissions as p,
} from './permissions';
import {
  hasApprovedHire,
  listLocations,
  loadApplication,
  loadSeat,
  locationById,
  requirePermission,
  requireStaff,
  sessionToday,
  type ApplicationFacts,
  type LocationOption,
  type SeatFacts,
} from './context';
import {
  changeBasisPoints,
  comparePeers,
  evaluateProposal,
  sealBreakdown,
  structureFor,
  toStored,
  type Evaluation,
  type PeerComparison,
  type StructureUse,
  type WageProblem,
} from './compute';
import {
  buildLetterSource,
  figureFacts,
  hashSource,
  openWording,
  sealSource,
  versionFigures,
} from './source';
import {
  addDays,
  diffVersions,
  EDITABLE_STATES,
  exceptionFlags,
  isIsoDate,
  nextState,
  submitProblems,
  type OfferState,
  type RangeState,
  type SubmitProblem,
  type VersionContent,
} from './state';
import {
  addEvent,
  currentVersion,
  loadOfferByApplication,
  openPay,
  versionsOf,
  type OfferRow,
  type VersionRow,
} from './views';

/*
 * The salary proposal (OFR-01, OFR-02). HR builds it for an application in the offer stage whose
 * hire decision is approved. Saving checks it against the seat's grade, band and the requisition's
 * budget and runs the wage rule; submitting freezes the version and sends it to approval. A proposal
 * that fails the wage rule can never be submitted; one outside the band or the budget goes only as a
 * marked exception with a reason. Pay lives only as sealed envelopes.
 */

export class OfferSubmitError extends ValidationError {
  constructor(
    readonly problems: SubmitProblem[],
    readonly wage: WageProblem[] = [],
  ) {
    super(problems.includes('wage_rule') ? 'errors.offers.wageRule' : 'errors.offers.cannotSubmit');
  }
}

const paise = z.string().regex(/^\d{1,15}$/);

export const proposalInput = z.strictObject({
  /** Annual pay in paise, as text (the transport never carries bigint). */
  annualPay: paise,
  /** The candidate's stated current annual pay in paise, as text; optional. */
  currentPay: paise.nullish(),
  joiningDate: z.string(),
  /** Defaults to today plus the organisation's validity days. */
  validUntil: z.string().nullish(),
  locationId: z.uuid().nullish(),
  exceptionReason: z.string().trim().max(300).nullish(),
});
export type ProposalInput = z.input<typeof proposalInput>;

export function parseInput(raw: ProposalInput) {
  const parsed = proposalInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.offers.invalidProposal');
  const input = parsed.data;
  if (!isIsoDate(input.joiningDate)) throw new ValidationError('errors.offers.badDate');
  if (input.validUntil && !isIsoDate(input.validUntil))
    throw new ValidationError('errors.offers.badDate');
  const annual = BigInt(input.annualPay);
  if (annual <= 0n) throw new ValidationError('errors.offers.badAmount');
  const current = input.currentPay ? BigInt(input.currentPay) : null;
  if (current !== null && current <= 0n) throw new ValidationError('errors.offers.badAmount');
  return { input, annual, current };
}

export async function getSettings(s: ScopedSession): Promise<{
  validityDays: number;
  maxValidityDays: number | null;
  reminderDays: number[];
} | null> {
  const [row] = await s.tx
    .select()
    .from(offerSettings)
    .where(eq(offerSettings.orgId, s.actor.orgId));
  return row
    ? {
        validityDays: row.validityDays,
        maxValidityDays: row.maxValidityDays,
        reminderDays: [...row.reminderDays],
      }
    : null;
}

// ----------------------------------------------------------------------------------- workspace

export interface Eligibility {
  ok: boolean;
  reasons: ('not_in_offer_stage' | 'no_approved_decision')[];
  /** The candidate has no account yet, so the offer can be built and approved but not sent. */
  noAccount: boolean;
}

export interface Workspace {
  today: string;
  application: {
    id: string;
    number: string;
    candidateName: string;
    openingTitle: string;
    stageName: string;
    stageKind: string;
  };
  eligibility: Eligibility;
  seat: {
    code: string;
    title: string;
    department: string;
    gradeCode: string;
    gradeLabel: string;
    gradeRank: number;
  };
  budget: { minPaise: string; maxPaise: string };
  locations: LocationOption[];
  defaults: { joiningDate: string; validUntil: string | null; locationId: string | null };
  structure: { code: string; name: string; versionNo: number } | null;
  canCompare: boolean;
  /** The longest an offer may be given, in days from today; null when the company set none. */
  maxValidityDays: number | null;
}

async function eligibilityOf(s: ScopedSession, app: ApplicationFacts): Promise<Eligibility> {
  const reasons: Eligibility['reasons'] = [];
  if (app.stageKind !== 'offer') reasons.push('not_in_offer_stage');
  if (!(await hasApprovedHire(s.tx, s.actor.orgId, app.applicationId)))
    reasons.push('no_approved_decision');
  return { ok: reasons.length === 0, reasons, noAccount: !app.candidateUserId };
}

/** What the builder needs to open: the application, the seat, the budget, the choices and the defaults. */
export async function getWorkspace(s: ScopedSession, applicationId: string): Promise<Workspace> {
  requirePermission(s, p['offers.offer.read']);
  const app = await loadApplication(s, applicationId, p['offers.offer.read']);
  const today = await sessionToday(s);
  const settings = await getSettings(s);
  const latestJoin = app.targetJoinDate >= today ? app.targetJoinDate : addDays(today, 30);
  const seat = await loadSeat(s.tx, s.actor.orgId, app.positionId, latestJoin);
  const structure = await structureFor(s, seat, latestJoin);
  return {
    today,
    application: {
      id: app.applicationId,
      number: app.applicationNumber,
      candidateName: app.candidateName,
      openingTitle: app.openingTitle,
      stageName: app.stageName,
      stageKind: app.stageKind,
    },
    eligibility: await eligibilityOf(s, app),
    seat: {
      code: seat.positionCode,
      title: seat.title,
      department: seat.departmentName,
      gradeCode: seat.gradeCode,
      gradeLabel: seat.gradeLabel,
      gradeRank: seat.gradeRank,
    },
    budget: {
      minPaise: app.budget.minPaise.toString(),
      maxPaise: app.budget.maxPaise.toString(),
    },
    locations: await listLocations(s.tx, s.actor.orgId, app.legalEntityId ?? seat.legalEntityId),
    defaults: {
      joiningDate: latestJoin,
      validUntil: settings ? addDays(today, settings.validityDays) : null,
      locationId: app.requisitionLocationId ?? app.openingLocationId ?? seat.locationId,
    },
    structure: structure
      ? { code: structure.code, name: structure.name, versionNo: structure.versionNo }
      : null,
    canCompare: hasPermission(s.actor, 'compensation.pay.read'),
    maxValidityDays: settings?.maxValidityDays ?? null,
  };
}

// ------------------------------------------------------------------------------------ evaluate

export interface EvaluationView {
  structure: { code: string; name: string; versionNo: number } | null;
  workState: string | null;
  location: LocationOption | null;
  breakdown: {
    regime: string | null;
    lines: {
      code: string;
      label: string;
      section: string;
      effect: 'earning' | 'deduction' | 'employer';
      amount: string;
    }[];
    totals: { gross: string; deductions: string; net: string; employer: string; cost: string };
    blocked: boolean;
    issues: { code: string; severity: 'warning' | 'blocking' }[];
  } | null;
  band: { minPaise: string; maxPaise: string } | null;
  bandPlace: { state: RangeState; basisPoints: number } | null;
  budget: { minPaise: string; maxPaise: string } | null;
  budgetState: RangeState;
  flags: { bandException: boolean; budgetException: boolean };
  wage: { ok: boolean; problems: WageProblem[]; regime: string | null };
  terms: { probationMonths: number | null; noticeDays: number | null };
  problems: SubmitProblem[];
  /** Only with `compensation.pay.read`: counts per fifth of the band among people already in the grade. */
  peers: PeerComparison | null;
  /** Change from the stated current pay, in basis points. */
  changeBasisPoints: number | null;
}

function toView(
  e: Evaluation,
  problems: SubmitProblem[],
  peers: PeerComparison | null,
  change: number | null,
): EvaluationView {
  return {
    structure: e.structure
      ? { code: e.structure.code, name: e.structure.name, versionNo: e.structure.versionNo }
      : null,
    workState: e.workState,
    location: e.location,
    breakdown: e.breakdown
      ? {
          regime: e.breakdown.regime,
          lines: toStored(e.breakdown).lines,
          totals: e.breakdown.totals,
          blocked: e.breakdown.status === 'blocked',
          issues: toStored(e.breakdown).issues,
        }
      : null,
    band: e.band
      ? { minPaise: e.band.minPaise.toString(), maxPaise: e.band.maxPaise.toString() }
      : null,
    bandPlace: e.bandPlace
      ? { state: e.bandPlace.state, basisPoints: e.bandPlace.basisPoints }
      : null,
    budget: e.budget
      ? { minPaise: e.budget.minPaise.toString(), maxPaise: e.budget.maxPaise.toString() }
      : null,
    budgetState: e.budgetState,
    flags: e.flags,
    wage: e.wage,
    terms: e.terms,
    problems,
    peers,
    changeBasisPoints: change,
  };
}

async function evaluateFor(
  s: ScopedSession,
  app: ApplicationFacts,
  raw: ProposalInput,
  today: string,
  options: { structure?: StructureUse | null } = {},
) {
  const { input, annual, current } = parseInput(raw);
  const seat = await loadSeat(s.tx, s.actor.orgId, app.positionId, input.joiningDate);
  const evaluation = await evaluateProposal(s, {
    application: app,
    seat,
    annualPayPaise: annual,
    joiningDate: input.joiningDate,
    locationId: input.locationId ?? null,
    ...(options.structure !== undefined ? { structure: options.structure } : {}),
  });
  const settings = await getSettings(s);
  const validUntil =
    input.validUntil ?? (settings ? addDays(today, settings.validityDays) : input.joiningDate);
  const problems = submitProblems({
    wageOk: evaluation.wage.ok,
    hasStructure: evaluation.structure !== null,
    hasLocation: Boolean(input.locationId),
    flags: evaluation.flags,
    reason: input.exceptionReason,
    joiningDate: input.joiningDate,
    validUntil,
    today,
    maxValidityDays: settings?.maxValidityDays,
  });
  return { input, annual, current, seat, evaluation, validUntil, problems };
}

/**
 * Live check while the proposal is being typed: the breakdown from the payroll engine, the place in
 * the band and the budget, the wage rule and the comparison. The caller typed the figures, so they
 * are returned to them; nothing is stored or logged.
 */
export async function evaluateDraft(
  s: ScopedSession,
  applicationId: string,
  raw: ProposalInput,
): Promise<EvaluationView> {
  requireStaff(s);
  requirePermission(s, p['offers.offer.manage']);
  const app = await loadApplication(s, applicationId, p['offers.offer.manage']);
  const today = await sessionToday(s);
  const checked = await evaluateFor(s, app, raw, today);
  const { evaluation, annual, current } = checked;
  const problems = [...checked.problems];
  // A draft's rewording is checked against what is being typed, not only what was saved.
  const offer = await loadOfferByApplication(s, applicationId, p['offers.offer.manage']);
  const draft = offer ? await currentVersion(s, offer) : null;
  if (draft?.wordingEnc && evaluation.breakdown) {
    const figures = await versionFigures(
      s,
      draft,
      figureFacts({
        annualPayPaise: annual,
        breakdown: toStored(evaluation.breakdown),
        joiningDate: checked.input.joiningDate,
        validUntil: checked.validUntil,
        probationMonths: evaluation.terms.probationMonths,
        noticeDays: evaluation.terms.noticeDays,
      }),
    );
    if (figures.some((f) => f.verdict === 'refused')) problems.push('wording_figures');
  }
  const peers = hasPermission(s.actor, 'compensation.pay.read')
    ? await comparePeers(s, evaluation.seat.gradeCode, evaluation.bandPlace)
    : null;
  return toView(evaluation, problems, peers, changeBasisPoints(current, annual));
}

// ----------------------------------------------------------------------------------- save draft

const sealPay = async (orgId: string, value: bigint, purpose: string) =>
  (
    await sealSensitive(getFieldCipher(), {
      orgId,
      kind: 'salary',
      purpose,
      value: value.toString(),
    })
  ).enc;

async function contentOf(orgId: string, v: VersionRow): Promise<VersionContent> {
  return {
    annualPayPaise: await openPay(orgId, v.annualPayEnc),
    currentPayPaise: v.currentPayEnc
      ? await openPay(orgId, v.currentPayEnc, CURRENT_PAY_PURPOSE)
      : null,
    structureVersionId: v.structureVersionId,
    joiningDate: v.joiningDate,
    validUntil: v.validUntil,
    locationId: v.locationId,
    bandException: v.bandException,
    budgetException: v.budgetException,
    wording: await openWording(orgId, v.wordingEnc),
  };
}

async function changesBetween(
  s: ScopedSession,
  previous: VersionRow | undefined,
  next: VersionContent,
): Promise<OfferChange[]> {
  if (!previous) return [];
  const orgId = s.actor.orgId;
  const structures = new Map<string, string>();
  for (const id of new Set([previous.structureVersionId, next.structureVersionId])) {
    const [row] = await s.tx
      .select({ code: salaryStructures.code, versionNo: salaryStructureVersions.versionNo })
      .from(salaryStructureVersions)
      .innerJoin(salaryStructures, eq(salaryStructures.id, salaryStructureVersions.structureId))
      .where(eq(salaryStructureVersions.id, id));
    structures.set(id, row ? `${row.code} v${row.versionNo}` : '');
  }
  const names = new Map<string, string>();
  for (const id of new Set([previous.locationId, next.locationId])) {
    if (!id) continue;
    names.set(id, (await locationById(s.tx, orgId, id))?.name ?? '');
  }
  return diffVersions(await contentOf(orgId, previous), next, {
    location: (id) => (id ? (names.get(id) ?? null) : null),
    structure: (id) => structures.get(id) ?? '',
  });
}

export interface SavedProposal {
  offerId: string;
  versionId: string;
  versionNo: number;
  /** A new version was started (the one before it was already submitted). */
  newVersion: boolean;
  problems: SubmitProblem[];
}

/**
 * Saves the proposal. A new application gets its offer; a draft version is changed in place; when
 * the last version was already submitted (sent back, rejected, revision asked for, expired) the save
 * starts a new version and the old one stays as it was.
 */
export async function saveProposal(
  s: ScopedSession,
  applicationId: string,
  raw: ProposalInput,
): Promise<SavedProposal> {
  const userId = requireStaff(s);
  requirePermission(s, p['offers.offer.manage']);
  const app = await loadApplication(s, applicationId, p['offers.offer.manage']);
  const eligibility = await eligibilityOf(s, app);
  if (!eligibility.ok) throw new ConflictError('errors.offers.notEligible');
  const today = await sessionToday(s);
  const orgId = s.actor.orgId;

  const existing = await loadOfferByApplication(s, applicationId, p['offers.offer.manage'], {
    lock: true,
  });
  if (existing && !EDITABLE_STATES.includes(existing.state as OfferState)) {
    throw new ConflictError('errors.offers.notEditable');
  }
  const checked = await evaluateFor(s, app, raw, today);
  const { input, annual, current, seat, evaluation } = checked;
  if (!evaluation.structure || !evaluation.breakdown)
    throw new ValidationError('errors.offers.noStructure');

  const values = {
    structureVersionId: evaluation.structure.versionId,
    annualPayEnc: await sealPay(orgId, annual, PAY_PURPOSE),
    currentPayEnc: current === null ? null : await sealPay(orgId, current, CURRENT_PAY_PURPOSE),
    breakdownEnc: await sealBreakdown(orgId, toStored(evaluation.breakdown)),
    joiningDate: input.joiningDate,
    validUntil: checked.validUntil,
    locationId: input.locationId ?? null,
    workState: evaluation.workState,
    probationMonths: evaluation.terms.probationMonths,
    noticeDays: evaluation.terms.noticeDays,
    bandState: evaluation.bandState,
    budgetState: evaluation.budgetState,
    bandException: evaluation.flags.bandException,
    budgetException: evaluation.flags.budgetException,
    exceptionReason:
      evaluation.flags.bandException || evaluation.flags.budgetException
        ? input.exceptionReason?.trim() || null
        : null,
    wageOk: evaluation.wage.ok,
  };
  const nextContent: VersionContent = {
    annualPayPaise: annual,
    currentPayPaise: current,
    structureVersionId: values.structureVersionId,
    joiningDate: values.joiningDate,
    validUntil: values.validUntil,
    locationId: values.locationId,
    bandException: values.bandException,
    budgetException: values.budgetException,
  };

  let offer: OfferRow;
  let versionRow: VersionRow;
  let newVersion = false;
  if (!existing) {
    const [created] = await s.tx
      .insert(offers)
      .values({
        orgId,
        applicationId: app.applicationId,
        candidateId: app.candidateId,
        candidateUserId: app.candidateUserId,
        openingId: app.openingId,
        requisitionId: app.requisitionId,
        positionId: app.positionId,
        gradeId: seat.gradeId,
        departmentId: app.departmentId,
        legalEntityId: app.legalEntityId,
        state: 'draft',
        currentVersionNo: 1,
        createdBy: userId,
        updatedBy: userId,
      })
      .returning();
    offer = created!;
    const [v] = await s.tx
      .insert(offerVersions)
      .values({
        orgId,
        offerId: offer.id,
        versionNo: 1,
        status: 'draft',
        ...values,
        changeSummary: [],
        createdBy: userId,
        updatedBy: userId,
      })
      .returning();
    versionRow = v!;
    await addEvent(s, { offerId: offer.id, versionId: versionRow.id, kind: 'created' });
    await s.audit({
      action: 'offers.offer.create',
      entityType: AUDIT.offer,
      entityId: offer.id,
      metadata: { applicationId: app.applicationId, versionNo: 1 },
    });
  } else {
    offer = existing;
    const all = await versionsOf(s, offer.id, { lock: true });
    const last = all[all.length - 1]!;
    if (last.status === 'draft') {
      const previous = all[all.length - 2];
      const [v] = await s.tx
        .update(offerVersions)
        .set({
          ...values,
          changeSummary: await changesBetween(s, previous, {
            ...nextContent,
            wording: await openWording(orgId, last.wordingEnc),
          }),
          updatedBy: userId,
        })
        .where(eq(offerVersions.id, last.id))
        .returning();
      versionRow = v!;
    } else {
      newVersion = true;
      const versionNo = last.versionNo + 1;
      // The version before is closed for good (an approved one that was sent is superseded).
      if (last.status !== 'superseded') {
        await s.tx
          .update(offerVersions)
          .set({ status: 'superseded', updatedBy: userId })
          .where(eq(offerVersions.id, last.id));
      }
      const [v] = await s.tx
        .insert(offerVersions)
        .values({
          orgId,
          offerId: offer.id,
          versionNo,
          status: 'draft',
          ...values,
          // A new round starts from the words of the last one, not from the standard letter.
          wordingEnc: last.wordingEnc,
          wordingTemplateVersionId: last.wordingEnc ? last.wordingTemplateVersionId : null,
          wordingBy: last.wordingBy,
          wordingAt: last.wordingAt,
          changeSummary: await changesBetween(s, last, {
            ...nextContent,
            wording: await openWording(orgId, last.wordingEnc),
          }),
          createdBy: userId,
          updatedBy: userId,
        })
        .returning();
      versionRow = v!;
      const before = offer.state as OfferState;
      const to = before === 'draft' ? 'draft' : nextState(before, 'new_version');
      if (!to) throw new ConflictError('errors.offers.notEditable');
      const [updated] = await s.tx
        .update(offers)
        .set({ state: to, currentVersionNo: versionNo, updatedBy: userId })
        .where(eq(offers.id, offer.id))
        .returning();
      offer = updated!;
      await addEvent(s, {
        offerId: offer.id,
        versionId: versionRow.id,
        kind: 'version_created',
        detail: { versionNo, from: before },
      });
      await s.audit({
        action: 'offers.version.create',
        entityType: AUDIT.version,
        entityId: versionRow.id,
        before: { state: before },
        after: { state: to },
        metadata: { offerId: offer.id, versionNo },
      });
    }
  }
  const figures = await versionFigures(s, versionRow);
  return {
    offerId: offer.id,
    versionId: versionRow.id,
    versionNo: versionRow.versionNo,
    newVersion,
    problems: figures.some((f) => f.verdict === 'refused')
      ? [...checked.problems, 'wording_figures']
      : checked.problems,
  };
}

// ------------------------------------------------------------------------------------ the draft

export interface DraftView {
  offerId: string | null;
  versionId: string | null;
  versionNo: number;
  /** The last version was already submitted: saving makes a new one. */
  startsNewVersion: boolean;
  state: OfferState | null;
  annualPay: string;
  currentPay: string | null;
  joiningDate: string;
  validUntil: string;
  locationId: string | null;
  exceptionReason: string | null;
  returnedComment: string | null;
}

/**
 * The proposal to continue from: the draft, or the last version when it was already submitted (so a
 * revision starts from what the candidate saw). The figures come back to the person building it; the
 * read is audited like a reveal, with no amount in the entry.
 */
export async function loadDraft(
  s: ScopedSession,
  applicationId: string,
): Promise<DraftView | null> {
  requireStaff(s);
  requirePermission(s, p['offers.offer.manage']);
  await loadApplication(s, applicationId, p['offers.offer.manage']);
  const offer = await loadOfferByApplication(s, applicationId, p['offers.offer.manage']);
  if (!offer) return null;
  const last = await currentVersion(s, offer);
  const orgId = s.actor.orgId;
  await s.audit({
    action: 'reveal',
    entityType: AUDIT.offer,
    entityId: offer.id,
    metadata: {
      field: 'annualPay',
      kind: 'salary',
      versionNo: last.versionNo,
      reason: 'draft_edit',
    },
  });
  return {
    offerId: offer.id,
    versionId: last.id,
    versionNo: last.versionNo,
    startsNewVersion: last.status !== 'draft',
    state: offer.state as OfferState,
    annualPay: (await openPay(orgId, last.annualPayEnc)).toString(),
    currentPay: last.currentPayEnc
      ? (await openPay(orgId, last.currentPayEnc, CURRENT_PAY_PURPOSE)).toString()
      : null,
    joiningDate: last.joiningDate,
    validUntil: last.validUntil,
    locationId: last.locationId,
    exceptionReason: last.exceptionReason,
    returnedComment: last.returnedComment,
  };
}

// --------------------------------------------------------------------------------------- submit

function titleFor(candidateName: string, openingTitle: string): string {
  return `Offer: ${candidateName} · ${openingTitle}`.slice(0, 200);
}

/**
 * Submits the draft for approval. The checks run again on the pay as saved and the version is
 * frozen; the approval request carries the grade rank and the two exception flags, so the workflow
 * (data) decides who else must approve. The person who submits cannot approve.
 */
export async function submitProposal(
  s: ScopedSession,
  applicationId: string,
): Promise<{ offerId: string; versionId: string; approvalRequestId: string }> {
  const userId = requireStaff(s);
  requirePermission(s, p['offers.offer.manage']);
  const app = await loadApplication(s, applicationId, p['offers.offer.manage']);
  if (!(await eligibilityOf(s, app)).ok) throw new ConflictError('errors.offers.notEligible');
  const offer = await loadOfferByApplication(s, applicationId, p['offers.offer.manage'], {
    lock: true,
  });
  if (!offer) throw new NotFoundError();
  if (offer.state !== 'draft') throw new ConflictError('errors.offers.notDraft');
  const version = await currentVersion(s, offer, { lock: true });
  if (version.status !== 'draft') throw new ConflictError('errors.offers.notDraft');
  const orgId = s.actor.orgId;
  const today = await sessionToday(s);

  const annual = await openPay(orgId, version.annualPayEnc);
  const current = version.currentPayEnc
    ? await openPay(orgId, version.currentPayEnc, CURRENT_PAY_PURPOSE)
    : null;
  // Re-run the checks on what was saved, against the policy in force on the joining date.
  const seat: SeatFacts = await loadSeat(s.tx, orgId, app.positionId, version.joiningDate);
  const evaluation = await evaluateProposal(s, {
    application: app,
    seat,
    annualPayPaise: annual,
    joiningDate: version.joiningDate,
    locationId: version.locationId,
  });
  const flags = exceptionFlags({
    bandState: evaluation.bandState,
    budgetState: evaluation.budgetState,
  });
  const breakdown = evaluation.breakdown ? toStored(evaluation.breakdown) : null;
  // The version as it will be frozen: today's checks on the saved pay.
  const frozenVersion = {
    ...version,
    structureVersionId: evaluation.structure?.versionId ?? version.structureVersionId,
    breakdownEnc: breakdown ? await sealBreakdown(orgId, breakdown) : version.breakdownEnc,
    workState: evaluation.workState,
    probationMonths: evaluation.terms.probationMonths,
    noticeDays: evaluation.terms.noticeDays,
  };
  const figures = breakdown
    ? await versionFigures(
        s,
        frozenVersion,
        figureFacts({
          annualPayPaise: annual,
          breakdown,
          joiningDate: version.joiningDate,
          validUntil: version.validUntil,
          probationMonths: evaluation.terms.probationMonths,
          noticeDays: evaluation.terms.noticeDays,
        }),
      )
    : [];
  const problems = submitProblems({
    wageOk: evaluation.wage.ok,
    hasStructure: evaluation.structure !== null && evaluation.breakdown !== null,
    hasLocation: version.locationId !== null,
    flags,
    reason: version.exceptionReason,
    joiningDate: version.joiningDate,
    validUntil: version.validUntil,
    today,
    maxValidityDays: (await getSettings(s))?.maxValidityDays,
    refusedFigures: figures.filter((f) => f.verdict === 'refused').length,
  });
  if (problems.length > 0) throw new OfferSubmitError(problems, evaluation.wage.problems);

  const all = await versionsOf(s, offer.id);
  const previous = all.length > 1 ? all[all.length - 2] : undefined;
  const nextContent: VersionContent = {
    annualPayPaise: annual,
    currentPayPaise: current,
    structureVersionId: frozenVersion.structureVersionId,
    joiningDate: version.joiningDate,
    validUntil: version.validUntil,
    locationId: version.locationId,
    bandException: flags.bandException,
    budgetException: flags.budgetException,
    wording: await openWording(orgId, version.wordingEnc),
  };
  // What the approver decides on is what will be printed: frozen now, checked at every later step.
  const { source } = await buildLetterSource(s, offer, frozenVersion);
  const letterHash = hashSource(source);
  await s.tx
    .update(offerVersions)
    .set({
      status: 'pending',
      structureVersionId: frozenVersion.structureVersionId,
      breakdownEnc: frozenVersion.breakdownEnc,
      wordingTemplateVersionId: source.templateVersionId,
      letterSourceEnc: await sealSource(orgId, source),
      letterHash,
      workState: evaluation.workState,
      probationMonths: evaluation.terms.probationMonths,
      noticeDays: evaluation.terms.noticeDays,
      bandState: evaluation.bandState,
      budgetState: evaluation.budgetState,
      bandException: flags.bandException,
      budgetException: flags.budgetException,
      exceptionReason:
        flags.bandException || flags.budgetException
          ? version.exceptionReason?.trim() || null
          : null,
      wageOk: true,
      changeSummary: await changesBetween(s, previous, nextContent),
      returnedComment: null,
      submittedAt: new Date(),
      updatedBy: userId,
    })
    .where(eq(offerVersions.id, version.id));
  const to = nextState(offer.state as OfferState, 'submit')!;
  await s.tx.update(offers).set({ state: to, updatedBy: userId }).where(eq(offers.id, offer.id));
  await addEvent(s, {
    offerId: offer.id,
    versionId: version.id,
    kind: 'submitted',
    detail: {
      versionNo: version.versionNo,
      bandException: flags.bandException,
      budgetException: flags.budgetException,
    },
  });
  await s.audit({
    action: 'offers.version.submit',
    entityType: AUDIT.version,
    entityId: version.id,
    before: { state: offer.state },
    after: { state: to },
    metadata: {
      offerId: offer.id,
      versionNo: version.versionNo,
      bandState: evaluation.bandState,
      budgetState: evaluation.budgetState,
      bandException: flags.bandException,
      budgetException: flags.budgetException,
      reworded: version.wordingEnc !== null,
      letterHash,
    },
  });
  const facts = {
    departmentId: app.departmentId,
    ...(app.legalEntityId ? { legalEntityId: app.legalEntityId } : {}),
    grade: seat.gradeCode,
    gradeRank: seat.gradeRank,
    bandException: flags.bandException,
    budgetException: flags.budgetException,
  };
  const submit = (title: string) =>
    submitForApproval(s, {
      entityType: OFFER_APPROVAL,
      entityId: version.id,
      makerId: userId,
      title,
      facts,
    });
  let request;
  try {
    request = await submit(titleFor(app.candidateName, app.openingTitle));
  } catch (error) {
    // A name the engine's guard takes for an identifier: the title keeps only the opening.
    if (
      error instanceof ValidationError &&
      error.code === 'errors.notifications.sensitiveContent'
    ) {
      request = await submit(`Offer for ${app.openingTitle}`.slice(0, 200));
    } else throw error;
  }
  return { offerId: offer.id, versionId: version.id, approvalRequestId: request.id };
}
