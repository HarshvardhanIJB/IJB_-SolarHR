import { and, asc, eq, gte, lt, sql } from '@solarhr/db/orm';
import {
  appointmentLetters,
  documentVersions,
  grades,
  legalEntities,
  offerExtensions,
  offers,
  offerVersions,
  type Database,
  type Executor,
} from '@solarhr/db';
import {
  ConflictError,
  DomainError,
  NotFoundError,
  systemActor,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import {
  buildDocumentHtml,
  generateDocument,
  mergeTemplate,
  parseFields,
  type MergeData,
  type MergeField,
  type PdfRenderer,
} from '@solarhr/core/templates';
import type { DocumentDeps } from '@solarhr/core/documents';
import {
  APPOINTMENT_LETTER_DOCUMENT_TYPE,
  APPOINTMENT_LETTER_TEMPLATE,
  AUDIT,
  OFFER_LETTER_DOCUMENT_TYPE,
  OFFER_LETTER_TEMPLATE,
  OFFER_OWNER_TYPE,
  offersPermissions as p,
} from './permissions';
import {
  loadApplication,
  loadApplicationUnscoped,
  loadSeat,
  locationById,
  orgToday,
  requirePermission,
  requireStaff,
  sessionToday,
} from './context';
import { evaluateProposal, openBreakdown, toStored, type StoredBreakdown } from './compute';
import { formatAmount } from './format';
import { lineName } from './line-names';
import {
  addEvent,
  currentVersion,
  loadOfferByApplication,
  loadOfferRow,
  openPay,
  type OfferRow,
  type VersionRow,
} from './views';
import { processExtension, reportExtensionFailure } from './extension-worker';
import { hashSource, openSource, openWording, templateOf } from './source';
import { notifyQuietly, offerEvents } from './notify';
import { getSettings, parseInput, type ProposalInput } from './proposals';
import { addDays, validUntilOf } from './state';

/*
 * The letter (OFR-04). The offer letter and the appointment letter are templates of core's template
 * service (merge fields declared and checked, HTML limited to the allowed subset); the salary
 * breakdown is the annexure. The worker makes the PDF once a version is approved, from the sealed
 * breakdown that was frozen with it, so the letter and the screen the candidate reads always agree.
 */

const text = (key: string, label: string, extra: Partial<MergeField> = {}): MergeField => ({
  key,
  label,
  type: 'text',
  required: true,
  sensitive: false,
  ...extra,
});

const annex = (key: string, label: string): MergeField => ({
  key,
  label,
  type: 'multiline',
  required: true,
  sensitive: false,
  maxLength: 4000,
});

export const OFFER_FIELDS: MergeField[] = [
  text('candidateName', 'Candidate name'),
  text('positionTitle', 'Position'),
  text('department', 'Department'),
  text('gradeLabel', 'Grade'),
  text('location', 'Place of work'),
  {
    key: 'joiningDate',
    label: 'Date of joining',
    type: 'date',
    format: 'd MMMM yyyy',
    required: true,
    sensitive: false,
  },
  { key: 'annualPay', label: 'Annual fixed pay', type: 'money', required: true, sensitive: true },
  text('probationTerm', 'Probation'),
  text('noticeTerm', 'Notice period'),
  {
    key: 'validUntil',
    label: 'Offer valid until',
    type: 'date',
    format: 'd MMMM yyyy',
    required: true,
    sensitive: false,
  },
  annex('annexLabels', 'Annexure: components'),
  annex('annexMonthly', 'Annexure: monthly amounts'),
  annex('annexAnnual', 'Annexure: annual amounts'),
];

export const APPOINTMENT_FIELDS: MergeField[] = [
  text('candidateName', 'Employee name'),
  text('employeeCode', 'Employee code', { required: false }),
  text('positionTitle', 'Position'),
  text('department', 'Department'),
  text('gradeLabel', 'Grade'),
  text('location', 'Place of work'),
  text('reportingTo', 'Reporting to', { required: false }),
  {
    key: 'joiningDate',
    label: 'Date of joining',
    type: 'date',
    format: 'd MMMM yyyy',
    required: true,
    sensitive: false,
  },
  { key: 'annualPay', label: 'Annual fixed pay', type: 'money', required: true, sensitive: true },
  text('probationTerm', 'Probation'),
  text('noticeTerm', 'Notice period'),
  annex('annexLabels', 'Annexure: components'),
  annex('annexMonthly', 'Annexure: monthly amounts'),
  annex('annexAnnual', 'Annexure: annual amounts'),
];

const annexureTable = `<h3>Annexure A: Salary breakdown</h3>
<table>
<tr><th>Component</th><th class="right">Monthly (₹)</th><th class="right">Annual (₹)</th></tr>
<tr><td style="white-space:nowrap">{{annexLabels}}</td><td class="right" style="white-space:nowrap">{{annexMonthly}}</td><td class="right" style="white-space:nowrap">{{annexAnnual}}</td></tr>
</table>
<p class="muted">Statutory deductions are shown as worked out for the joining month under the rules in force on the date of joining; the amounts on your payslip follow the rules in force for that month.</p>`;

export const OFFER_BODY = `<p class="subject">Offer of employment: {{positionTitle}}</p>
<p>Dear {{candidateName}},</p>
<p>We are pleased to offer you the position of <strong>{{positionTitle}}</strong> in the {{department}} department ({{gradeLabel}}), based at {{location}}, on the terms below.</p>
<table class="details">
<tr><td class="label">Annual fixed pay</td><td class="amount">{{annualPay}}</td></tr>
<tr><td class="label">Date of joining</td><td>{{joiningDate}}</td></tr>
<tr><td class="label">Probation</td><td>{{probationTerm}}</td></tr>
<tr><td class="label">Notice period</td><td>{{noticeTerm}}</td></tr>
<tr><td class="label">This offer is valid until</td><td>{{validUntil}}</td></tr>
</table>
<p>The breakdown of your pay is in Annexure A. Your appointment is subject to the verification of the documents and details you have given us and to the company's policies, which we will share when you join.</p>
<p>Please accept this offer by signing it online before the date above. We look forward to welcoming you.</p>
<p>Yours sincerely,</p>
<div class="signature-area"><p>For {{@entityName}}</p><p class="muted">Human Resources</p></div>
<div class="page-break"></div>
${annexureTable}`;

export const APPOINTMENT_BODY = `<p class="subject">Appointment letter: {{positionTitle}}</p>
<p>Dear {{candidateName}},</p>
<p>Further to your acceptance of our offer, we are pleased to confirm your appointment as <strong>{{positionTitle}}</strong> in the {{department}} department ({{gradeLabel}}), at {{location}}, with effect from {{joiningDate}}.</p>
<table class="details">
<tr><td class="label">Employee code</td><td>{{employeeCode}}</td></tr>
<tr><td class="label">Reporting to</td><td>{{reportingTo}}</td></tr>
<tr><td class="label">Annual fixed pay</td><td class="amount">{{annualPay}}</td></tr>
<tr><td class="label">Probation</td><td>{{probationTerm}}</td></tr>
<tr><td class="label">Notice period</td><td>{{noticeTerm}}</td></tr>
</table>
<p>Your pay is broken down in Annexure A. This appointment is subject to the terms of your offer and to the company's policies as they apply from time to time.</p>
<p>Yours sincerely,</p>
<div class="signature-area"><p>For {{@entityName}}</p><p class="muted">Human Resources</p></div>
<div class="page-break"></div>
${annexureTable}`;

// ---------------------------------------------------------------------------------- annexure

export interface Annexure {
  labels: string;
  monthly: string;
  annual: string;
}

/** The three columns of the annexure, one line per component, aligned row by row. Pure. */
export function buildAnnexure(b: StoredBreakdown): Annexure {
  const labels: string[] = [];
  const monthly: string[] = [];
  const annual: string[] = [];
  const row = (label: string, paise: bigint | null) => {
    labels.push(label);
    monthly.push(paise === null ? '' : formatAmount(paise));
    annual.push(paise === null ? '' : formatAmount(paise * 12n));
  };
  const section = (title: string, effect: 'earning' | 'deduction' | 'employer') => {
    const lines = b.lines.filter((l) => l.effect === effect && BigInt(l.amount) !== 0n);
    if (lines.length === 0) return;
    row(title, null);
    for (const line of lines) row(`  ${lineName(line)}`, BigInt(line.amount));
  };
  section('Earnings', 'earning');
  row('Gross earnings', BigInt(b.totals.gross));
  section('Deductions', 'deduction');
  row('Net monthly pay (in hand)', BigInt(b.totals.net));
  section('Employer contributions', 'employer');
  row('Cost to company', BigInt(b.totals.cost));
  return { labels: labels.join('\n'), monthly: monthly.join('\n'), annual: annual.join('\n') };
}

const planText = (n: number | null, unit: string, none: string) =>
  n === null ? none : `${n} ${unit}${n === 1 ? '' : 's'}`;

export interface LetterFacts {
  candidateName: string;
  positionTitle: string;
  department: string;
  gradeLabel: string;
  location: string;
  joiningDate: string;
  validUntil: string;
  probationMonths: number | null;
  noticeDays: number | null;
  annualPayPaise: bigint;
  breakdown: StoredBreakdown;
}

/** The merge data of the offer letter. Terms the grade policy does not define read "as per company policy". */
export function offerMergeData(f: LetterFacts): MergeData {
  const a = buildAnnexure(f.breakdown);
  return {
    candidateName: f.candidateName,
    positionTitle: f.positionTitle,
    department: f.department,
    gradeLabel: f.gradeLabel,
    location: f.location,
    joiningDate: f.joiningDate,
    annualPay: f.annualPayPaise,
    probationTerm: planText(f.probationMonths, 'month', 'As per company policy'),
    noticeTerm: planText(f.noticeDays, 'day', 'As per company policy'),
    validUntil: f.validUntil,
    annexLabels: a.labels,
    annexMonthly: a.monthly,
    annexAnnual: a.annual,
  };
}

export function appointmentMergeData(
  f: LetterFacts,
  extra: { employeeCode?: string | undefined; reportingTo?: string | undefined },
): MergeData {
  const a = buildAnnexure(f.breakdown);
  const data: MergeData = {
    candidateName: f.candidateName,
    positionTitle: f.positionTitle,
    department: f.department,
    gradeLabel: f.gradeLabel,
    location: f.location,
    joiningDate: f.joiningDate,
    annualPay: f.annualPayPaise,
    probationTerm: planText(f.probationMonths, 'month', 'As per company policy'),
    noticeTerm: planText(f.noticeDays, 'day', 'As per company policy'),
    annexLabels: a.labels,
    annexMonthly: a.monthly,
    annexAnnual: a.annual,
  };
  if (extra.employeeCode) data.employeeCode = extra.employeeCode;
  if (extra.reportingTo) data.reportingTo = extra.reportingTo;
  return data;
}

// --------------------------------------------------------------------------------- the facts

export async function factsOf(
  ex: Executor,
  orgId: string,
  offer: OfferRow,
  version: VersionRow,
): Promise<{ facts: LetterFacts; legalEntityId: string | null }> {
  const app = await loadApplicationUnscoped(ex, orgId, offer.applicationId);
  const seat = await loadSeat(ex, orgId, offer.positionId, version.joiningDate);
  const [grade] = await ex
    .select({ label: grades.label })
    .from(grades)
    .where(eq(grades.id, offer.gradeId));
  const location = await locationById(ex, orgId, version.locationId);
  return {
    legalEntityId: offer.legalEntityId ?? seat.legalEntityId,
    facts: {
      candidateName: app.candidateName,
      positionTitle: seat.title,
      department: seat.departmentName,
      gradeLabel: grade?.label ?? seat.gradeLabel,
      location: location ? `${location.name}, ${location.city}` : 'To be confirmed',
      joiningDate: version.joiningDate,
      validUntil: validUntilOf(version),
      probationMonths: version.probationMonths,
      noticeDays: version.noticeDays,
      annualPayPaise: await openPay(orgId, version.annualPayEnc),
      breakdown: await openBreakdown(orgId, version.breakdownEnc),
    },
  };
}

// -------------------------------------------------------------------------------- the preview

export async function entityLetter(ex: Executor, orgId: string, id: string | null) {
  if (!id) return { legalName: 'The company', addressLines: [] as string[] };
  const [row] = await ex
    .select()
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, orgId), eq(legalEntities.id, id)));
  if (!row) return { legalName: 'The company', addressLines: [] as string[] };
  return {
    legalName: row.legalName,
    tradeName: row.tradeName,
    cin: row.cin,
    addressLines: [row.addressLine1, row.addressLine2, `${row.city} ${row.pincode}`].filter(
      (line): line is string => Boolean(line),
    ),
  };
}

/**
 * The letter as it would print, for the live preview beside the builder: the published template
 * merged with the figures just worked out. The person looking typed the figures; the HTML goes to a
 * sandboxed frame. Nothing is stored.
 */
export async function previewOfferLetter(
  s: ScopedSession,
  applicationId: string,
  raw: ProposalInput,
): Promise<{ html: string }> {
  requireStaff(s);
  requirePermission(s, p['offers.offer.manage']);
  const app = await loadApplication(s, applicationId, p['offers.offer.manage']);
  const today = await sessionToday(s);
  const { input, annual } = parseInput(raw);
  const orgId = s.actor.orgId;
  const seat = await loadSeat(s.tx, orgId, app.positionId, input.joiningDate);
  const evaluation = await evaluateProposal(s, {
    application: app,
    seat,
    annualPayPaise: annual,
    joiningDate: input.joiningDate,
    locationId: input.locationId ?? null,
  });
  if (!evaluation.breakdown) throw new NotFoundError('errors.offers.noStructure');
  const [grade] = await s.tx
    .select({ label: grades.label })
    .from(grades)
    .where(eq(grades.id, seat.gradeId));
  const validUntil =
    input.validUntil ??
    addDays(today, (await getSettings(s))?.validityDays ?? FALLBACK_VALIDITY_DAYS);
  const facts: LetterFacts = {
    candidateName: app.candidateName,
    positionTitle: seat.title,
    department: seat.departmentName,
    gradeLabel: grade?.label ?? seat.gradeLabel,
    location: evaluation.location
      ? `${evaluation.location.name}, ${evaluation.location.city}`
      : 'To be confirmed',
    joiningDate: input.joiningDate,
    validUntil,
    probationMonths: evaluation.terms.probationMonths,
    noticeDays: evaluation.terms.noticeDays,
    annualPayPaise: annual,
    breakdown: toStored(evaluation.breakdown),
  };
  // The draft's own wording, when it has one.
  const offer = await loadOfferByApplication(s, applicationId, p['offers.offer.manage']);
  const draft = offer ? await currentVersion(s, offer) : null;
  const { template, version } = await templateOf(
    s,
    draft ?? { wordingTemplateVersionId: null, wordingEnc: null, status: 'draft' },
  );
  const bodyHtml = (await openWording(orgId, draft?.wordingEnc ?? null)) ?? version.bodyHtml;
  const entity = await entityLetter(s.tx, orgId, app.legalEntityId ?? seat.legalEntityId);
  const merged = mergeTemplate(
    { subject: version.subject, bodyHtml, fields: parseFields(version.fields) },
    offerMergeData(facts),
    {
      reveal: true,
      system: {
        letterNumber: 'PREVIEW',
        issueDate: '',
        entityName: entity.tradeName || entity.legalName,
      },
    },
  );
  return {
    html: buildDocumentHtml({
      title: template.name,
      bodyHtml: merged.bodyHtml,
      entity,
      letterNumber: 'PREVIEW',
      fontCss: '',
    }),
  };
}

// ---------------------------------------------------------------------------- the worker's part

export interface LetterDeps extends Pick<DocumentDeps, 'store' | 'scanner'> {
  renderer: PdfRenderer;
  now?: () => Date;
}

/** Only for a preview in an organisation that has set no validity days. */
const FALLBACK_VALIDITY_DAYS = 7;

/** The SHA-256 of the stored PDF, checked again when it is sent and when it is signed. */
export async function sha256Of(ex: Executor, documentVersionId: string): Promise<string> {
  const [row] = await ex
    .select({ sha256: documentVersions.sha256 })
    .from(documentVersions)
    .where(eq(documentVersions.id, documentVersionId));
  if (!row) throw new NotFoundError('errors.documents.noVersion');
  return row.sha256;
}

/** Attempts before a letter is given up on (a mechanic, not a policy). */
export const LETTER_MAX_ATTEMPTS = 3;

export type LetterOutcome = 'ready' | 'failed' | 'retry' | 'skipped';

/** Makes the PDF of one approved version. Safe to call twice: the claim is atomic. */
export async function processOfferLetter(
  db: Database,
  versionId: string,
  deps: LetterDeps,
): Promise<LetterOutcome> {
  const [claimed] = await db
    .update(offerVersions)
    .set({ letterState: 'rendering', letterAttempts: sql`${offerVersions.letterAttempts} + 1` })
    .where(and(eq(offerVersions.id, versionId), eq(offerVersions.letterState, 'queued')))
    .returning();
  if (!claimed) return 'skipped';
  const orgId = claimed.orgId;
  try {
    await withScope(db, systemActor(orgId), async (s) => {
      const [offer] = await s.tx.select().from(offers).where(eq(offers.id, claimed.offerId));
      if (!offer) throw new NotFoundError();
      const { facts, legalEntityId } = await factsOf(s.tx, orgId, offer, claimed);
      if (!legalEntityId) throw new NotFoundError('errors.offers.noLegalEntity');
      // What was approved, and nothing newer. A version approved before letters were frozen at
      // submit has no source and prints from the standard letter as it did then.
      const frozen = claimed.letterSourceEnc
        ? await openSource(orgId, claimed.letterSourceEnc)
        : null;
      if (frozen && hashSource(frozen) !== claimed.letterHash)
        throw new ConflictError('errors.offers.letterChanged');
      const generated = await generateDocument(
        s,
        {
          templateKey: OFFER_LETTER_TEMPLATE,
          data: frozen ? frozen.data : offerMergeData(facts),
          ...(frozen
            ? {
                content: {
                  templateVersionId: frozen.templateVersionId,
                  bodyHtml: frozen.bodyHtml,
                },
              }
            : {}),
          legalEntityId,
          departmentId: offer.departmentId,
          ownerEntityType: OFFER_OWNER_TYPE,
          ownerEntityId: offer.id,
          subjectUserId: offer.candidateUserId,
          title: `Offer letter · version ${claimed.versionNo}`,
          documentTypeKey: OFFER_LETTER_DOCUMENT_TYPE,
          issueDate: await orgToday(s.tx, orgId, (deps.now ?? (() => new Date()))()),
          revealSensitive: true,
        },
        deps,
      );
      await s.tx
        .update(offerVersions)
        .set({
          letterState: 'ready',
          letterDocumentId: generated.documentId,
          letterSha256: await sha256Of(s.tx, generated.versionId),
        })
        .where(eq(offerVersions.id, claimed.id));
      await addEvent(s, {
        offerId: offer.id,
        versionId: claimed.id,
        kind: 'letter_ready',
        actorKind: 'system',
        // What a reprint with a new date keeps: number, issue date and letterhead.
        detail: { printedAs: generated.printedAs },
      });
      await s.audit({
        action: 'offers.letter.generate',
        entityType: AUDIT.version,
        entityId: claimed.id,
        metadata: {
          offerId: offer.id,
          versionNo: claimed.versionNo,
          documentId: generated.documentId,
        },
      });
      const app = await loadApplicationUnscoped(s.tx, orgId, offer.applicationId);
      await notifyQuietly(
        s,
        offerEvents.letterReady,
        [offer.createdBy, claimed.createdBy],
        { candidateName: app.candidateName, openingTitle: app.openingTitle },
        `/staff/hiring/offers/${offer.applicationId}`,
      );
    });
    return 'ready';
  } catch (error) {
    const permanent = error instanceof DomainError;
    const giveUp = permanent || claimed.letterAttempts >= LETTER_MAX_ATTEMPTS;
    await db
      .update(offerVersions)
      .set({ letterState: giveUp ? 'failed' : 'queued' })
      .where(eq(offerVersions.id, claimed.id));
    // The class of failure only: the input holds pay.
    console.warn(`[offers] letter ${claimed.id} failed: ${(error as Error).name}`);
    return giveUp ? 'failed' : 'retry';
  }
}

export type AppointmentOutcome = LetterOutcome;

/** Makes the PDF of one appointment letter. */
export async function processAppointmentLetter(
  db: Database,
  letterId: string,
  deps: LetterDeps,
): Promise<AppointmentOutcome> {
  const [claimed] = await db
    .update(appointmentLetters)
    .set({ status: 'rendering', attempts: sql`${appointmentLetters.attempts} + 1` })
    .where(and(eq(appointmentLetters.id, letterId), eq(appointmentLetters.status, 'queued')))
    .returning();
  if (!claimed) return 'skipped';
  const orgId = claimed.orgId;
  let held: 'queued' | 'cancelled' | null = null;
  try {
    await withScope(db, systemActor(orgId), async (s) => {
      const [offer] = await s.tx.select().from(offers).where(eq(offers.id, claimed.offerId));
      const [version] = await s.tx
        .select()
        .from(offerVersions)
        .where(eq(offerVersions.id, claimed.versionId));
      if (!offer || !version) throw new NotFoundError();
      // A withdrawal waiting to be decided may still be turned down; anything else ends it.
      if (offer.state !== 'accepted') {
        held = offer.state === 'withdrawal_pending' ? 'queued' : 'cancelled';
        await s.tx
          .update(appointmentLetters)
          .set({ status: held })
          .where(eq(appointmentLetters.id, claimed.id));
        return;
      }
      const { facts, legalEntityId } = await factsOf(s.tx, orgId, offer, version);
      if (!legalEntityId) throw new NotFoundError('errors.offers.noLegalEntity');
      const generated = await generateDocument(
        s,
        {
          templateKey: APPOINTMENT_LETTER_TEMPLATE,
          data: appointmentMergeData(facts, {
            employeeCode: claimed.params.employeeCode,
            reportingTo: claimed.params.reportingTo,
          }),
          legalEntityId,
          departmentId: offer.departmentId,
          ownerEntityType: OFFER_OWNER_TYPE,
          ownerEntityId: offer.id,
          subjectUserId: offer.candidateUserId,
          title: 'Appointment letter',
          documentTypeKey: APPOINTMENT_LETTER_DOCUMENT_TYPE,
          issueDate: claimed.issueDate,
          revealSensitive: true,
        },
        deps,
      );
      // Rendering takes a while: the person may have been marked meanwhile. Look again, locked.
      const [still] = await s.tx
        .select({ state: offers.state })
        .from(offers)
        .where(eq(offers.id, offer.id))
        .for('update');
      if (still?.state !== 'accepted') {
        held = still?.state === 'withdrawal_pending' ? 'queued' : 'cancelled';
        throw new ConflictError('errors.offers.notAccepted');
      }
      await s.tx
        .update(appointmentLetters)
        .set({ status: 'ready', documentId: generated.documentId })
        .where(eq(appointmentLetters.id, claimed.id));
      await addEvent(s, {
        offerId: offer.id,
        versionId: version.id,
        kind: 'appointment_ready',
        actorKind: 'system',
      });
    });
    return held ? 'skipped' : 'ready';
  } catch (error) {
    // Rolled back because the offer moved on while it was being printed.
    if (held) {
      await db
        .update(appointmentLetters)
        .set({ status: held })
        .where(eq(appointmentLetters.id, claimed.id));
      return 'skipped';
    }
    const [now] = await db
      .select({ state: offers.state })
      .from(offers)
      .where(eq(offers.id, claimed.offerId));
    // Queued again, it would never be picked up: an offer that ended takes its letter with it.
    if (now && !['accepted', 'withdrawal_pending'].includes(now.state)) {
      await db
        .update(appointmentLetters)
        .set({ status: 'cancelled' })
        .where(eq(appointmentLetters.id, claimed.id));
      return 'skipped';
    }
    const giveUp = error instanceof DomainError || claimed.attempts >= LETTER_MAX_ATTEMPTS;
    await db
      .update(appointmentLetters)
      .set({ status: giveUp ? 'failed' : 'queued' })
      .where(eq(appointmentLetters.id, claimed.id));
    console.warn(
      `[offers] appointment letter ${claimed.id} failed: ${(error as Error).name} ${(error as { code?: string }).code ?? ''}`,
    );
    return giveUp ? 'failed' : 'retry';
  }
}

/** Makes every queued letter, oldest first. Letters stuck "rendering" (a crashed worker) are retried. */
export async function runLetterSweep(
  db: Database,
  deps: LetterDeps,
  options: { limit?: number } = {},
): Promise<{ ready: number; failed: number }> {
  const limit = options.limit ?? 20;
  const now = (deps.now ?? (() => new Date()))();
  const stale = new Date(now.getTime() - 10 * 60 * 1000);
  // A render that keeps killing the process is given up on, not retried for ever.
  await db
    .update(offerVersions)
    .set({ letterState: 'failed' })
    .where(
      and(
        eq(offerVersions.letterState, 'rendering'),
        lt(offerVersions.updatedAt, stale),
        gte(offerVersions.letterAttempts, LETTER_MAX_ATTEMPTS),
      ),
    );
  await db
    .update(offerVersions)
    .set({ letterState: 'queued' })
    .where(and(eq(offerVersions.letterState, 'rendering'), lt(offerVersions.updatedAt, stale)));
  await db
    .update(appointmentLetters)
    .set({ status: 'failed' })
    .where(
      and(
        eq(appointmentLetters.status, 'rendering'),
        lt(appointmentLetters.updatedAt, stale),
        gte(appointmentLetters.attempts, LETTER_MAX_ATTEMPTS),
      ),
    );
  await db
    .update(appointmentLetters)
    .set({ status: 'queued' })
    .where(
      and(eq(appointmentLetters.status, 'rendering'), lt(appointmentLetters.updatedAt, stale)),
    );
  const result = { ready: 0, failed: 0 };
  const versions = await db
    .select({ id: offerVersions.id })
    .from(offerVersions)
    .where(eq(offerVersions.letterState, 'queued'))
    .orderBy(asc(offerVersions.updatedAt))
    .limit(limit);
  for (const { id } of versions) {
    const outcome = await processOfferLetter(db, id, deps);
    if (outcome === 'ready') result.ready += 1;
    if (outcome === 'failed') result.failed += 1;
  }
  const letters = await db
    .select({ id: appointmentLetters.id })
    .from(appointmentLetters)
    .innerJoin(offers, eq(offers.id, appointmentLetters.offerId))
    // One waiting on a withdrawal's decision is left until the offer is accepted again.
    .where(and(eq(appointmentLetters.status, 'queued'), eq(offers.state, 'accepted')))
    .orderBy(asc(appointmentLetters.updatedAt))
    .limit(limit);
  for (const { id } of letters) {
    const outcome = await processAppointmentLetter(db, id, deps);
    if (outcome === 'ready') result.ready += 1;
    if (outcome === 'failed') result.failed += 1;
  }
  // Approved longer validities: the letter is printed again with the new date.
  const given = await db
    .update(offerExtensions)
    .set({ status: 'failed' })
    .where(
      and(
        eq(offerExtensions.status, 'rendering'),
        lt(offerExtensions.updatedAt, stale),
        gte(offerExtensions.attempts, LETTER_MAX_ATTEMPTS),
      ),
    )
    .returning();
  for (const row of given) await reportExtensionFailure(db, row);
  await db
    .update(offerExtensions)
    .set({ status: 'approved' })
    .where(and(eq(offerExtensions.status, 'rendering'), lt(offerExtensions.updatedAt, stale)));
  const extensions = await db
    .select({ id: offerExtensions.id })
    .from(offerExtensions)
    .where(eq(offerExtensions.status, 'approved'))
    .orderBy(asc(offerExtensions.updatedAt))
    .limit(limit);
  for (const { id } of extensions) {
    const outcome = await processExtension(db, id, deps);
    if (outcome === 'ready') result.ready += 1;
    if (outcome === 'failed') result.failed += 1;
  }
  return result;
}

/** Asks for the letter of an approved version to be made again (after a failure). */
export async function requeueLetter(s: ScopedSession, offerId: string): Promise<void> {
  requireStaff(s);
  requirePermission(s, p['offers.offer.manage']);
  const offer = await loadOfferRow(s, offerId, p['offers.offer.manage'], { lock: true });
  const [version] = await s.tx
    .select()
    .from(offerVersions)
    .where(
      and(eq(offerVersions.offerId, offer.id), eq(offerVersions.versionNo, offer.currentVersionNo)),
    );
  if (!version || version.status !== 'approved' || version.letterState !== 'failed')
    throw new NotFoundError();
  await s.tx
    .update(offerVersions)
    .set({ letterState: 'queued', letterAttempts: 0 })
    .where(eq(offerVersions.id, version.id));
  await addEvent(s, { offerId: offer.id, versionId: version.id, kind: 'letter_requeued' });
}
