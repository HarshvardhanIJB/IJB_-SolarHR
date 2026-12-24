import { definePermissions } from '@solarhr/core';

/*
 * Permissions of recognition, surveys and announcements (WP-51), seeded on the starter roles by
 * reference.ts. No permission reads a single anonymous answer or who gave it: there is no such read.
 */

export const engagementPermissions = definePermissions({
  'engagement.kudos.read': 'See the public feed of thank-you notes and awards',
  'engagement.kudos.give': 'Thank a colleague in public',
  'engagement.kudos.moderate': 'Hide a thank-you note, with a reason',
  'engagement.value.manage': 'Edit the company values and the kinds of award',
  'engagement.award.nominate': 'Nominate a colleague for an award',
  'engagement.award.manage': 'See every nomination and its approval',
  'engagement.survey.answer': 'Answer the surveys you are asked',
  'engagement.survey.manage': 'Write, publish and close surveys',
  'engagement.survey.results': 'Read survey results (never a group smaller than the minimum)',
  'engagement.announcement.read': 'Read the announcements meant for you and acknowledge them',
  'engagement.announcement.manage': 'Write, publish and withdraw announcements',
  'engagement.announcement.track': 'See who has read and acknowledged (your team, or everyone)',
  'engagement.policy.publish': 'Publish a policy to an audience for acknowledgement',
  'engagement.policy.track': 'See who has not acknowledged a policy (your team, or everyone)',
  'engagement.settings.manage': 'Set the smallest survey group, bands and reminders',
});
export type EngagementPermission = keyof typeof engagementPermissions;

type Grant = string | [string, 'team' | 'self'];

/** What everyone who works here holds. */
const OWN: Grant[] = [
  'engagement.kudos.read',
  'engagement.kudos.give',
  'engagement.award.nominate',
  'engagement.survey.answer',
  'engagement.announcement.read',
];

/** A manager also sees who in their own line has not acknowledged. */
const LINE: Grant[] = [
  ...OWN,
  ['engagement.announcement.track', 'team'],
  ['engagement.policy.track', 'team'],
];

const HR_DESK: Grant[] = [
  ...OWN,
  'engagement.kudos.moderate',
  'engagement.value.manage',
  'engagement.award.manage',
  'engagement.survey.manage',
  'engagement.survey.results',
  'engagement.announcement.manage',
  'engagement.announcement.track',
  'engagement.policy.publish',
  'engagement.policy.track',
];

export const ROLE_GRANTS: Record<string, Grant[]> = {
  admin: ['engagement.*'],
  hr_admin: [...HR_DESK, 'engagement.settings.manage'],
  // Often limited to one company: follows who has signed there. What is company-wide is not theirs.
  hr_executive: [...OWN, 'engagement.announcement.track', 'engagement.policy.track'],
  director: [...LINE],
  hiring_manager: [...LINE],
  interviewer: [...OWN],
  payroll: [...OWN],
  employee: [...OWN],
  it_support: [...OWN],
  office_admin: [...OWN],
};
