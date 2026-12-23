import { createHash } from 'node:crypto';
import {
  candidateStatusMap,
  candidateTags,
  messageTemplates,
  recruitmentSettings,
  rejectionReasons,
  type Database,
  type Executor,
} from '@solarhr/db';
import { createReferenceContext, grantOnce, type ReferenceContext } from '@solarhr/core';
import { ensureDefaultTemplate } from './internal';
import { defaultCandidateStatus, stageKinds } from './state';

/*
 * Reference data of the pipeline package (WP-14), applied once per organisation as part of
 * recruitment's (../reference.ts): permissions on the starter roles, the default stage set,
 * rejection reasons, message templates, the friendly status labels and the organisation switches.
 * Everything here is data an HR administrator edits afterwards. The pool retention period is a
 * demo value: a real site starts with none (keep until HR sets one). Demo data: the candidate tags
 * (the company's own labels). Idempotent.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:pipeline:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

const WORK = [
  'recruitment.pipeline.manage',
  'recruitment.candidate.manage',
  'recruitment.message.send',
  'recruitment.pool.read',
  'recruitment.application.export',
];

const rolePermissionAdditions: Record<string, string[]> = {
  admin: ['recruitment.*'],
  hr_admin: [...WORK, 'recruitment.pipeline.settings', 'recruitment.settings.manage'],
  hr_executive: WORK,
  hiring_manager: [
    'recruitment.pipeline.manage',
    'recruitment.candidate.manage',
    'recruitment.message.send',
  ],
};

export const REJECTION_REASONS = [
  'Skills do not match the role',
  'Not enough experience',
  'Salary expectation too high',
  'Notice period too long',
  'Not interested any more',
  'Position filled',
  'Did not clear the interview',
  'Duplicate application',
];

export const CANDIDATE_TAGS: [string, number][] = [
  ['Strong profile', 5],
  ['Revisit later', 3],
  ['Referred', 2],
  ['Solar EPC background', 4],
];

export const MESSAGE_TEMPLATES = [
  {
    key: 'application_received',
    name: 'Application received',
    channel: 'email',
    purpose: 'status_update',
    subject: 'We have your application for {{openingTitle}}',
    body: 'Dear {{firstName}},\n\nThank you for applying for {{openingTitle}} at {{companyName}}. Your application {{applicationNumber}} is with our hiring team and we will write to you about the next step.\n\nRegards,\n{{senderName}}',
  },
  {
    key: 'call_you_soon',
    name: 'We will call you (SMS)',
    channel: 'sms',
    purpose: 'status_update',
    subject: null,
    body: 'Hi {{firstName}}, {{companyName}} here. Your application for {{openingTitle}} is moving ahead. Our team will call you soon. - {{senderName}}',
  },
  {
    key: 'interview_invitation',
    name: 'Invitation to talk',
    channel: 'email',
    purpose: 'interview_invite',
    subject: 'Next step for {{openingTitle}}',
    body: 'Dear {{firstName}},\n\nWe would like to speak with you about {{openingTitle}}. Please reply to this message with two times that suit you this week.\n\nRegards,\n{{senderName}}\n{{companyName}}',
  },
  {
    key: 'not_selected',
    name: 'Not selected',
    channel: 'email',
    purpose: 'rejection',
    subject: 'Your application for {{openingTitle}}',
    body: 'Dear {{firstName}},\n\nThank you for your interest in {{openingTitle}}. After careful review we will not take your application forward this time. We will keep your details so we can contact you about other suitable roles.\n\nRegards,\n{{senderName}}\n{{companyName}}',
  },
  {
    key: 'invite_to_apply',
    name: 'Invitation to apply',
    channel: 'email',
    purpose: 'invite_to_apply',
    subject: 'A role at {{companyName}} that may suit you',
    body: 'Dear {{firstName}},\n\nWe are hiring for {{openingTitle}} and your earlier application made us think of you. You can apply here: {{applyLink}}\n\nRegards,\n{{senderName}}\n{{companyName}}',
  },
  {
    key: 'invite_to_apply_sms',
    name: 'Invitation to apply (SMS)',
    channel: 'sms',
    purpose: 'invite_to_apply',
    subject: null,
    body: 'Hi {{firstName}}, {{companyName}} is hiring for {{openingTitle}}. Apply here: {{applyLink}}',
  },
];

export interface PipelineSeedSummary {
  permissions: number;
  templates: number;
}

/** Pipeline's reference items (keys `recruitment:<kind>:…`, ids in the `pipeline:` namespace). */
export async function applyPipelineReference(ctx: ReferenceContext): Promise<number> {
  const { orgId } = ctx;
  const permissions = await grantOnce(ctx, 'recruitment', rolePermissionAdditions, 'pipeline:');
  await ctx.once('recruitment:pipeline-template:default', async () => {
    await ensureDefaultTemplate(ctx.db, orgId);
  });
  for (const [index, name] of REJECTION_REASONS.entries()) {
    const key = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '');
    await ctx.once(`recruitment:rejection-reason:${key}`, async () => {
      const inserted = await ctx.db
        .insert(rejectionReasons)
        .values({ id: ctx.id(`pipeline:reason:${index}`), orgId, key, name, position: index })
        .onConflictDoNothing()
        .returning({ id: rejectionReasons.id });
      return inserted.length > 0;
    });
  }
  for (const t of MESSAGE_TEMPLATES) {
    await ctx.once(`recruitment:message-template:${t.key}`, async () => {
      const inserted = await ctx.db
        .insert(messageTemplates)
        .values({ id: ctx.id(`pipeline:template:${t.key}`), orgId, ...t })
        .onConflictDoNothing()
        .returning({ id: messageTemplates.id });
      return inserted.length > 0;
    });
  }
  for (const kind of stageKinds) {
    await ctx.once(`recruitment:status-label:${kind}`, async () => {
      const inserted = await ctx.db
        .insert(candidateStatusMap)
        .values({ orgId, kind, labelKey: defaultCandidateStatus[kind] })
        .onConflictDoNothing()
        .returning({ kind: candidateStatusMap.kind });
      return inserted.length > 0;
    });
  }
  // Extraction stays off until an HR administrator turns it on. 24 months of pool retention is a
  // demo value; a real site keeps candidates until HR sets a period.
  await ctx.once('recruitment:setting:recruitment_settings', async () => {
    const inserted = await ctx.db
      .insert(recruitmentSettings)
      .values({ orgId, extractionEnabled: false, poolRetentionMonths: ctx.demo ? 24 : null })
      .onConflictDoNothing()
      .returning({ orgId: recruitmentSettings.orgId });
    return inserted.length > 0;
  });
  return permissions;
}

/** Demo data of the pipeline package: invented candidate tags. */
export async function seedPipelineDemo(tx: Executor, orgId: string): Promise<void> {
  for (const [name, tint] of CANDIDATE_TAGS) {
    await tx
      .insert(candidateTags)
      .values({ id: demoId(`tag:${name}`), orgId, name, tint })
      .onConflictDoNothing();
  }
}

export async function seedPipeline(db: Database, orgId: string): Promise<PipelineSeedSummary> {
  return db.transaction(async (tx) => {
    const { ctx } = await createReferenceContext(tx as unknown as Database, orgId, 'recruitment', {
      mode: 'demo',
    });
    const permissions = await applyPipelineReference(ctx);
    await seedPipelineDemo(tx, orgId);
    return { permissions, templates: MESSAGE_TEMPLATES.length };
  });
}
