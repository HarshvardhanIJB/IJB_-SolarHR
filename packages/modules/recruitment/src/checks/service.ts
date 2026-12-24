import { z } from 'zod';
import { and, asc, desc, eq, inArray, isNull } from '@solarhr/db/orm';
import {
  BACKGROUND_CHECK_KINDS,
  REFERENCE_OUTCOMES,
  backgroundChecks,
  candidateReferences,
  documentConsents,
  documentTypes,
  hiringCheckSettings,
  jobOpenings,
  type Executor,
} from '@solarhr/db';
import { hasConsent, recordConsent, requestDownload, storeDocument } from '@solarhr/core/documents';
import {
  ConflictError,
  hasPermission,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { maskEmail, maskPhone, normalizePhone } from '../applications/validate';
import { candidateRow, loadApplicationFor, requireStaff } from '../interviews/shared';
import { recruitmentPermissions as p } from '../permissions';
import { openingsResource } from '../resources';

/*
 * REC-13 References and background checks. How many references a decision needs is data (per
 * opening, else the organisation's). A background check cannot start until the candidate's consent
 * for it is on record in core's consent records; its report goes through the documents module with
 * the owner and scope set on the server. Referee contact details are masked like candidates'.
 */

export const BACKGROUND_CHECK_DOCUMENT_TYPE = 'background_check_report';
export const BACKGROUND_CHECK_OWNER_TYPE = 'recruitment.background_check';
export const BACKGROUND_CHECK_CONSENT = {
  version: '2026-11',
  purpose: 'background_verification',
  text: 'I agree that the company, or a verification provider acting for it, may check the education, employment, identity, address or court records I have disclosed, to confirm the details in my application. I can withdraw this consent before the checks start.',
} as const;

const REPORT_MEDIA_TYPES = ['application/pdf', 'image/png', 'image/jpeg'] as const;
export const REPORT_MAX_BYTES = 5 * 1024 * 1024;

// ── how many references are needed ───────────────────────────────────────────────────────────────

/** References asked for an opening: its own setting, else the organisation's, else none. */
export async function referencesRequired(
  ex: Executor,
  orgId: string,
  openingId: string,
): Promise<number> {
  const rows = await ex
    .select()
    .from(hiringCheckSettings)
    .where(and(eq(hiringCheckSettings.orgId, orgId)));
  return (
    rows.find((r) => r.openingId === openingId)?.referencesRequired ??
    rows.find((r) => r.openingId === null)?.referencesRequired ??
    0
  );
}

/** References that count: the referee was reached and gave an outcome. */
export const COUNTING_OUTCOMES = ['positive', 'mixed', 'negative'] as const;

export async function referenceStatus(
  ex: Executor,
  orgId: string,
  applicationId: string,
  openingId: string,
): Promise<{ required: number; obtained: number; total: number }> {
  const required = await referencesRequired(ex, orgId, openingId);
  const rows = await ex
    .select({ outcome: candidateReferences.outcome })
    .from(candidateReferences)
    .where(
      and(
        eq(candidateReferences.orgId, orgId),
        eq(candidateReferences.applicationId, applicationId),
      ),
    );
  return {
    required,
    obtained: rows.filter((r) => (COUNTING_OUTCOMES as readonly string[]).includes(r.outcome))
      .length,
    total: rows.length,
  };
}

export interface CheckSettingsView {
  organisation: number;
  openings: { openingId: string; title: string; referencesRequired: number }[];
}

export async function getCheckSettings(s: ScopedSession): Promise<CheckSettingsView> {
  if (!hasPermission(s.actor, p['recruitment.interview.settings'])) throw new NotFoundError();
  const orgId = s.actor.orgId;
  const rows = await s.tx
    .select()
    .from(hiringCheckSettings)
    .where(eq(hiringCheckSettings.orgId, orgId));
  const openingIds = rows.map((r) => r.openingId).filter((x): x is string => x !== null);
  const titles = openingIds.length
    ? await s.tx
        .select({ id: jobOpenings.id, title: jobOpenings.publicTitle })
        .from(jobOpenings)
        .where(inArray(jobOpenings.id, openingIds))
    : [];
  return {
    organisation: rows.find((r) => r.openingId === null)?.referencesRequired ?? 0,
    openings: rows
      .filter((r) => r.openingId !== null)
      .map((r) => ({
        openingId: r.openingId!,
        title: titles.find((t) => t.id === r.openingId)?.title ?? '',
        referencesRequired: r.referencesRequired,
      })),
  };
}

export const checkSettingSchema = z.object({
  /** Null sets the organisation's default. */
  openingId: z.uuid().nullable(),
  referencesRequired: z.number().int().min(0).max(5),
  /** For an opening: go back to the organisation's default. */
  clear: z.boolean().optional(),
});

export async function setReferencesRequired(
  s: ScopedSession,
  raw: z.input<typeof checkSettingSchema>,
) {
  if (!hasPermission(s.actor, p['recruitment.interview.settings'])) throw new NotFoundError();
  const input = checkSettingSchema.parse(raw);
  const orgId = s.actor.orgId;
  if (input.openingId) await s.get(openingsResource, input.openingId);
  const scope = input.openingId
    ? eq(hiringCheckSettings.openingId, input.openingId)
    : isNull(hiringCheckSettings.openingId);
  const [existing] = await s.tx
    .select()
    .from(hiringCheckSettings)
    .where(and(eq(hiringCheckSettings.orgId, orgId), scope));
  if (input.clear && input.openingId) {
    if (existing)
      await s.tx.delete(hiringCheckSettings).where(eq(hiringCheckSettings.id, existing.id));
  } else if (existing) {
    await s.tx
      .update(hiringCheckSettings)
      .set({ referencesRequired: input.referencesRequired, updatedBy: s.actor.userId })
      .where(eq(hiringCheckSettings.id, existing.id));
  } else {
    await s.tx.insert(hiringCheckSettings).values({
      orgId,
      openingId: input.openingId,
      referencesRequired: input.referencesRequired,
      createdBy: s.actor.userId,
    });
  }
  await s.audit({
    action: 'recruitment.check_settings.update',
    entityType: 'recruitment.check_settings',
    entityId: input.openingId ?? orgId,
    after: {
      referencesRequired: input.clear ? null : input.referencesRequired,
      scope: input.openingId ? 'opening' : 'organisation',
    },
  });
}

// ── references ───────────────────────────────────────────────────────────────────────────────────

export interface ReferenceView {
  id: string;
  name: string;
  organisation: string | null;
  relationship: string;
  phone: string | null;
  email: string | null;
  contactMasked: boolean;
  outcome: (typeof REFERENCE_OUTCOMES)[number];
  notes: string | null;
  contactedAt: string | null;
}

export interface ReferencesView {
  required: number;
  obtained: number;
  items: ReferenceView[];
  can: { manage: boolean };
}

export async function listReferences(
  s: ScopedSession,
  applicationId: string,
): Promise<ReferencesView> {
  const ctx = await loadApplicationFor(s, applicationId, p['recruitment.check.read']);
  const rows = await s.tx
    .select()
    .from(candidateReferences)
    .where(
      and(
        eq(candidateReferences.orgId, s.actor.orgId),
        eq(candidateReferences.applicationId, applicationId),
      ),
    )
    .orderBy(asc(candidateReferences.createdAt));
  const status = await referenceStatus(s.tx, s.actor.orgId, applicationId, ctx.openingId);
  const full = hasPermission(s.actor, p['recruitment.application.contact.read']);
  return {
    required: status.required,
    obtained: status.obtained,
    items: rows.map((r) => ({
      id: r.id,
      name: r.name,
      organisation: r.organisation,
      relationship: r.relationship,
      phone: r.phone ? (full ? r.phone : maskPhone(r.phone)) : null,
      email: r.email ? (full ? r.email : maskEmail(r.email)) : null,
      contactMasked: !full,
      outcome: r.outcome as ReferenceView['outcome'],
      notes: r.notes,
      contactedAt: r.contactedAt?.toISOString() ?? null,
    })),
    can: { manage: hasPermission(s.actor, p['recruitment.check.manage']) },
  };
}

export const referenceSchema = z.object({
  applicationId: z.uuid(),
  name: z.string().trim().min(2).max(120),
  organisation: z.string().trim().max(120).nullish(),
  relationship: z.string().trim().min(2).max(120),
  phone: z.string().trim().max(30).nullish(),
  email: z
    .email()
    .max(200)
    .nullish()
    .or(z.literal('').transform(() => null)),
});
export type ReferenceInput = z.input<typeof referenceSchema>;

export const referenceOutcomeSchema = z.object({
  id: z.uuid(),
  outcome: z.enum(REFERENCE_OUTCOMES),
  notes: z.string().trim().max(2000).nullish(),
});

export async function addReference(s: ScopedSession, raw: ReferenceInput): Promise<{ id: string }> {
  requireStaff(s);
  const input = referenceSchema.parse(raw);
  const ctx = await loadApplicationFor(s, input.applicationId, p['recruitment.check.manage']);
  const phone = input.phone ? normalizePhone(input.phone) : null;
  if (input.phone && !phone) throw new ValidationError('errors.interviews.reference.phone');
  if (!phone && !input.email)
    throw new ValidationError('errors.interviews.reference.contactRequired');
  const [row] = await s.tx
    .insert(candidateReferences)
    .values({
      orgId: s.actor.orgId,
      applicationId: ctx.application.id,
      candidateId: ctx.candidateId,
      name: input.name,
      organisation: input.organisation?.trim() || null,
      relationship: input.relationship,
      phone,
      email: input.email ?? null,
      createdBy: s.actor.userId,
    })
    .returning({ id: candidateReferences.id });
  // The audit entry never carries the referee's name or contact details.
  await s.audit({
    action: 'recruitment.reference.add',
    entityType: 'recruitment.application',
    entityId: ctx.application.id,
    after: { referenceId: row!.id },
  });
  return { id: row!.id };
}

export async function recordReferenceOutcome(
  s: ScopedSession,
  raw: z.input<typeof referenceOutcomeSchema>,
) {
  requireStaff(s);
  const input = referenceOutcomeSchema.parse(raw);
  const [ref] = await s.tx
    .select()
    .from(candidateReferences)
    .where(and(eq(candidateReferences.orgId, s.actor.orgId), eq(candidateReferences.id, input.id)));
  if (!ref) throw new NotFoundError();
  await loadApplicationFor(s, ref.applicationId, p['recruitment.check.manage']);
  await s.tx
    .update(candidateReferences)
    .set({
      outcome: input.outcome,
      notes: input.notes?.trim() || null,
      contactedAt: input.outcome === 'pending' ? null : new Date(),
      updatedBy: s.actor.userId,
    })
    .where(eq(candidateReferences.id, ref.id));
  await s.audit({
    action: 'recruitment.reference.outcome',
    entityType: 'recruitment.application',
    entityId: ref.applicationId,
    before: { outcome: ref.outcome },
    after: { referenceId: ref.id, outcome: input.outcome },
  });
}

export async function removeReference(s: ScopedSession, id: string) {
  requireStaff(s);
  const [ref] = await s.tx
    .select()
    .from(candidateReferences)
    .where(and(eq(candidateReferences.orgId, s.actor.orgId), eq(candidateReferences.id, id)));
  if (!ref) throw new NotFoundError();
  await loadApplicationFor(s, ref.applicationId, p['recruitment.check.manage']);
  await s.tx.delete(candidateReferences).where(eq(candidateReferences.id, id));
  await s.audit({
    action: 'recruitment.reference.remove',
    entityType: 'recruitment.application',
    entityId: ref.applicationId,
    after: { referenceId: id },
  });
}

// ── background checks ────────────────────────────────────────────────────────────────────────────

/** Core's consent records are keyed by a user id; a candidate without an account is keyed by the candidate id. */
const consentSubject = (candidate: { id: string; userId: string | null }) =>
  candidate.userId ?? candidate.id;

async function consentType(ex: Executor, orgId: string) {
  const [type] = await ex
    .select()
    .from(documentTypes)
    .where(
      and(eq(documentTypes.orgId, orgId), eq(documentTypes.key, BACKGROUND_CHECK_DOCUMENT_TYPE)),
    );
  if (!type) throw new ValidationError('errors.interviews.check.notSetUp');
  return type;
}

export interface BackgroundCheckView {
  id: string;
  providerName: string;
  checks: (typeof BACKGROUND_CHECK_KINDS)[number][];
  status: 'requested' | 'in_progress' | 'completed' | 'cancelled';
  result: 'clear' | 'discrepancy' | null;
  resultNote: string | null;
  hasReport: boolean;
  requestedAt: string;
  completedAt: string | null;
}

export interface BackgroundChecksView {
  consent: { recorded: boolean; recordedAt: string | null; text: string };
  items: BackgroundCheckView[];
  can: { manage: boolean };
}

async function currentConsent(s: ScopedSession, candidate: { id: string; userId: string | null }) {
  const type = await consentType(s.tx, s.actor.orgId);
  const subject = consentSubject(candidate);
  if (!(await hasConsent(s, subject, type))) return { type, subject, consent: null };
  const [consent] = await s.tx
    .select()
    .from(documentConsents)
    .where(
      and(
        eq(documentConsents.orgId, s.actor.orgId),
        eq(documentConsents.subjectUserId, subject),
        eq(documentConsents.documentTypeId, type.id),
        eq(documentConsents.purpose, type.consentPurpose ?? ''),
        eq(documentConsents.textVersion, type.consentTextVersion ?? ''),
        isNull(documentConsents.withdrawnAt),
      ),
    )
    .orderBy(desc(documentConsents.acceptedAt))
    .limit(1);
  return { type, subject, consent: consent ?? null };
}

export async function listBackgroundChecks(
  s: ScopedSession,
  applicationId: string,
): Promise<BackgroundChecksView> {
  const ctx = await loadApplicationFor(s, applicationId, p['recruitment.check.read']);
  const candidate = await candidateRow(s.tx, s.actor.orgId, ctx.candidateId);
  if (!candidate) throw new NotFoundError();
  const { consent } = await currentConsent(s, candidate);
  const rows = await s.tx
    .select()
    .from(backgroundChecks)
    .where(
      and(
        eq(backgroundChecks.orgId, s.actor.orgId),
        eq(backgroundChecks.applicationId, applicationId),
      ),
    )
    .orderBy(desc(backgroundChecks.createdAt));
  return {
    consent: {
      recorded: consent !== null,
      recordedAt: consent?.acceptedAt.toISOString() ?? null,
      text: BACKGROUND_CHECK_CONSENT.text,
    },
    items: rows.map((r) => ({
      id: r.id,
      providerName: r.providerName,
      checks: r.checks as BackgroundCheckView['checks'],
      status: r.status as BackgroundCheckView['status'],
      result: r.result as BackgroundCheckView['result'],
      resultNote: r.resultNote,
      hasReport: r.reportDocumentId !== null,
      requestedAt: r.createdAt.toISOString(),
      completedAt: r.completedAt?.toISOString() ?? null,
    })),
    can: { manage: hasPermission(s.actor, p['recruitment.check.manage']) },
  };
}

export const consentMethods = ['paper', 'verbal', 'email'] as const;

/** HR records that the candidate agreed to background checks (core's consent record; the exact text is hashed with it). */
export async function recordBackgroundConsent(
  s: ScopedSession,
  raw: { applicationId: string; method: (typeof consentMethods)[number] },
): Promise<void> {
  requireStaff(s);
  const input = z.object({ applicationId: z.uuid(), method: z.enum(consentMethods) }).parse(raw);
  const ctx = await loadApplicationFor(s, input.applicationId, p['recruitment.check.manage']);
  const candidate = await candidateRow(s.tx, s.actor.orgId, ctx.candidateId);
  if (!candidate) throw new NotFoundError();
  if (candidate.consentWithdrawnAt)
    throw new ConflictError('errors.interviews.check.consentWithdrawn');
  const subject = consentSubject(candidate);
  await recordConsent(s, {
    subjectUserId: subject,
    typeKey: BACKGROUND_CHECK_DOCUMENT_TYPE,
    text: BACKGROUND_CHECK_CONSENT.text,
  });
  await s.audit({
    action: 'recruitment.background_check.consent',
    entityType: 'recruitment.application',
    entityId: ctx.application.id,
    after: { method: input.method, version: BACKGROUND_CHECK_CONSENT.version },
  });
}

export const startCheckSchema = z.object({
  applicationId: z.uuid(),
  providerName: z.string().trim().min(2).max(120),
  checks: z.array(z.enum(BACKGROUND_CHECK_KINDS)).min(1).max(5),
});

/** Starts a background check. Refused until the candidate's consent for it is recorded. */
export async function startBackgroundCheck(
  s: ScopedSession,
  raw: z.input<typeof startCheckSchema>,
): Promise<{ id: string }> {
  const userId = requireStaff(s);
  const input = startCheckSchema.parse(raw);
  const ctx = await loadApplicationFor(s, input.applicationId, p['recruitment.check.manage']);
  const candidate = await candidateRow(s.tx, s.actor.orgId, ctx.candidateId);
  if (!candidate) throw new NotFoundError();
  if (candidate.consentWithdrawnAt)
    throw new ConflictError('errors.interviews.check.consentWithdrawn');
  const { consent } = await currentConsent(s, candidate);
  if (!consent) throw new ValidationError('errors.interviews.check.consentRequired');
  const [row] = await s.tx
    .insert(backgroundChecks)
    .values({
      orgId: s.actor.orgId,
      applicationId: ctx.application.id,
      candidateId: ctx.candidateId,
      providerName: input.providerName,
      checks: [...new Set(input.checks)],
      consentId: consent.id,
      requestedBy: userId,
    })
    .returning({ id: backgroundChecks.id });
  await s.audit({
    action: 'recruitment.background_check.start',
    entityType: 'recruitment.application',
    entityId: ctx.application.id,
    after: {
      checkId: row!.id,
      status: 'requested',
      checks: [...new Set(input.checks)],
      provider: input.providerName,
    },
  });
  return { id: row!.id };
}

export const updateCheckSchema = z
  .object({
    id: z.uuid(),
    action: z.enum(['in_progress', 'complete', 'cancel']),
    result: z.enum(['clear', 'discrepancy']).optional(),
    resultNote: z.string().trim().max(2000).nullish(),
    report: z
      .object({
        fileName: z.string().trim().min(1).max(160),
        mediaType: z.enum(REPORT_MEDIA_TYPES),
        base64: z.string().min(4),
      })
      .optional(),
  })
  .refine((v) => v.action !== 'complete' || v.result !== undefined, { message: 'resultRequired' });

/** Moves a check along and records its result; the report file is stored by the documents module. */
export async function updateBackgroundCheck(
  s: ScopedSession,
  raw: z.input<typeof updateCheckSchema>,
) {
  requireStaff(s);
  const parsed = updateCheckSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.interviews.check.resultRequired');
  const input = parsed.data;
  const [check] = await s.tx
    .select()
    .from(backgroundChecks)
    .where(and(eq(backgroundChecks.orgId, s.actor.orgId), eq(backgroundChecks.id, input.id)))
    .for('update');
  if (!check) throw new NotFoundError();
  const ctx = await loadApplicationFor(s, check.applicationId, p['recruitment.check.manage']);
  const open = check.status === 'requested' || check.status === 'in_progress';
  if (!open) throw new ConflictError('errors.interviews.check.closed');
  if (input.action === 'in_progress' && check.status !== 'requested') {
    throw new ConflictError('errors.interviews.check.closed');
  }
  const status =
    input.action === 'complete'
      ? 'completed'
      : input.action === 'cancel'
        ? 'cancelled'
        : 'in_progress';
  let reportDocumentId: string | null = check.reportDocumentId;
  if (input.report) {
    const bytes = Buffer.from(input.report.base64, 'base64');
    if (bytes.length === 0 || bytes.length > REPORT_MAX_BYTES)
      throw new ValidationError('errors.interviews.check.fileSize');
    const candidate = await candidateRow(s.tx, s.actor.orgId, ctx.candidateId);
    const { stored } = await storeReport(s, check.id, input.report, bytes, ctx, candidate!);
    reportDocumentId = stored;
  }
  await s.tx
    .update(backgroundChecks)
    .set({
      status,
      ...(input.action === 'complete' ? { result: input.result!, completedAt: new Date() } : {}),
      resultNote: input.resultNote?.trim() || check.resultNote,
      reportDocumentId,
    })
    .where(eq(backgroundChecks.id, check.id));
  await s.audit({
    action: `recruitment.background_check.${input.action === 'complete' ? 'complete' : input.action === 'cancel' ? 'cancel' : 'progress'}`,
    entityType: 'recruitment.application',
    entityId: ctx.application.id,
    before: { status: check.status },
    after: { checkId: check.id, status, ...(input.result ? { result: input.result } : {}) },
  });
}

async function storeReport(
  s: ScopedSession,
  checkId: string,
  report: { fileName: string; mediaType: string },
  bytes: Uint8Array,
  ctx: Awaited<ReturnType<typeof loadApplicationFor>>,
  candidate: { id: string; userId: string | null },
) {
  // Owner, subject and scope come from the server's records, never from the request.
  const { document } = await storeDocument(s, {
    typeKey: BACKGROUND_CHECK_DOCUMENT_TYPE,
    ownerEntityType: BACKGROUND_CHECK_OWNER_TYPE,
    ownerEntityId: checkId,
    subjectUserId: consentSubject(candidate),
    legalEntityId: ctx.application.legalEntityId,
    departmentId: ctx.application.departmentId,
    title: `Background check report (${ctx.application.number})`,
    fileName: report.fileName,
    mediaType: report.mediaType,
    bytes,
    // The agency's report, filed by staff: the candidate it is about cannot replace it.
    source: 'generated',
  });
  return { stored: document.id };
}

/** A short-lived signed link to the report (the document store checks its own permission and scope too). */
export async function getBackgroundReportLink(s: ScopedSession, checkId: string) {
  const [check] = await s.tx
    .select()
    .from(backgroundChecks)
    .where(and(eq(backgroundChecks.orgId, s.actor.orgId), eq(backgroundChecks.id, checkId)));
  if (!check || !check.reportDocumentId) throw new NotFoundError();
  await loadApplicationFor(s, check.applicationId, p['recruitment.check.read']);
  const link = await requestDownload(s, check.reportDocumentId);
  await s.audit({
    action: 'recruitment.background_check.report_view',
    entityType: 'recruitment.application',
    entityId: check.applicationId,
    after: { checkId },
  });
  return link;
}
