import { definePermissions } from '@solarhr/core';

/**
 * Permission catalogue of the performance module (WP-50). Seeded onto the starter roles by `seed.ts`
 * (this module never edits core's seed). Scope matters: goals and reviews are read at the person's
 * own scope, a manager's at team scope, HR's wider. Who sees which part of a review is decided by
 * the services (`pure/visibility.ts`), never by a permission alone.
 */
export const performancePermissions = definePermissions({
  'performance.goal.read':
    'See goals of people in scope (own, team or wider); company goals are visible to everyone',
  'performance.goal.manage': 'Set and change goals of people in scope, and check in on them',
  'performance.goal.org.manage': 'Set company and department goals',
  'performance.cycle.read': 'See review cycles, their set-up and progress',
  'performance.cycle.manage': 'Create, set up and open review cycles; change the population',
  'performance.cycle.release': 'Release the results of a cycle and amend a released review',
  'performance.review.own': 'Write your own review, nominate peers and read your released result',
  'performance.review.team': 'Write the manager review and approve peers for people in scope',
  'performance.review.read': 'Read reviews and their progress for people in scope',
  'performance.peer.give': 'Give the peer feedback you were asked for',
  'performance.calibration.read':
    'See calibration and the rating distribution (HR, or your own line)',
  'performance.calibration.adjust': 'Change a rating in calibration, with a reason',
  'performance.feedback.give': 'Give feedback to a colleague',
  'performance.feedback.read':
    'Read the feedback you gave and received, and what is shared with you',
  'performance.oneonone.manage': 'Keep 1:1 notes with the people you meet',
});
export type PerformancePermission = keyof typeof performancePermissions;

type Grant = string | [string, 'team' | 'self'];

/** What everyone who works holds, at their own scope. */
const OWN: Grant[] = [
  ['performance.goal.read', 'self'],
  ['performance.goal.manage', 'self'],
  'performance.review.own',
  'performance.peer.give',
  'performance.feedback.give',
  ['performance.feedback.read', 'self'],
  ['performance.oneonone.manage', 'self'],
];

/** HR's desk: goals, cycles, reviews and calibration across the organisation (their own rights as everyone). */
const HR_DESK: Grant[] = [
  'performance.goal.read',
  'performance.goal.manage',
  'performance.goal.org.manage',
  'performance.cycle.read',
  'performance.cycle.manage',
  'performance.review.read',
  'performance.calibration.read',
  'performance.review.own',
  'performance.peer.give',
  'performance.feedback.give',
  ['performance.feedback.read', 'self'],
  ['performance.oneonone.manage', 'self'],
];

/** Permission keys the seed grants to each starter role ([key, scopeLimit] caps the scope). */
export const ROLE_GRANTS: Record<string, Grant[]> = {
  admin: ['performance.*'],
  hr_admin: [...HR_DESK, 'performance.cycle.release', 'performance.calibration.adjust'],
  hr_executive: [...HR_DESK],
  // A director manages managers: their line's reviews and calibration, like any manager's.
  director: [
    'performance.goal.read',
    'performance.goal.org.manage',
    'performance.cycle.read',
    ['performance.review.team', 'team'],
    ['performance.review.read', 'team'],
    ['performance.calibration.read', 'team'],
    ['performance.feedback.read', 'team'],
    ['performance.oneonone.manage', 'team'],
    ...OWN.filter(
      (g) =>
        typeof g === 'string' ||
        !['performance.feedback.read', 'performance.oneonone.manage'].includes(g[0]),
    ),
  ],
  hiring_manager: [
    ['performance.goal.read', 'team'],
    ['performance.goal.manage', 'team'],
    ['performance.review.team', 'team'],
    ['performance.review.read', 'team'],
    ['performance.calibration.read', 'team'],
    ['performance.feedback.read', 'team'],
    ['performance.oneonone.manage', 'team'],
    'performance.review.own',
    'performance.peer.give',
    'performance.feedback.give',
  ],
  interviewer: [...OWN],
  payroll: [...OWN],
  employee: [...OWN],
};
