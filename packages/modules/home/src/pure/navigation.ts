/*
 * The navigation, built from what the signed-in person may open. One registry lists every entry of
 * the staff app with the permission(s) that open it; `buildNavigation` keeps the entries the person
 * holds and drops empty groups. Pure: the web app turns ids into words and icons, and a database
 * test proves that every entry shown opens and every entry hidden is refused by the server.
 *
 * A permission is "held" when a grant covers it (wildcards included). `wide` means held at a scope
 * wider than the person's own record (team, department, entity or all): a self-only grant opens
 * "my" screens but not a team screen.
 */

export const NAV_GROUPS = [
  'my_space',
  'team',
  'organisation',
  'hiring',
  'people',
  'time',
  'pay',
  'settings',
] as const;
export type NavGroupId = (typeof NAV_GROUPS)[number];

export interface NavGrant {
  permission: string;
  scopeType: string;
}

/** What the navigation is built from: grants plus two facts only the live data knows. */
export interface NavAccess {
  grants: readonly NavGrant[];
  /** The person has people reporting to them (read live from seats). */
  hasReports: boolean;
  /** The login is linked to a person record. */
  hasPerson: boolean;
}

export interface NavEntryDef {
  id: string;
  group: NavGroupId;
  href: string;
  /** Held at any scope. Empty with no `wideAnyOf` means every signed-in staff member. */
  anyOf?: readonly string[];
  /** Held at a scope wider than self. */
  wideAnyOf?: readonly string[];
  /** Needs people reporting to the person. */
  needsReports?: boolean;
  /** Needs a linked person record. */
  needsPerson?: boolean;
  /** Match nested paths as active (default true). */
  matchPrefix?: boolean;
}

/** Entries in the order they are shown inside their group. */
export const NAV_ENTRIES: readonly NavEntryDef[] = [
  // My space
  { id: 'home', group: 'my_space', href: '/staff', matchPrefix: false },
  { id: 'approvals', group: 'my_space', href: '/staff/approvals' },
  {
    id: 'my-attendance',
    group: 'my_space',
    href: '/staff/attendance',
    anyOf: ['attendance.punch.self'],
    matchPrefix: false,
  },
  {
    id: 'my-leave',
    group: 'my_space',
    href: '/staff/leave',
    anyOf: ['leave.balance.read'],
    matchPrefix: false,
  },
  {
    id: 'my-record',
    group: 'my_space',
    href: '/staff/me',
    // The screen is the person's own record, which the server opens only to a grant that reads a
    // person record (an employee holds it at their own scope). Someone who has left holds none.
    anyOf: ['people.profile.read', 'people.profile.basic.read'],
    needsPerson: true,
    matchPrefix: false,
  },
  { id: 'my-assets', group: 'my_space', href: '/staff/me/assets', needsPerson: true },
  {
    id: 'my-exit',
    group: 'my_space',
    href: '/staff/me/exit',
    anyOf: ['offboarding.exit.own'],
    needsPerson: true,
  },
  {
    id: 'my-payslips',
    group: 'my_space',
    href: '/staff/me/payslips',
    anyOf: ['payroll.payslip.own'],
    needsPerson: true,
  },
  {
    id: 'my-claims',
    group: 'my_space',
    href: '/staff/me/claims',
    anyOf: ['expenses.claim.create'],
    needsPerson: true,
  },
  {
    id: 'my-goals',
    group: 'my_space',
    href: '/staff/performance/goals',
    anyOf: ['performance.goal.read'],
    needsPerson: true,
  },
  {
    id: 'my-review',
    group: 'my_space',
    href: '/staff/performance/reviews/mine',
    anyOf: ['performance.review.own'],
    needsPerson: true,
  },
  {
    id: 'my-feedback',
    group: 'my_space',
    href: '/staff/performance/feedback',
    anyOf: ['performance.feedback.give'],
    needsPerson: true,
  },
  {
    id: 'one-on-ones',
    group: 'my_space',
    href: '/staff/performance/one-on-ones',
    anyOf: ['performance.oneonone.manage'],
    needsPerson: true,
  },
  // Team
  { id: 'team', group: 'team', href: '/staff/team', needsReports: true },
  {
    id: 'team-attendance',
    group: 'team',
    href: '/staff/attendance/team',
    wideAnyOf: ['attendance.record.read'],
  },
  { id: 'team-leave', group: 'team', href: '/staff/leave/team', wideAnyOf: ['leave.request.read'] },
  {
    id: 'verification',
    group: 'team',
    href: '/staff/attendance/verification',
    anyOf: ['period.verify.team'],
  },
  {
    id: 'team-reviews',
    group: 'team',
    href: '/staff/performance/team',
    wideAnyOf: ['performance.review.team', 'performance.review.read'],
  },
  {
    id: 'calibration',
    group: 'team',
    href: '/staff/performance/calibration',
    anyOf: ['performance.calibration.read'],
  },
  // Organisation
  { id: 'company', group: 'organisation', href: '/staff/company', matchPrefix: false },
  {
    id: 'org-chart',
    group: 'organisation',
    href: '/staff/organisation/chart',
    anyOf: ['org.position.read'],
  },
  {
    id: 'headcount',
    group: 'organisation',
    href: '/staff/organisation/headcount',
    anyOf: ['org.position.read'],
  },
  {
    id: 'positions',
    group: 'organisation',
    href: '/staff/organisation',
    anyOf: ['org.position.read'],
    matchPrefix: false,
  },
  {
    id: 'assets',
    group: 'organisation',
    href: '/staff/assets',
    wideAnyOf: ['assets.register.read'],
  },
  {
    id: 'celebrations',
    group: 'organisation',
    href: '/staff/company/celebrations',
    anyOf: ['people.celebrations.read'],
  },
  // Hiring
  {
    id: 'requisitions',
    group: 'hiring',
    href: '/staff/hiring/requisitions',
    anyOf: ['recruitment.requisition.read'],
  },
  {
    id: 'openings',
    group: 'hiring',
    href: '/staff/hiring/openings',
    anyOf: ['recruitment.opening.read'],
  },
  {
    id: 'candidates',
    group: 'hiring',
    href: '/staff/hiring/candidates',
    anyOf: ['recruitment.application.read'],
  },
  {
    id: 'interviews',
    group: 'hiring',
    href: '/staff/hiring/interviews',
    anyOf: ['recruitment.interview.read'],
    matchPrefix: false,
  },
  {
    id: 'my-interviews',
    group: 'hiring',
    href: '/staff/hiring/my-interviews',
    anyOf: ['recruitment.interview.participate'],
  },
  { id: 'offers', group: 'hiring', href: '/staff/hiring/offers', anyOf: ['offers.offer.read'] },
  {
    id: 'onboarding',
    group: 'hiring',
    href: '/staff/hiring/onboarding',
    anyOf: ['onboarding.case.read'],
  },
  // People
  {
    id: 'directory',
    group: 'people',
    href: '/staff/people',
    wideAnyOf: ['people.profile.read', 'people.profile.basic.read'],
    matchPrefix: false,
  },
  {
    id: 'joining',
    group: 'people',
    href: '/staff/joining',
    anyOf: ['joining.record.read'],
    matchPrefix: false,
  },
  {
    id: 'probation',
    group: 'people',
    href: '/staff/people/probation',
    anyOf: ['joining.probation.read'],
  },
  { id: 'moves', group: 'people', href: '/staff/people/moves', anyOf: ['movements.move.read'] },
  {
    id: 'record-changes',
    group: 'people',
    href: '/staff/people/changes',
    wideAnyOf: ['people.profile.manage'],
  },
  {
    id: 'exits',
    group: 'people',
    href: '/staff/people/exits',
    wideAnyOf: ['offboarding.case.read', 'offboarding.resignation.review'],
  },
  {
    id: 'exit-clearance',
    group: 'people',
    href: '/staff/people/exits/clearance',
    anyOf: [
      'offboarding.clearance.it',
      'offboarding.clearance.admin',
      'offboarding.clearance.finance',
      'offboarding.clearance.hr',
    ],
  },
  {
    id: 'review-cycles',
    group: 'people',
    href: '/staff/performance/cycles',
    anyOf: ['performance.cycle.read'],
  },
  {
    id: 'compensation',
    group: 'people',
    href: '/staff/compensation',
    anyOf: ['compensation.structure.read', 'compensation.pay.read'],
  },
  // Time
  {
    id: 'regularisations',
    group: 'time',
    href: '/staff/attendance/regularisations',
    wideAnyOf: ['attendance.regularisation.read'],
  },
  {
    id: 'holiday-work',
    group: 'time',
    href: '/staff/attendance/holiday-work',
    wideAnyOf: ['attendance.holiday_work.read'],
  },
  {
    id: 'periods',
    group: 'time',
    href: '/staff/attendance/periods',
    anyOf: ['period.period.read', 'period.verify.line'],
  },
  {
    id: 'leave-requests',
    group: 'time',
    href: '/staff/leave/requests',
    wideAnyOf: ['leave.request.read'],
  },
  { id: 'holidays', group: 'time', href: '/staff/leave/holidays', anyOf: ['leave.holiday.manage'] },
  {
    id: 'rosters',
    group: 'time',
    href: '/staff/attendance/rosters',
    anyOf: ['attendance.roster.read'],
  },
  // Pay
  {
    id: 'payroll',
    group: 'pay',
    href: '/staff/payroll',
    anyOf: ['payroll.run.read'],
    matchPrefix: true,
  },
  {
    id: 'expenses',
    group: 'pay',
    href: '/staff/expenses',
    anyOf: ['expenses.claim.verify', 'expenses.claim.pay', 'expenses.spend.read'],
  },
  {
    id: 'cost-reports',
    group: 'pay',
    href: '/staff/payroll/reports',
    anyOf: ['payroll.cost.read'],
  },
  {
    id: 'compliance',
    group: 'pay',
    href: '/staff/compliance',
    anyOf: ['statutory.calendar.read'],
    matchPrefix: true,
  },
  {
    id: 'settlements',
    group: 'pay',
    href: '/staff/payroll/settlements',
    anyOf: ['settlements.settlement.read'],
    matchPrefix: true,
  },
  {
    id: 'bonus',
    group: 'pay',
    href: '/staff/payroll/bonus',
    anyOf: ['settlements.bonus.read'],
    matchPrefix: true,
  },
  {
    id: 'gratuity',
    group: 'pay',
    href: '/staff/payroll/gratuity',
    anyOf: ['settlements.gratuity.read'],
  },
  // Settings
  { id: 'rules', group: 'settings', href: '/staff/settings/rules', anyOf: ['rules.pack.read'] },
  { id: 'grades', group: 'settings', href: '/staff/settings/grades', anyOf: ['org.grade.manage'] },
  { id: 'security', group: 'settings', href: '/staff/account/security' },
];

/**
 * The screens inside the hiring section, as the strip along the top of each of them and the search
 * palette offer them. Each is offered only to a person who holds what that screen's own read needs
 * (the read permission of the resource it lists), so nobody is led to a refusal. The same words as
 * the module's resources: a database test opens every screen's read as people with and without the
 * permission and compares it with this list.
 */
export interface HiringLinkDef {
  id: string;
  href: string;
  /** Held at any scope: the screen applies the scope itself. */
  anyOf: readonly string[];
  /** Shown as a tab in the section strip (the rest are only palette commands). */
  tab: boolean;
}

export const HIRING_LINKS: readonly HiringLinkDef[] = [
  {
    id: 'requisitions',
    href: '/staff/hiring/requisitions',
    anyOf: ['recruitment.requisition.read'],
    tab: true,
  },
  {
    id: 'openings',
    href: '/staff/hiring/openings',
    anyOf: ['recruitment.opening.read'],
    tab: true,
  },
  {
    id: 'candidates',
    href: '/staff/hiring/candidates',
    anyOf: ['recruitment.application.read'],
    tab: true,
  },
  {
    id: 'interviews',
    href: '/staff/hiring/interviews',
    anyOf: ['recruitment.interview.read'],
    tab: true,
  },
  {
    id: 'myInterviews',
    href: '/staff/hiring/my-interviews',
    anyOf: ['recruitment.interview.participate'],
    tab: true,
  },
  { id: 'pool', href: '/staff/hiring/talent-pool', anyOf: ['recruitment.pool.read'], tab: true },
  {
    id: 'jd',
    href: '/staff/hiring/job-descriptions',
    anyOf: ['recruitment.jd.read'],
    tab: true,
  },
  { id: 'offers', href: '/staff/hiring/offers', anyOf: ['offers.offer.read'], tab: true },
  {
    id: 'onboarding',
    href: '/staff/hiring/onboarding',
    anyOf: ['onboarding.case.read'],
    tab: true,
  },
  { id: 'sources', href: '/staff/hiring/sources', anyOf: ['recruitment.source.read'], tab: true },
  {
    id: 'settings',
    href: '/staff/hiring/pipeline-settings',
    anyOf: ['recruitment.pipeline.settings'],
    tab: true,
  },
  {
    id: 'interviewSettings',
    href: '/staff/hiring/interview-settings',
    anyOf: ['recruitment.interview.settings'],
    tab: true,
  },
  {
    id: 'newRequisition',
    href: '/staff/hiring/requisitions/new',
    anyOf: ['recruitment.requisition.create'],
    tab: false,
  },
];

/** Ids of the hiring screens this person may open, in the section's order. */
export function visibleHiringLinks(access: Pick<NavAccess, 'grants'>): string[] {
  return HIRING_LINKS.filter((link) =>
    link.anyOf.some((permission) =>
      access.grants.some((grant) => covers(grant.permission, permission)),
    ),
  ).map((link) => link.id);
}

/** Whether the person may search colleagues: a grant that reads a person record, at any scope. */
export function canSearchPeople(access: Pick<NavAccess, 'grants'>): boolean {
  return ['people.profile.read', 'people.profile.basic.read'].some((permission) =>
    access.grants.some((grant) => covers(grant.permission, permission)),
  );
}

function covers(granted: string, wanted: string): boolean {
  if (granted === '*' || granted === wanted) return true;
  return granted.endsWith('.*') && wanted.startsWith(granted.slice(0, -1));
}

export function holds(access: NavAccess, permission: string, wide = false): boolean {
  return access.grants.some(
    (grant) => covers(grant.permission, permission) && (!wide || grant.scopeType !== 'self'),
  );
}

export function entryVisible(entry: NavEntryDef, access: NavAccess): boolean {
  if (entry.needsReports && !access.hasReports) return false;
  if (entry.needsPerson && !access.hasPerson) return false;
  const any = entry.anyOf ?? [];
  const wide = entry.wideAnyOf ?? [];
  if (any.length === 0 && wide.length === 0) return true;
  return (
    any.some((permission) => holds(access, permission)) ||
    wide.some((permission) => holds(access, permission, true))
  );
}

export interface NavGroup {
  id: NavGroupId;
  entries: NavEntryDef[];
}

export function buildNavigation(access: NavAccess, extra: readonly NavEntryDef[] = []): NavGroup[] {
  const all = [...NAV_ENTRIES, ...extra];
  return NAV_GROUPS.map((id) => ({
    id,
    entries: all.filter((entry) => entry.group === id && entryVisible(entry, access)),
  })).filter((group) => group.entries.length > 0);
}

/**
 * The groups for a list of entry ids the server already decided (so the page never carries the
 * person's permissions): registry order, empty groups dropped. Extra entries (the demo's
 * suggestions page) are added when named in `ids`.
 */
export function navigationFromIds(
  ids: readonly string[],
  extra: readonly NavEntryDef[] = [],
): NavGroup[] {
  const wanted = new Set(ids);
  const all = [...NAV_ENTRIES, ...extra];
  return NAV_GROUPS.map((id) => ({
    id,
    entries: all.filter((entry) => entry.group === id && wanted.has(entry.id)),
  })).filter((group) => group.entries.length > 0);
}

/** Ids of the entries shown, flat, in display order. */
export function visibleEntryIds(access: NavAccess, extra: readonly NavEntryDef[] = []): string[] {
  return buildNavigation(access, extra).flatMap((group) => group.entries.map((entry) => entry.id));
}

/**
 * The entries on the phone's bottom bar (the rest go under "More"): home, the inbox, then the most
 * used of what the person has, at most four. A person with a team gets "Team", everyone else their
 * attendance (the most frequent employee action), then leave.
 */
export function phoneBarIds(shown: readonly string[]): string[] {
  const wanted = ['home', 'approvals', 'team', 'my-attendance', 'my-leave', 'company'];
  return wanted.filter((id) => shown.includes(id)).slice(0, 4);
}
