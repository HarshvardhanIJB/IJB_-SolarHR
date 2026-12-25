import { definePermissions } from '@solarhr/core';

/**
 * Permission catalogue of learning and skills (WP-52). Scope matters: a manager holds the record,
 * confirm, assign and score permissions over their reporting line, HR and the training
 * administrator over the organisation. A trainer needs no permission beyond their own: what they
 * may do with a session comes from being named as its trainer.
 */
export const learningPermissions = definePermissions({
  'learning.self.use':
    'See your own training, certificates and skills; propose them, take courses, join sessions and run the ones you are the trainer of',
  'learning.record.read':
    'See skills, certificates and training of people in scope, the tracking lists and the skill matrix',
  'learning.record.confirm':
    'Confirm or refuse a skill or certificate somebody proposed, and record one for another person',
  'learning.assignment.manage': 'Assign a training to people in scope and put them into sessions',
  'learning.session.manage': 'Plan training sessions and mark attendance for any of them',
  'learning.catalogue.manage':
    'Set up skills, certificates, trainings, courses, rules, requirements, plans, assessments and reminder days',
  'learning.score.read': 'Read assessment scores of people in scope',
});
export type LearningPermission = keyof typeof learningPermissions;

type Grant = string | [string, 'team' | 'self'];

const OWN: Grant[] = [['learning.self.use', 'self']];

/** A manager: their own, and their reporting line's records, confirmations and assignments. */
const MANAGER: Grant[] = [
  ...OWN,
  ['learning.record.read', 'team'],
  ['learning.record.confirm', 'team'],
  ['learning.assignment.manage', 'team'],
  ['learning.score.read', 'team'],
];

/**
 * HR's desk; assessment scores are the training administrator's. The HR executive's seeded login
 * covers one legal entity, so the company-wide set-up and sessions desk are not theirs.
 */
const HR_DESK: Grant[] = [
  ...OWN,
  'learning.record.read',
  'learning.record.confirm',
  'learning.assignment.manage',
];

/** Company-wide: catalogues, rules, settings and every session. Needs an organisation-wide grant. */
const COMPANY: Grant[] = ['learning.session.manage', 'learning.catalogue.manage'];

/** Permission keys the seed grants to each starter role ([key, scopeLimit] caps the scope). */
export const ROLE_GRANTS: Record<string, Grant[]> = {
  admin: ['learning.*'],
  // The training administrator: HR's desk, the set-up, the sessions and the scores.
  hr_admin: [...HR_DESK, ...COMPANY, 'learning.score.read'],
  hr_executive: HR_DESK,
  director: MANAGER,
  hiring_manager: MANAGER,
  interviewer: OWN,
  payroll: OWN,
  employee: OWN,
  it_support: OWN,
  office_admin: OWN,
};
