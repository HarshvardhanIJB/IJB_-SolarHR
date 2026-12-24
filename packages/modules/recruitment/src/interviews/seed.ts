import { createHash } from 'node:crypto';
import { and, eq, isNull } from '@solarhr/db/orm';
import {
  documentTypes,
  hiringCheckSettings,
  interviewRounds,
  messageTemplates,
  scorecardCompetencies,
  scorecardTemplates,
  type Executor,
} from '@solarhr/db';
import { grantOnce, workflowOnce, type ReferenceContext } from '@solarhr/core';
import { ASSESSMENT_DOCUMENT_TYPE, ASSESSMENT_MESSAGE_KEYS } from '../screening/assessments';
import { BACKGROUND_CHECK_CONSENT, BACKGROUND_CHECK_DOCUMENT_TYPE } from '../checks/service';
import { DECISION_ENTITY, DECISION_WORKFLOW_NAME } from '../scorecards/decision';
import { INTERVIEW_MESSAGE_KEYS } from './shared';

/*
 * Reference data of interviews, scorecards and checks (WP-15), applied once per organisation as
 * part of recruitment's (../reference.ts): permissions on the starter roles, document types for
 * reports, message templates, the organisation's check settings (no references needed) and the
 * hiring decision workflow. Everything here is data an HR administrator edits afterwards.
 * Demo data: the default rounds and the default scorecard template (the company's own hiring
 * process); a real site's HR sets them up. Idempotent.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:interviews:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

const HR_WORK = [
  'recruitment.interview.read',
  'recruitment.interview.manage',
  'recruitment.interview.participate',
  'recruitment.scorecard.read',
  'recruitment.decision.propose',
  'recruitment.assessment.manage',
  'recruitment.check.read',
  'recruitment.check.manage',
];

const rolePermissionAdditions: Record<string, string[]> = {
  admin: ['recruitment.*'],
  hr_admin: [...HR_WORK, 'recruitment.interview.settings'],
  hr_executive: HR_WORK,
  hiring_manager: [
    'recruitment.interview.read',
    'recruitment.interview.participate',
    'recruitment.scorecard.read',
    'recruitment.decision.propose',
  ],
  interviewer: ['recruitment.interview.participate'],
  employee: ['recruitment.interview.participate'],
  director: [
    'recruitment.interview.read',
    'recruitment.interview.participate',
    'recruitment.scorecard.read',
  ],
};

export const DEFAULT_ROUNDS = [
  { name: 'Screening call', durationMinutes: 30, mode: 'phone' },
  { name: 'Technical interview', durationMinutes: 60, mode: 'video' },
  { name: 'Final interview', durationMinutes: 45, mode: 'in_person' },
] as const;

export const DEFAULT_SCORECARD = {
  name: 'Standard interview scorecard',
  description: 'Used for every round unless a round or a grade has its own.',
  scaleLabels: [
    'Poor',
    'Below expectations',
    'Meets expectations',
    'Exceeds expectations',
    'Outstanding',
  ],
  competencies: [
    [
      'technical_depth',
      'Technical depth',
      'Knows the field well enough for the role and can explain how things work.',
    ],
    [
      'problem_solving',
      'Problem solving',
      'Breaks a problem down, weighs options and reaches a sound answer.',
    ],
    [
      'communication',
      'Communication',
      'Clear, honest and easy to follow, in speech and in writing.',
    ],
    [
      'safety_quality',
      'Safety and quality mindset',
      'Treats safety rules and quality checks as part of the work, not as extra.',
    ],
    ['ownership', 'Ownership', 'Takes responsibility for results and follows through.'],
  ],
} as const;

const PDF = 'application/pdf';
const MB = 1024 * 1024;
type DocumentTypeValues = Omit<typeof documentTypes.$inferInsert, 'id' | 'orgId'>;

const messageTemplatesData = [
  {
    key: INTERVIEW_MESSAGE_KEYS.scheduled,
    name: 'Interview scheduled',
    channel: 'email',
    purpose: 'interview_invite',
    subject: 'Your interview for {{openingTitle}}',
    body: 'Dear {{firstName}},\n\nWe would like to invite you to {{interviewRound}} for {{openingTitle}}.\n\nWhen: {{interviewDate}}, {{interviewTime}}\nHow: {{interviewMode}}\nWhere: {{interviewPlace}}\n\nPlease confirm the time, or ask for another, on your applications page: {{portalLink}}\n\nRegards,\n{{senderName}}\n{{companyName}}',
  },
  {
    key: INTERVIEW_MESSAGE_KEYS.scheduledSms,
    name: 'Interview scheduled (SMS)',
    channel: 'sms',
    purpose: 'interview_invite',
    subject: null,
    body: 'Hi {{firstName}}, your {{interviewRound}} for {{openingTitle}} is on {{interviewDate}}, {{interviewTime}} ({{interviewMode}}). Confirm: {{portalLink}} - {{companyName}}',
  },
  {
    key: INTERVIEW_MESSAGE_KEYS.rescheduled,
    name: 'Interview moved',
    channel: 'email',
    purpose: 'interview_invite',
    subject: 'New time for your interview: {{openingTitle}}',
    body: 'Dear {{firstName}},\n\nYour {{interviewRound}} for {{openingTitle}} has moved.\n\nNew time: {{interviewDate}}, {{interviewTime}}\nHow: {{interviewMode}}\nWhere: {{interviewPlace}}\n\nPlease confirm the new time on your applications page: {{portalLink}}\n\nRegards,\n{{senderName}}\n{{companyName}}',
  },
  {
    key: INTERVIEW_MESSAGE_KEYS.rescheduledSms,
    name: 'Interview moved (SMS)',
    channel: 'sms',
    purpose: 'interview_invite',
    subject: null,
    body: 'Hi {{firstName}}, your {{interviewRound}} for {{openingTitle}} moved to {{interviewDate}}, {{interviewTime}}. Confirm: {{portalLink}} - {{companyName}}',
  },
  {
    key: INTERVIEW_MESSAGE_KEYS.cancelled,
    name: 'Interview cancelled',
    channel: 'email',
    purpose: 'interview_invite',
    subject: 'Your interview for {{openingTitle}} is cancelled',
    body: 'Dear {{firstName}},\n\nYour {{interviewRound}} for {{openingTitle}}, planned for {{interviewDate}}, {{interviewTime}}, is cancelled. We will write to you if a new time is needed.\n\nRegards,\n{{senderName}}\n{{companyName}}',
  },
  {
    key: INTERVIEW_MESSAGE_KEYS.cancelledSms,
    name: 'Interview cancelled (SMS)',
    channel: 'sms',
    purpose: 'interview_invite',
    subject: null,
    body: 'Hi {{firstName}}, your {{interviewRound}} for {{openingTitle}} on {{interviewDate}} is cancelled. We will be in touch. - {{companyName}}',
  },
  {
    key: ASSESSMENT_MESSAGE_KEYS.invitation,
    name: 'Assessment link',
    channel: 'email',
    purpose: 'assessment',
    subject: 'Assessment for {{openingTitle}}',
    body: 'Dear {{firstName}},\n\nAs the next step for {{openingTitle}}, please complete "{{assessmentTitle}}" here: {{assessmentLink}}\n\nPlease finish it by {{assessmentDeadline}}.\n\nRegards,\n{{senderName}}\n{{companyName}}',
  },
  {
    key: ASSESSMENT_MESSAGE_KEYS.invitationSms,
    name: 'Assessment link (SMS)',
    channel: 'sms',
    purpose: 'assessment',
    subject: null,
    body: 'Hi {{firstName}}, please complete "{{assessmentTitle}}" for {{openingTitle}} by {{assessmentDeadline}}: {{assessmentLink}} - {{companyName}}',
  },
] as const;

/** Interviews' reference items (keys `recruitment:<kind>:…`, ids in the `interviews:` space). */
export async function applyInterviewReference(ctx: ReferenceContext): Promise<void> {
  const { orgId } = ctx;
  await grantOnce(ctx, 'recruitment', rolePermissionAdditions, 'interviews:');

  // Document types for reports. The background-check type needs the candidate's consent.
  const types: { name: string; values: DocumentTypeValues }[] = [
    {
      name: 'background',
      values: {
        key: BACKGROUND_CHECK_DOCUMENT_TYPE,
        name: 'Background check report',
        allowedMediaTypes: [PDF, 'image/png', 'image/jpeg'],
        maxSizeBytes: 5 * MB,
        readPermission: 'recruitment.check.read',
        consentRequired: true,
        consentPurpose: BACKGROUND_CHECK_CONSENT.purpose,
        consentTextVersion: BACKGROUND_CHECK_CONSENT.version,
        retentionDays: 365,
      },
    },
    {
      name: 'assessment',
      values: {
        key: ASSESSMENT_DOCUMENT_TYPE,
        name: 'Assessment result',
        allowedMediaTypes: [
          PDF,
          'image/png',
          'image/jpeg',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        ],
        maxSizeBytes: 5 * MB,
        readPermission: 'recruitment.assessment.manage',
        retentionDays: 730,
      },
    },
  ];
  for (const type of types) {
    await ctx.once(`recruitment:document-type:${type.values.key}`, async () => {
      const inserted = await ctx.db
        .insert(documentTypes)
        .values({
          id: ctx.id(`interviews:document-type:${type.name}`),
          orgId,
          ...type.values,
          shipped: true,
        })
        .onConflictDoNothing()
        .returning({ id: documentTypes.id });
      return inserted.length > 0;
    });
  }

  for (const t of messageTemplatesData) {
    await ctx.once(`recruitment:message-template:${t.key}`, async () => {
      const inserted = await ctx.db
        .insert(messageTemplates)
        .values({ id: ctx.id(`interviews:template:${t.key}`), orgId, ...t })
        .onConflictDoNothing()
        .returning({ id: messageTemplates.id });
      return inserted.length > 0;
    });
  }

  // Organisation default: no references needed (HR raises it in the settings, or per opening).
  await ctx.once('recruitment:setting:hiring_check_settings', async () => {
    const inserted = await ctx.db
      .insert(hiringCheckSettings)
      .values({ orgId, openingId: null, referencesRequired: 0 })
      .onConflictDoNothing()
      .returning({ id: hiringCheckSettings.id });
    return inserted.length > 0;
  });

  // Hiring decision approval: HR review, then nothing else until HR adds steps (workflow as data).
  await workflowOnce(ctx, 'recruitment', `interviews:workflow:${DECISION_ENTITY}:v1`, {
    entityType: DECISION_ENTITY,
    name: DECISION_WORKFLOW_NAME,
    effectiveFrom: new Date('2024-05-01T00:00:00+05:30'),
    fallbackRoleKey: 'admin',
    steps: [{ name: 'HR approval', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 48 }],
  });
}

/** Demo data of interviews: the default scorecard template and the default rounds. */
export async function seedInterviewDemo(tx: Executor, orgId: string): Promise<void> {
  // Scorecard template (the organisation default).
  const [existingTemplate] = await tx
    .select({ id: scorecardTemplates.id })
    .from(scorecardTemplates)
    .where(and(eq(scorecardTemplates.orgId, orgId), eq(scorecardTemplates.isDefault, true)));
  let templateId = existingTemplate?.id;
  if (!templateId) {
    templateId = demoId('scorecard:default');
    await tx
      .insert(scorecardTemplates)
      .values({
        id: templateId,
        orgId,
        name: DEFAULT_SCORECARD.name,
        description: DEFAULT_SCORECARD.description,
        isDefault: true,
        scaleMin: 1,
        scaleMax: 5,
        scaleLabels: [...DEFAULT_SCORECARD.scaleLabels],
      })
      .onConflictDoNothing();
    for (const [position, [key, name, description]] of DEFAULT_SCORECARD.competencies.entries()) {
      await tx
        .insert(scorecardCompetencies)
        .values({
          id: demoId(`competency:${key}`),
          orgId,
          templateId,
          key,
          name,
          description,
          position,
        })
        .onConflictDoNothing();
    }
  }

  // Default rounds (copied into an opening the first time it needs them).
  const [anyRound] = await tx
    .select({ id: interviewRounds.id })
    .from(interviewRounds)
    .where(and(eq(interviewRounds.orgId, orgId), isNull(interviewRounds.openingId)));
  if (!anyRound) {
    for (const [position, round] of DEFAULT_ROUNDS.entries()) {
      await tx
        .insert(interviewRounds)
        .values({
          id: demoId(`round:${round.name}`),
          orgId,
          ...round,
          position,
          scorecardTemplateId: null,
        })
        .onConflictDoNothing();
    }
  }
}
