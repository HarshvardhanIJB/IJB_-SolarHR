/*
 * The empty messages the demo may show after its story, and why (the sweep in `sweep.spec.ts` fails on
 * any other). Sorted as in docs/handoffs/demo-empty-screens.md:
 *   b: rightly empty (the message is the right thing to see, or it is a value, not an empty list);
 *   c: empty for this sign-in, filled for the one named in `why` (the roles an owner shows are filled);
 *   d: cannot be filled honestly (reason given), or a product fault fixed on its own branch: those
 *      carry `fault: true` and come off this list when the fix lands.
 * `who` limits an entry to those sign-ins (all of them when left out); `view` to the tabs and options
 * named (a regular expression over the view the sweep reports, e.g. "Possible duplicates" or "phone").
 */

export interface Allowed {
  screen: string;
  text: string | RegExp;
  who?: readonly string[];
  view?: RegExp;
  sort: 'b' | 'c' | 'd';
  why: string;
  fault?: true;
}

const STAFF = [
  'hradmin',
  'hrexec',
  'payroll',
  'payrollexec',
  'manager',
  'employee',
  'director',
  'interviewer',
  'itsupport',
  'officeadmin',
] as const;

const NO_ACCESS = "You don't have access to this";
const NO_ACCESS_FAULT =
  'Product fault: Payroll and the director reach hiring screens through links and are refused (fixed on its own branch).';

export const ALLOWED: readonly Allowed[] = [
  // ------------------------------------------------------------------------------ rightly empty
  {
    screen: '/staff',
    text: 'Not punched in yet',
    who: STAFF,
    sort: 'b',
    why: 'Today’s own punch card invites the visitor to punch in: that is the thing to try.',
  },
  {
    screen: '/staff',
    text: 'You are all caught up',
    who: ['employee'],
    sort: 'b',
    why: 'Nothing waits on the employee; their leave and correction wait on the manager.',
  },
  {
    screen: '/staff',
    text: 'No holidays are listed for your place.',
    who: ['former'],
    sort: 'b',
    why: 'The former employee has no place of work any more.',
  },
  {
    screen: '/staff/company',
    text: 'No holidays are listed for your place.',
    who: ['former'],
    sort: 'b',
    why: 'The former employee has no place of work any more.',
  },
  {
    screen: '/staff/company',
    text: /^(No policies to show\.|Nothing left to acknowledge)$/,
    who: ['former'],
    sort: 'b',
    why: 'Policies are asked of current staff; the former employee has left.',
  },
  {
    screen: '/staff/me/assets',
    text: 'Nothing is recorded with you.',
    who: ['former'],
    sort: 'b',
    why: 'Everything was returned at the exit.',
  },
  {
    screen: '/staff/attendance',
    text: 'No employee record yet',
    who: ['admin'],
    sort: 'b',
    why: 'The system administrator is not an employee.',
  },
  {
    screen: '/staff/leave',
    text: /^(No employee record yet|No holiday calendar is published for your place this year\.|No leave yet)$/,
    who: ['admin'],
    sort: 'b',
    why: 'The system administrator is not an employee.',
  },
  {
    screen: '/staff/attendance/periods/[id]',
    text: /^(No people|Nobody reports here in this period\.)$/,
    who: ['admin'],
    sort: 'b',
    why: 'The system administrator has no team to verify.',
  },
  {
    screen: '/staff/joining/tasks',
    text: 'Nothing is waiting for you',
    who: ['admin'],
    sort: 'b',
    why: 'The system administrator owns no joining tasks.',
  },
  {
    screen: '/staff/hiring/requisitions',
    text: 'No matches',
    who: ['admin'],
    view: /Awaiting my approval/,
    sort: 'b',
    why: 'The system administrator approves no requisitions.',
  },
  {
    screen: '/staff/hiring/candidates',
    text: 'No matches',
    view: /Possible duplicates/,
    sort: 'b',
    why: 'A duplicate candidate is a fault to fix, so the view is rightly empty.',
  },
  {
    screen: '/staff/me',
    text: /^(No expiry|Nothing is missing)$/,
    sort: 'b',
    why: 'Values, not empty lists: a document with no expiry date; a record with nothing missing.',
  },
  {
    screen: '/staff/people/[id]',
    text: 'No expiry',
    sort: 'b',
    why: 'A value: the document has no expiry date.',
  },
  {
    screen: '/staff/team',
    text: 'Nobody reports to you',
    who: ['employee', 'officeadmin'],
    sort: 'b',
    why: 'These sign-ins have no reports.',
  },
  {
    screen: '/staff/team',
    text: 'There is no open period to verify.',
    sort: 'b',
    why: 'Before the period ends there is nothing to verify; every past period is closed.',
  },
  // ------------------------------------------------------------------------- someone else's
  {
    screen: '/staff/approvals',
    text: 'Nothing is waiting for you',
    who: ['employee', 'admin', 'interviewer', 'itsupport', 'officeadmin', 'former'],
    sort: 'c',
    why: 'Approvals go to the HR people, the manager, the director and payroll.',
  },
  {
    screen: '/staff/attendance/regularisations',
    text: 'No corrections',
    who: ['payroll', 'payrollexec', 'itsupport', 'officeadmin'],
    sort: 'c',
    why: 'Own corrections: the story’s are the employee’s, decided by the manager.',
  },
  {
    screen: '/staff/me/changes',
    text: 'No requests yet',
    who: ['payroll', 'payrollexec', 'director', 'officeadmin'],
    sort: 'c',
    why: 'Own record changes: the story’s are the employee’s.',
  },
  {
    screen: '/staff/people/exits/clearance',
    text: 'Nothing to clear',
    who: ['hrexec'],
    sort: 'c',
    why: 'Clearance items wait on IT support and office administration, not on the HR executive.',
  },
  // ---------------------------------------------------------------------- cannot be honest
  {
    screen: '/staff/attendance/team',
    text: 'Not in yet',
    sort: 'd',
    why: 'Today’s column fills as people punch in; the story never punches the day it runs.',
  },
  {
    screen: '/staff/compliance/registers',
    text: 'Not yet confirmed by your consultant',
    sort: 'd',
    why: 'Confirmation belongs to the company’s real compliance consultant.',
  },
  {
    screen: '/staff/compliance/settings',
    text: 'Not yet confirmed by your consultant',
    sort: 'd',
    why: 'Confirmation belongs to the company’s real compliance consultant.',
  },
  {
    screen: '/staff/settings/rules/[packKey]',
    text: 'No source recorded for this value.',
    sort: 'd',
    why: 'A citation must come from the real notification, not an invented one.',
  },
  {
    screen: '/staff/settings/rules/versions/[id]',
    text: 'No source recorded for this value.',
    sort: 'd',
    why: 'A citation must come from the real notification, not an invented one.',
  },
  {
    screen: '/staff/payroll/bonus',
    text: 'No bonus runs',
    sort: 'd',
    why: 'The bonus year ends on 31 March; the product refuses an open year and a made-up wage history would be dishonest. It fills itself from April 2027.',
  },
  // ------------------------------------------------------------ product faults (own branch)
  ...[
    '/staff/hiring/candidates',
    '/staff/hiring/interview-settings',
    '/staff/hiring/interviews',
    '/staff/hiring/job-descriptions',
    '/staff/hiring/onboarding',
    '/staff/hiring/openings',
    '/staff/hiring/pipeline-settings',
    '/staff/hiring/requisitions',
    '/staff/hiring/sources',
    '/staff/hiring/talent-pool',
  ].map(
    (screen): Allowed => ({
      screen,
      text: NO_ACCESS,
      who: ['payroll', 'director', 'admin'],
      sort: 'd',
      why: NO_ACCESS_FAULT,
      fault: true,
    }),
  ),
  {
    screen: '/staff/me',
    text: 'Record not found',
    who: ['former'],
    sort: 'd',
    why: 'Product fault: “My record” leads the former employee to a record closed to them.',
    fault: true,
  },
  {
    screen: '/staff/people',
    text: 'No people yet',
    who: ['former'],
    sort: 'd',
    why: 'Product fault: the People entry is shown to the former employee, who has no access.',
    fault: true,
  },
  {
    screen: '/staff/people/[id]',
    text: 'Record not found',
    who: ['itsupport', 'officeadmin'],
    sort: 'd',
    why: 'Product fault: links from assets lead to people outside these sign-ins’ scope.',
    fault: true,
  },
];

/** The entry that allows an empty message on a screen for a sign-in, or null. */
export function allowedFor(
  person: string,
  row: { screen: string; view: string; text: string },
): Allowed | null {
  return (
    ALLOWED.find(
      (entry) =>
        entry.screen === row.screen &&
        (typeof entry.text === 'string' ? entry.text === row.text : entry.text.test(row.text)) &&
        (!entry.who || entry.who.includes(person)) &&
        (!entry.view || entry.view.test(row.view)),
    ) ?? null
  );
}
