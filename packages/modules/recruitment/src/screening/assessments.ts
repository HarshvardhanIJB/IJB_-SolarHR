import { z } from 'zod';
import { and, desc, eq } from '@solarhr/db/orm';
import { assessments, orgs } from '@solarhr/db';
import { requestDownload, storeDocument } from '@solarhr/core/documents';
import {
  ConflictError,
  defineTemplateKey,
  hasPermission,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { describeInstant, DATE_RE, TIME_RE, zonedToUtc } from '../interviews/time';
import {
  loadApplicationFor,
  messageCandidateWithReason,
  requireStaff,
  type CandidateNotice,
} from '../interviews/shared';
import { recruitmentPermissions as p } from '../permissions';

/*
 * REC-12 Assessments. HR sends the candidate a link to a test or exercise (taken elsewhere) with a
 * deadline, through the message service, and records the result: a score, notes and an optional file.
 */

export const ASSESSMENT_DOCUMENT_TYPE = 'assessment_result';
/** Message templates of the assessment link (reference data, interviews/seed.ts). */
export const ASSESSMENT_MESSAGE_KEYS = {
  invitation: defineTemplateKey('message', 'assessment_invitation'),
  invitationSms: defineTemplateKey('message', 'assessment_invitation_sms'),
} as const;
export const ASSESSMENT_OWNER_TYPE = 'recruitment.assessment';
const FILE_MEDIA_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
] as const;
const FILE_MAX_BYTES = 5 * 1024 * 1024;

export interface AssessmentView {
  id: string;
  title: string;
  link: string;
  deadline: string;
  status: 'sent' | 'completed' | 'cancelled';
  overdue: boolean;
  score: string | null;
  maxScore: string | null;
  notes: string | null;
  hasFile: boolean;
  createdAt: string;
}

export interface AssessmentsView {
  items: AssessmentView[];
  can: { manage: boolean };
}

const canRead = (s: ScopedSession) =>
  hasPermission(s.actor, p['recruitment.assessment.manage']) ||
  hasPermission(s.actor, p['recruitment.scorecard.read']);

export async function listAssessments(
  s: ScopedSession,
  applicationId: string,
): Promise<AssessmentsView> {
  if (!canRead(s)) throw new NotFoundError();
  const permission = hasPermission(s.actor, p['recruitment.assessment.manage'])
    ? p['recruitment.assessment.manage']
    : p['recruitment.scorecard.read'];
  await loadApplicationFor(s, applicationId, permission);
  const rows = await s.tx
    .select()
    .from(assessments)
    .where(and(eq(assessments.orgId, s.actor.orgId), eq(assessments.applicationId, applicationId)))
    .orderBy(desc(assessments.createdAt));
  const now = Date.now();
  return {
    items: rows.map((r) => ({
      id: r.id,
      title: r.title,
      link: r.link,
      deadline: r.deadline.toISOString(),
      status: r.status as AssessmentView['status'],
      overdue: r.status === 'sent' && r.deadline.getTime() < now,
      score: r.score,
      maxScore: r.maxScore,
      notes: r.notes,
      hasFile: r.resultDocumentId !== null,
      createdAt: r.createdAt.toISOString(),
    })),
    can: { manage: hasPermission(s.actor, p['recruitment.assessment.manage']) },
  };
}

export const sendAssessmentSchema = z.object({
  applicationId: z.uuid(),
  title: z.string().trim().min(3).max(120),
  link: z
    .string()
    .trim()
    .max(500)
    .refine((v) => /^https?:\/\/[^\s]+$/i.test(v), { message: 'link' }),
  deadlineDate: z.string().regex(DATE_RE),
  deadlineTime: z.string().regex(TIME_RE).default('18:00'),
});

/** Sends the link with its deadline to the candidate and records the assessment. */
export async function sendAssessment(
  s: ScopedSession,
  raw: z.input<typeof sendAssessmentSchema>,
): Promise<{ id: string; candidateNotice: CandidateNotice; candidateReason: string | null }> {
  requireStaff(s);
  const parsed = sendAssessmentSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.interviews.assessment.invalid');
  const input = parsed.data;
  const ctx = await loadApplicationFor(s, input.applicationId, p['recruitment.assessment.manage']);
  if (['rejected', 'withdrawn', 'hired'].includes(ctx.stageKind)) {
    throw new ValidationError('errors.interviews.applicationClosed');
  }
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  const zone = org?.timezone ?? 'Asia/Kolkata';
  const deadline = zonedToUtc(input.deadlineDate, input.deadlineTime, zone);
  if (!deadline || deadline.getTime() <= Date.now())
    throw new ValidationError('errors.interviews.assessment.deadline');
  const d = describeInstant(deadline, zone);
  const [row] = await s.tx
    .insert(assessments)
    .values({
      orgId: s.actor.orgId,
      applicationId: ctx.application.id,
      candidateId: ctx.candidateId,
      title: input.title,
      link: input.link,
      deadline,
      createdBy: s.actor.userId,
    })
    .returning({ id: assessments.id });
  const told = await messageCandidateWithReason(
    s,
    ctx.application,
    ASSESSMENT_MESSAGE_KEYS.invitation,
    {
      assessmentTitle: input.title,
      assessmentLink: input.link,
      assessmentDeadline: `${d.date}, ${d.time} ${d.zone}`,
    },
  );
  await s.audit({
    action: 'recruitment.assessment.send',
    entityType: 'recruitment.application',
    entityId: ctx.application.id,
    after: { assessmentId: row!.id, deadline: deadline.toISOString(), notified: told.notice },
  });
  return { id: row!.id, candidateNotice: told.notice, candidateReason: told.reason };
}

export const resultSchema = z.object({
  id: z.uuid(),
  score: z.number().min(0).max(100000),
  maxScore: z.number().min(0).max(100000).nullish(),
  notes: z.string().trim().max(2000).nullish(),
  file: z
    .object({
      fileName: z.string().trim().min(1).max(160),
      mediaType: z.enum(FILE_MEDIA_TYPES),
      base64: z.string().min(4),
    })
    .optional(),
});

/** Records the result of an assessment (a score, notes and an optional file). */
export async function recordAssessmentResult(s: ScopedSession, raw: z.input<typeof resultSchema>) {
  requireStaff(s);
  const parsed = resultSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.interviews.assessment.invalid');
  const input = parsed.data;
  if (input.maxScore != null && input.score > input.maxScore) {
    throw new ValidationError('errors.interviews.assessment.scoreAboveMax');
  }
  const [row] = await s.tx
    .select()
    .from(assessments)
    .where(and(eq(assessments.orgId, s.actor.orgId), eq(assessments.id, input.id)))
    .for('update');
  if (!row) throw new NotFoundError();
  const ctx = await loadApplicationFor(s, row.applicationId, p['recruitment.assessment.manage']);
  if (row.status === 'cancelled') throw new ConflictError('errors.interviews.assessment.cancelled');
  let resultDocumentId = row.resultDocumentId;
  if (input.file) {
    const bytes = Buffer.from(input.file.base64, 'base64');
    if (bytes.length === 0 || bytes.length > FILE_MAX_BYTES)
      throw new ValidationError('errors.interviews.assessment.fileSize');
    const { document } = await storeDocument(s, {
      typeKey: ASSESSMENT_DOCUMENT_TYPE,
      ownerEntityType: ASSESSMENT_OWNER_TYPE,
      ownerEntityId: row.id,
      legalEntityId: ctx.application.legalEntityId,
      departmentId: ctx.application.departmentId,
      title: `Assessment result (${ctx.application.number})`,
      fileName: input.file.fileName,
      mediaType: input.file.mediaType,
      bytes,
      // The assessment's result, filed by staff: the candidate cannot replace it.
      source: 'generated',
    });
    resultDocumentId = document.id;
  }
  await s.tx
    .update(assessments)
    .set({
      status: 'completed',
      score: String(input.score),
      maxScore: input.maxScore != null ? String(input.maxScore) : null,
      notes: input.notes?.trim() || null,
      resultDocumentId,
      recordedBy: s.actor.userId,
      recordedAt: new Date(),
    })
    .where(eq(assessments.id, row.id));
  await s.audit({
    action: 'recruitment.assessment.result',
    entityType: 'recruitment.application',
    entityId: ctx.application.id,
    before: { status: row.status },
    after: { assessmentId: row.id, status: 'completed' },
  });
}

export async function cancelAssessment(s: ScopedSession, id: string) {
  requireStaff(s);
  const [row] = await s.tx
    .select()
    .from(assessments)
    .where(and(eq(assessments.orgId, s.actor.orgId), eq(assessments.id, id)))
    .for('update');
  if (!row) throw new NotFoundError();
  const ctx = await loadApplicationFor(s, row.applicationId, p['recruitment.assessment.manage']);
  if (row.status !== 'sent') throw new ConflictError('errors.interviews.assessment.closed');
  await s.tx.update(assessments).set({ status: 'cancelled' }).where(eq(assessments.id, id));
  await s.audit({
    action: 'recruitment.assessment.cancel',
    entityType: 'recruitment.application',
    entityId: ctx.application.id,
    before: { status: 'sent' },
    after: { assessmentId: id, status: 'cancelled' },
  });
}

export async function getAssessmentFileLink(s: ScopedSession, id: string) {
  const [row] = await s.tx
    .select()
    .from(assessments)
    .where(and(eq(assessments.orgId, s.actor.orgId), eq(assessments.id, id)));
  if (!row?.resultDocumentId) throw new NotFoundError();
  await loadApplicationFor(s, row.applicationId, p['recruitment.assessment.manage']);
  return requestDownload(s, row.resultDocumentId);
}
