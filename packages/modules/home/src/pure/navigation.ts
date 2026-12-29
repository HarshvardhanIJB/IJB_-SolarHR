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
  /** The setting asks this person for a timesheet (or they have recent weeks). */
  fillsTimesheet?: boolean;
  /** The person holds a petty cash float (read live from the floats). */
  isCustodian?: boolean;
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
  /** Needs the timesheet setting to ask the person. */
  needsTimesheet?: boolean;
  /** Also shown, whatever `anyOf` says, to a login linked to a person record (a colleague). */
  orPerson?: boolean;
  /** Also shown to the custodian of a petty cash float, whose grant covers only their own. */
  orCustodian?: boolean;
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
    id: 'my-timesheet',
    group: 'my_space',
    href: '/staff/timesheets',
    anyOf: ['timesheets.week.submit'],
    needsPerson: true,
    needsTimesheet: true,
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
  // Pay revision letters of the signed-in person (the read gives only their own).
  { id: 'my-letters', group: 'my_space', href: '/staff/me/letters', needsPerson: true },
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
    id: 'my-tax',
    group: 'my_space',
    href: '/staff/me/tax',
    anyOf: ['tax.declaration.own'],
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
    id: 'my-trips',
    group: 'my_space',
    href: '/staff/me/trips',
    anyOf: ['travel.trip.create'],
    needsPerson: true,
  },
  {
    id: 'my-loans',
    group: 'my_space',
    href: '/staff/me/loans',
    anyOf: ['loans.loan.request'],
    needsPerson: true,
  },
  // Recognition, surveys and announcements: the feed is everyone's; the two others are a person's own.
  {
    id: 'recognition',
    group: 'my_space',
    href: '/staff/recognition',
    anyOf: ['engagement.kudos.read'],
  },
  {
    id: 'my-surveys',
    group: 'my_space',
    href: '/staff/surveys',
    anyOf: ['engagement.survey.answer'],
    needsPerson: true,
    matchPrefix: false,
  },
  {
    id: 'announcements',
    group: 'my_space',
    href: '/staff/announcements',
    anyOf: ['engagement.announcement.read'],
    needsPerson: true,
    matchPrefix: false,
  },
  {
    id: 'my-incentives',
    group: 'my_space',
    href: '/staff/me/incentives',
    anyOf: ['incentives.statement.own'],
    needsPerson: true,
  },
  {
    id: 'my-benefits',
    group: 'my_space',
    href: '/staff/me/benefits',
    anyOf: ['benefits.self.manage'],
    needsPerson: true,
    matchPrefix: true,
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
  { id: 'my-help', group: 'my_space', href: '/staff/help', anyOf: ['helpdesk.case.read'] },
  {
    id: 'my-learning',
    group: 'my_space',
    href: '/staff/learning',
    anyOf: ['learning.self.use'],
    needsPerson: true,
    matchPrefix: false,
  },
  {
    id: 'confidential',
    group: 'my_space',
    href: '/staff/confidential',
    // Everyone may raise a concern in confidence, so the entry says nothing about who is a party to what.
    anyOf: ['confidential.case.read'],
  },
  { id: 'team', group: 'team', href: '/staff/team', needsReports: true },
  { id: 'team-trips', group: 'team', href: '/staff/travel', wideAnyOf: ['travel.trip.read'] },
  {
    id: 'team-incentives',
    group: 'team',
    href: '/staff/incentives/team',
    anyOf: ['incentives.team.read'],
    needsReports: true,
  },
  {
    id: 'team-attendance',
    group: 'team',
    href: '/staff/attendance/team',
    wideAnyOf: ['attendance.record.read'],
  },
  { id: 'team-leave', group: 'team', href: '/staff/leave/team', wideAnyOf: ['leave.request.read'] },
  {
    id: 'team-timesheets',
    group: 'team',
    href: '/staff/timesheets/approvals',
    wideAnyOf: ['timesheets.week.read'],
  },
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
  // A colleague's page (joiners, holidays, policies): for anyone linked to a person, or holding the
  // colleague read every staff role has; never for a login that is neither (an external committee
  // member, a login whose roles were all taken away).
  {
    id: 'company',
    group: 'organisation',
    href: '/staff/company',
    matchPrefix: false,
    anyOf: ['people.celebrations.read'],
    orPerson: true,
  },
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
  // Numbers and lists (WP-60): a dashboard for the roles that have one, reports for those who open any.
  {
    id: 'dashboard',
    group: 'organisation',
    href: '/staff/dashboard',
    anyOf: [
      'reports.dashboard.hr',
      'reports.dashboard.director',
      'reports.dashboard.manager',
      'reports.dashboard.payroll',
    ],
  },
  { id: 'reports', group: 'organisation', href: '/staff/reports', anyOf: ['reports.report.read'] },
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
  {
    id: 'hiring-analytics',
    group: 'hiring',
    href: '/staff/hiring/analytics',
    anyOf: ['recruitment.analytics.read'],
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
  { id: 'vault', group: 'people', href: '/staff/vault', anyOf: ['vault.file.read'] },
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
    id: 'survey-manage',
    group: 'people',
    href: '/staff/surveys/manage',
    anyOf: ['engagement.survey.manage'],
  },
  {
    id: 'announcement-manage',
    group: 'people',
    href: '/staff/announcements/manage',
    wideAnyOf: ['engagement.announcement.track'],
  },
  {
    id: 'policy-signoffs',
    group: 'people',
    href: '/staff/announcements/policies',
    wideAnyOf: ['engagement.policy.track'],
  },
  {
    id: 'compensation',
    group: 'people',
    href: '/staff/compensation',
    anyOf: ['compensation.structure.read', 'compensation.pay.read'],
  },
  {
    id: 'increments',
    group: 'people',
    href: '/staff/compensation/increments',
    anyOf: ['compensation.increment.read'],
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
  {
    id: 'timesheet-reports',
    group: 'time',
    href: '/staff/timesheets/reports',
    anyOf: ['timesheets.report.read'],
  },
  {
    id: 'timesheet-projects',
    group: 'time',
    href: '/staff/timesheets/projects',
    anyOf: ['timesheets.project.manage'],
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
    id: 'opening-pay',
    group: 'pay',
    href: '/staff/payroll/opening',
    anyOf: ['opening_pay.figures.read'],
    matchPrefix: true,
  },
  {
    id: 'expenses',
    group: 'pay',
    href: '/staff/expenses',
    anyOf: ['expenses.claim.verify', 'expenses.claim.pay', 'expenses.spend.read'],
  },
  {
    id: 'petty-cash',
    group: 'pay',
    href: '/staff/petty-cash',
    wideAnyOf: ['pettycash.float.read'],
    orCustodian: true,
    matchPrefix: true,
  },
  {
    id: 'loans',
    group: 'pay',
    href: '/staff/loans',
    anyOf: ['loans.loan.disburse', 'loans.loan.raise', 'loans.change.request'],
    matchPrefix: true,
  },
  {
    id: 'incentives',
    group: 'pay',
    href: '/staff/incentives',
    anyOf: ['incentives.scheme.read', 'incentives.cycle.read', 'incentives.input.read'],
  },
  {
    id: 'benefits',
    group: 'pay',
    href: '/staff/benefits',
    anyOf: ['benefits.enrolment.read'],
    matchPrefix: true,
  },
  {
    id: 'tax-proofs',
    group: 'pay',
    href: '/staff/tax/verify',
    anyOf: ['tax.declaration.verify'],
  },
  {
    id: 'tax-settings',
    group: 'pay',
    href: '/staff/tax/settings',
    anyOf: ['tax.window.read'],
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
  // Help desk and committees
  {
    id: 'training-tracking',
    group: 'people',
    href: '/staff/learning/tracking',
    wideAnyOf: ['learning.record.read'],
  },
  {
    id: 'certifications',
    group: 'people',
    href: '/staff/learning/certifications',
    wideAnyOf: ['learning.record.read'],
  },
  {
    id: 'skill-matrix',
    group: 'people',
    href: '/staff/learning/matrix',
    wideAnyOf: ['learning.record.read'],
  },
  {
    id: 'help-queue',
    group: 'people',
    href: '/staff/help/queue',
    anyOf: ['helpdesk.case.work'],
  },
  // Settings
  { id: 'rules', group: 'settings', href: '/staff/settings/rules', anyOf: ['rules.pack.read'] },
  {
    id: 'recognition-settings',
    group: 'settings',
    href: '/staff/recognition/settings',
    anyOf: ['engagement.value.manage'],
  },
  { id: 'grades', group: 'settings', href: '/staff/settings/grades', anyOf: ['org.grade.manage'] },
  {
    id: 'go-live',
    group: 'settings',
    href: '/staff/settings/go-live',
    anyOf: ['go_live.checklist.read'],
  },
  {
    id: 'backup',
    group: 'settings',
    href: '/staff/settings/backup',
    anyOf: ['backup.status.read'],
  },
  {
    id: 'company-setup',
    group: 'settings',
    href: '/staff/settings/company',
    anyOf: ['core.entity.manage'],
  },
  {
    id: 'timesheet-settings',
    group: 'settings',
    href: '/staff/settings/timesheets',
    anyOf: ['timesheets.settings.manage'],
  },
  {
    id: 'access',
    group: 'settings',
    href: '/staff/settings/access',
    anyOf: ['core.user.manage', 'core.role.manage'],
  },
  { id: 'roles', group: 'settings', href: '/staff/settings/roles', anyOf: ['core.role.read'] },
  {
    id: 'learning-setup',
    group: 'settings',
    href: '/staff/settings/learning',
    anyOf: ['learning.catalogue.manage'],
  },
  {
    id: 'help-settings',
    group: 'settings',
    href: '/staff/settings/help',
    anyOf: ['helpdesk.category.manage'],
  },
  {
    id: 'committees',
    group: 'settings',
    href: '/staff/settings/committees',
    anyOf: ['confidential.committee.manage'],
  },
  {
    id: 'automation',
    group: 'settings',
    href: '/staff/settings/automation',
    anyOf: ['automation.rule.read'],
  },
  { id: 'security', group: 'settings', href: '/staff/account/security' },
  { id: 'my-access', group: 'settings', href: '/staff/account/access' },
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
  /** Also a command in the search palette: the group it is listed under and its label (message keys). */
  palette?: { group: string; labelKey: string };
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
  {
    id: 'pool',
    href: '/staff/hiring/talent-pool',
    anyOf: ['recruitment.pool.read'],
    tab: true,
    palette: { group: 'hiring.nav.hiring', labelKey: 'pipeline.nav.pool' },
  },
  {
    id: 'jd',
    href: '/staff/hiring/job-descriptions',
    anyOf: ['recruitment.jd.read'],
    tab: true,
    palette: { group: 'hiring.nav.hiring', labelKey: 'hiring.nav.jd' },
  },
  { id: 'offers', href: '/staff/hiring/offers', anyOf: ['offers.offer.read'], tab: true },
  {
    id: 'onboarding',
    href: '/staff/hiring/onboarding',
    anyOf: ['onboarding.case.read'],
    tab: true,
  },
  {
    id: 'analytics',
    href: '/staff/hiring/analytics',
    anyOf: ['recruitment.analytics.read'],
    tab: true,
  },
  {
    id: 'sources',
    href: '/staff/hiring/sources',
    anyOf: ['recruitment.source.read'],
    tab: true,
    palette: { group: 'hiring.nav.hiring', labelKey: 'hiring.nav.sources' },
  },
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
    palette: { group: 'hiring.nav.hiring', labelKey: 'hiring.nav.newRequisition' },
  },
];

/**
 * The other screens the search palette offers beyond the sidebar's own entries. Each is offered only
 * to a person who holds what that screen's own read needs (the permission the procedure behind its
 * first query asks for), not what the sidebar entry it hangs under asks: a person with the entry may
 * lack the permission of a screen below it. `wide`: held at a scope wider than the person's own.
 */
export interface PaletteLinkDef {
  id: string;
  href: string;
  anyOf: readonly string[];
  wide?: boolean;
  /** Held org-wide (scope "all"): the screen's read refuses a grant limited to an entity or a team. */
  orgWide?: boolean;
  /** Message keys: the group the command is listed under and its label. */
  group: string;
  labelKey: string;
}

export const PALETTE_LINKS: readonly PaletteLinkDef[] = [
  {
    id: 'new-trip',
    href: '/staff/me/trips/new',
    anyOf: ['travel.trip.create'],
    group: 'travel.me.title',
    labelKey: 'travel.me.newTrip',
  },
  {
    id: 'departments',
    href: '/staff/organisation/departments',
    anyOf: ['core.department.read'],
    group: 'org.nav.organisation',
    labelKey: 'org.nav.departments',
  },
  {
    id: 'changes',
    href: '/staff/organisation/changes',
    anyOf: ['org.position.read'],
    group: 'org.nav.organisation',
    labelKey: 'org.nav.changes',
  },
  {
    id: 'import',
    href: '/staff/organisation/import',
    anyOf: ['org.import.read'],
    orgWide: true,
    group: 'org.nav.organisation',
    labelKey: 'org.nav.import',
  },
  {
    id: 'company-locations',
    href: '/staff/settings/locations',
    anyOf: ['core.location.manage'],
    group: 'company.nav.section',
    labelKey: 'company.nav.locations',
  },
  {
    id: 'company-limits',
    href: '/staff/settings/approval-limits',
    anyOf: ['approvals.workflow.manage'],
    group: 'company.nav.section',
    labelKey: 'company.nav.limits',
  },
  {
    id: 'company-overtime',
    href: '/staff/settings/overtime',
    anyOf: ['core.entity.manage'],
    group: 'company.nav.section',
    labelKey: 'company.nav.overtime',
  },
  {
    id: 'company-document-types',
    href: '/staff/settings/document-types',
    anyOf: ['documents.type.manage'],
    group: 'company.nav.section',
    labelKey: 'company.nav.documentTypes',
  },
  {
    id: 'designations',
    href: '/staff/settings/designations',
    anyOf: ['org.designation.read'],
    group: 'org.nav.organisation',
    labelKey: 'org.nav.designations',
  },
  {
    id: 'cost-centres',
    href: '/staff/settings/cost-centres',
    anyOf: ['org.cost_centre.read'],
    group: 'org.nav.organisation',
    labelKey: 'org.nav.costCentres',
  },
  {
    id: 'structures',
    href: '/staff/compensation/structures',
    anyOf: ['compensation.structure.read'],
    group: 'compensation.nav.compensation',
    labelKey: 'compensation.nav.structures',
  },
  {
    id: 'policy',
    href: '/staff/compensation/policy',
    anyOf: ['compensation.policy.read'],
    group: 'compensation.nav.compensation',
    labelKey: 'compensation.nav.policy',
  },
  {
    id: 'revisions',
    href: '/staff/compensation/revisions',
    anyOf: ['compensation.revision.read'],
    group: 'compensation.nav.compensation',
    labelKey: 'compensation.nav.revisions',
  },
  {
    id: 'assignments',
    href: '/staff/compensation/assignments',
    anyOf: ['compensation.pay.read'],
    group: 'compensation.nav.compensation',
    labelKey: 'compensation.nav.assignments',
  },
  {
    id: 'expenses-verify',
    href: '/staff/expenses/verify',
    anyOf: ['expenses.claim.verify'],
    group: 'expenses.dashboard.title',
    labelKey: 'expenses.dashboard.linkVerify',
  },
  {
    id: 'expenses-payments',
    href: '/staff/expenses/payments',
    anyOf: ['expenses.claim.pay'],
    group: 'expenses.dashboard.title',
    labelKey: 'expenses.dashboard.linkPayments',
  },
  {
    id: 'expenses-claims',
    href: '/staff/expenses/claims',
    anyOf: ['expenses.claim.read'],
    wide: true,
    group: 'expenses.dashboard.title',
    labelKey: 'expenses.dashboard.linkClaims',
  },
  {
    id: 'expenses-settings',
    href: '/staff/expenses/settings',
    anyOf: ['expenses.claim.verify', 'expenses.claim.pay', 'expenses.spend.read'],
    group: 'expenses.dashboard.title',
    labelKey: 'expenses.dashboard.linkSettings',
  },
  {
    id: 'bank-layouts',
    href: '/staff/payroll/settings/bank-layouts',
    anyOf: ['payroll.bankfile.read'],
    group: 'payrollRun.nav.payroll',
    labelKey: 'payrollOutputs.settingsNav.layouts',
  },
  {
    id: 'ledgers',
    href: '/staff/payroll/settings/ledgers',
    anyOf: ['payroll.journal.read'],
    group: 'payrollRun.nav.payroll',
    labelKey: 'payrollOutputs.settingsNav.ledgers',
  },
  {
    id: 'compliance-registers',
    href: '/staff/compliance/registers',
    anyOf: ['statutory.register.read'],
    group: 'statutory.nav.compliance',
    labelKey: 'statutory.nav.registers',
  },
  {
    id: 'compliance-settings',
    href: '/staff/compliance/settings',
    anyOf: ['statutory.calendar.read'],
    group: 'statutory.nav.compliance',
    labelKey: 'statutory.nav.settings',
  },
  {
    id: 'groups',
    href: '/staff/payroll/groups',
    anyOf: ['payroll.group.read'],
    group: 'payrollRun.nav.payroll',
    labelKey: 'payrollRun.nav.groups',
  },
  {
    id: 'payroll-settings',
    href: '/staff/payroll/settings',
    anyOf: ['payroll.adjustment.read'],
    group: 'payrollRun.nav.payroll',
    labelKey: 'payrollRun.nav.settings',
  },
  {
    id: 'peer-feedback',
    href: '/staff/performance/reviews/peers',
    anyOf: ['performance.peer.give'],
    group: 'performance.nav.group',
    labelKey: 'performance.nav.peerFeedback',
  },
  {
    id: 'new-cycle',
    href: '/staff/performance/cycles/new',
    anyOf: ['performance.cycle.manage'],
    group: 'performance.nav.group',
    labelKey: 'performance.nav.newCycle',
  },
];

/** Ids of the palette commands this person may use: the hiring screens that are commands, then the rest. */
export function visiblePaletteLinks(access: Pick<NavAccess, 'grants'>): string[] {
  const hiring = new Set(visibleHiringLinks(access));
  return [
    ...HIRING_LINKS.filter((l) => l.palette && hiring.has(l.id)).map((l) => l.id),
    ...PALETTE_LINKS.filter((link) =>
      link.anyOf.some((permission) =>
        access.grants.some(
          (grant) =>
            covers(grant.permission, permission) &&
            (!link.wide || grant.scopeType !== 'self') &&
            (!link.orgWide || grant.scopeType === 'all'),
        ),
      ),
    ).map((l) => l.id),
  ];
}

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
  if (entry.needsTimesheet && !access.fillsTimesheet) return false;
  if (entry.orPerson && access.hasPerson) return true;
  if (entry.orCustodian && access.isCustodian) return true;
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
