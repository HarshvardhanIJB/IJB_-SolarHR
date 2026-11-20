import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  candidateStatusMap,
  candidateTags,
  messageTemplates,
  recruitmentSettings,
  rejectionReasons,
  rolePermissions,
  roles,
  type Database,
  type Executor,
} from '@solarhr/db';
import { ensureDefaultTemplate } from './internal';
import { defaultCandidateStatus, stageKinds } from './state';

/*
 * Reference data of the pipeline package (WP-14): permissions on the starter roles, the default
 * stage set, rejection reasons, candidate tags, message templates, the friendly status labels and
 * the organisation switches. Everything here is data an HR administrator edits afterwards. The
 * retention period is a demo value, not policy. Idempotent.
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

export async function seedPipelineReference(
  tx: Executor,
  orgId: string,
): Promise<PipelineSeedSummary> {
  let permissions = 0;
  for (const [roleKey, list] of Object.entries(rolePermissionAdditions)) {
    const [role] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, roleKey)));
    if (!role) continue;
    for (const permission of list) {
      await tx
        .insert(rolePermissions)
        .values({
          id: demoId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: role.id,
          permission,
        })
        .onConflictDoNothing();
      permissions += 1;
    }
  }
  await ensureDefaultTemplate(tx, orgId);
  for (const [index, name] of REJECTION_REASONS.entries()) {
    await tx
      .insert(rejectionReasons)
      .values({
        id: demoId(`reason:${index}`),
        orgId,
        key: name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^_|_$/g, ''),
        name,
        position: index,
      })
      .onConflictDoNothing();
  }
  for (const [name, tint] of CANDIDATE_TAGS) {
    await tx
      .insert(candidateTags)
      .values({ id: demoId(`tag:${name}`), orgId, name, tint })
      .onConflictDoNothing();
  }
  for (const t of MESSAGE_TEMPLATES) {
    await tx
      .insert(messageTemplates)
      .values({ id: demoId(`template:${t.key}`), orgId, ...t })
      .onConflictDoNothing();
  }
  for (const kind of stageKinds) {
    await tx
      .insert(candidateStatusMap)
      .values({ orgId, kind, labelKey: defaultCandidateStatus[kind] })
      .onConflictDoNothing();
  }
  // Extraction stays off until an HR administrator turns it on. 24 months is a demo value.
  await tx
    .insert(recruitmentSettings)
    .values({ orgId, extractionEnabled: false, poolRetentionMonths: 24 })
    .onConflictDoNothing();
  return { permissions, templates: MESSAGE_TEMPLATES.length };
}

export async function seedPipeline(db: Database, orgId: string): Promise<PipelineSeedSummary> {
  return db.transaction((tx) => seedPipelineReference(tx, orgId));
}
