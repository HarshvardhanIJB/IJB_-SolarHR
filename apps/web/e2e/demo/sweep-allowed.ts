/*
 * The empty messages the demo may show after its story, and why (the sweep in `sweep.spec.ts` fails on
 * any other). Sorted as in docs/handoffs/demo-empty-screens.md:
 *   b: rightly empty (the message is the right thing to see, or it is a value, not an empty list);
 *   c: empty for this sign-in, filled for the one named in `why` (the roles an owner shows are filled);
 *   d: cannot be filled honestly (reason given), or a product fault fixed on its own branch: those
 *      carry `fault: true` and come off this list when the fix lands.
 * `who` limits an entry to those sign-ins (all of them when left out); `view` to the tabs and options
 * named (a regular expression over the view the sweep reports, e.g. "Possible duplicates" or "phone").
 * `stale` entries are allowed only six weeks after the release (the sweep's later date), where a
 * screen about today honestly runs dry until the next release.
 */

export interface Allowed {
  screen: string;
  text: string | RegExp;
  who?: readonly string[];
  view?: RegExp;
  /** The heading of the record's page or panel: the entry holds for that record only. */
  record?: RegExp;
  sort: 'b' | 'c' | 'd';
  why: string;
  fault?: true;
  /** For a product fault: the branch that fixes it (the entry comes off when it lands). */
  branch?: string;
  stale?: true;
}

/** The sweep's later date: the site six weeks after its last release. */
const STALE = process.env['E2E_STORY_AT_REAL_TIME'] === 'true';

/** The projects company's regular runs of the months so many before the month the story ran in. */
function projectsRunOf(...monthsBack: number[]): RegExp {
  // Six weeks on, the tests' own clock is pinned ahead of the day the story ran.
  const real = process.env['E2E_PIN_REAL_MS'];
  const ran = STALE && real ? Number(real) : Date.now();
  const [year, month] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' })
    .format(ran)
    .split('-')
    .map(Number) as [number, number];
  const names = monthsBack.map((back) =>
    new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
      Date.UTC(year, month - 1 - back, 1),
    ),
  );
  return new RegExp(`Projects Private Limited monthly payroll · (${names.join('|')})$`);
}

/**
 * The screens of the packages that arrived after the story (travel, loans, revisions and increments,
 * goals and reviews): any empty message on them is allowed, and only on them, until the story fills
 * them. An empty message they bring to an older screen is not allowed.
 */
const NEW_PACKAGE_SCREENS = [
  '/staff/me/trips',
  '/staff/me/trips/new',
  '/staff/me/trips/[id]',
  '/staff/me/trips/[id]/edit',
  '/staff/travel',
  '/staff/travel/[id]',
  '/staff/loans',
  '/staff/loans/[id]',
  '/staff/loans/changes/[id]',
  '/staff/me/loans',
  '/staff/me/loans/[id]',
  '/staff/compensation/revisions',
  '/staff/compensation/increments',
  '/staff/compensation/increments/[cycleId]',
  '/staff/me/letters',
  '/staff/performance',
  '/staff/performance/calibration',
  '/staff/performance/cycles',
  '/staff/performance/cycles/new',
  '/staff/performance/cycles/[id]',
  '/staff/performance/feedback',
  '/staff/performance/goals',
  '/staff/performance/goals/[id]',
  '/staff/performance/goals/changes/[id]',
  '/staff/performance/one-on-ones',
  '/staff/performance/people/[personId]',
  '/staff/performance/reviews/mine',
  '/staff/performance/reviews/peers',
  '/staff/performance/team',
  '/staff/performance/team/[reviewId]',
] as const;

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

export const ALLOWED: readonly Allowed[] = [
  // ------------------------------------------------------------------------------ rightly empty
  {
    screen: '/staff/attendance/late',
    text: 'No late arrivals to show',
    sort: 'b',
    why: 'The story punches a few late arrivals through each month. In the first days of a month, and for a manager whose own team arrived on time, there are none to show, which is what the screen should say.',
  },
  {
    screen: '/staff/me/tax',
    text: 'No proof yet',
    sort: 'b',
    why: 'The status of one declared amount, not an empty list: the person has not sent its proof, and the line above it says how much was declared.',
  },
  {
    screen: '/staff/tax/declarations/[personId]',
    text: 'No proof yet',
    sort: 'b',
    why: 'The same status on payroll’s record of a declaration: the amount is declared and no proof has arrived.',
  },
  {
    screen: '/staff/settings/go-live',
    text: 'No opening balances have been brought in yet.',
    sort: 'b',
    why: 'The demo company was made by the demo seed, not brought in through the checklist, so no leave file was ever sent for approval: the totals say so. Filling it would mean inventing a go-live that never happened.',
  },
  {
    screen: '/staff/settings/go-live',
    text: 'No file to compare with',
    sort: 'b',
    why: 'The totals sit beside the figures of an uploaded file; the demo has uploaded none, so the badge says there is nothing to compare with.',
  },
  {
    screen: '/staff/confidential',
    text: 'Nothing here',
    who: [
      'admin',
      'hradmin',
      'hrexec',
      'payroll',
      'payrollexec',
      'interviewer',
      'itsupport',
      'officeadmin',
    ],
    sort: 'b',
    why: 'The list holds the matters a person raised or sits on the committee of: the employee raised the grievance, the director and the manager sit on its committee. HR, the administrator, payroll and the others are outside every matter by design (not even HR reads it), so an empty list is the right thing for them to see.',
  },
  {
    screen: '/staff/me/incentives',
    text: 'No incentive statements yet',
    who: [
      'admin',
      'hradmin',
      'hrexec',
      'payroll',
      'payrollexec',
      'manager',
      'director',
      'itsupport',
      'officeadmin',
    ],
    sort: 'b',
    why: 'A statement is made for a person an approved or paid cycle pays something. The story pays the employee and the interviewer (a referral each, paid) and the site crew; these sign-ins sit on no scheme, so an empty list is the right thing for them to see.',
  },
  {
    screen: '/staff/recognition/awards',
    text: 'No nominations yet',
    who: ['hrexec', 'payroll', 'payrollexec', 'interviewer', 'itsupport', 'officeadmin'],
    sort: 'b',
    why: 'The list is the nominations the person made (HR and the administrator see all): the story has the manager, the director and the employee nominate, not these.',
  },
  {
    screen: '/staff/surveys/[id]',
    text: /^No one, HR and administrators included, can see which answer is yours\./,
    sort: 'b',
    why: 'Not an empty list: the promise an anonymous survey makes before its first question, which happens to begin with “No one”.',
  },
  {
    screen: '/staff/surveys/manage/[id]/results',
    text: 'Results come when the survey closes',
    sort: 'b',
    why: 'An anonymous survey that is still open shows nothing by design (the story leaves one open).',
  },
  {
    screen: '/staff/surveys/manage/[id]/results',
    text: 'No group is large enough to show on its own.',
    sort: 'b',
    why: 'Only the demo logins answer the story’s surveys, so no department reaches the smallest group an anonymous result may show: saying so is the right thing to show.',
  },
  {
    screen: '/staff/confidential/[id]',
    text: 'No files',
    sort: 'b',
    why: 'The grievance was raised in words, with no file attached: the right thing to see.',
  },
  {
    screen: '/staff/help/[id]',
    text: 'Not yet picked up',
    sort: 'b',
    why: 'A value, not an empty list: a request nobody has taken on yet says so (the story leaves two waiting, past their first-reply target, for the queue).',
  },
  {
    screen: '/staff/leave/team',
    text: /^Nobody is out on (Sunday, |Saturday, (8|9|1[0-4]|2[2-8]) )/,
    sort: 'b',
    why: 'A weekly off in the demo’s pattern (Sundays, the 2nd and 4th Saturday): nobody takes leave on it.',
  },
  {
    screen: '/staff/leave/team',
    text: /^Nobody is out on \w+, (26 January|15 August|2 October|11 November|25 December) /,
    sort: 'b',
    why: 'A holiday of the demo calendar (demoHolidays in time.ts): nobody takes leave on it.',
  },
  {
    screen: '/staff/leave/requests',
    text: 'No documents attached.',
    view: /first row/,
    record: /^(Casual|Earned) leave/,
    sort: 'b',
    why: 'The list starts with the latest start date: planned casual or earned leave, sent without a paper.',
  },
  {
    screen: '/staff/people/changes/[id]',
    text: 'No document attached.',
    record: /^Emergency contact/,
    who: ['itsupport'],
    sort: 'b',
    why: 'Kiran’s change of emergency contact: the product asks for no proof of one.',
  },
  {
    screen: '/staff/hiring/candidates/[id]',
    text: 'No assessment has been sent.',
    view: /Checks/,
    record: /^Gaurav Demo-Bhatt/,
    sort: 'b',
    why: 'The team hired on two interviews; no assessment was used (checked: the story sends none).',
  },
  {
    screen: '/staff/hiring/candidates/[id]',
    text: 'No background check has been started.',
    view: /Checks/,
    record: /^Gaurav Demo-Bhatt/,
    sort: 'b',
    why: 'His offer still waits for the director; the story starts no check before an acceptance.',
  },
  {
    screen: '/staff/hiring/candidates/[id]',
    text: 'No assessment has been sent.',
    view: /Checks/,
    record: /^Hema Demo-Iyengar/,
    sort: 'b',
    why: 'This design hire is decided on interviews; the story sends no assessment.',
  },
  {
    screen: '/staff/hiring/candidates/[id]',
    text: 'No background check has been started.',
    view: /Checks/,
    record: /^Hema Demo-Iyengar/,
    sort: 'b',
    why: 'In the interview stage: a check starts only after an accepted offer.',
  },
  {
    screen: '/staff/hiring/candidates/[id]',
    text: 'No references recorded.',
    view: /Checks/,
    record: /^Hema Demo-Iyengar/,
    sort: 'b',
    why: 'In the interview stage: references are taken when an offer is considered.',
  },
  {
    screen: '/staff/hiring/candidates/[id]',
    text: 'No decision has been proposed yet.',
    view: /Interviews/,
    record: /^Hema Demo-Iyengar/,
    sort: 'b',
    why: 'The interview is still ahead, so there is nothing to decide yet.',
  },
  {
    screen: '/staff/hiring/offers/[applicationId]',
    text: 'Nobody assigned yet',
    view: /Summary|Versions|History/,
    record: /^Gaurav Demo-Bhatt/,
    sort: 'b',
    why: 'A later director step: it gets its approver when the step before it is decided.',
  },
  {
    screen: '/staff/hiring/onboarding/[caseId]',
    text: 'No document goes with this item.',
    record: /^(Nikhil Demo-Verma|Swati Demo-Deshpande)/,
    sort: 'b',
    why: 'The item shown is one that takes no document: Nikhil’s personal details, or Swati’s open task.',
  },
  {
    screen: '/staff/organisation/positions/[id]',
    text: 'No changes have been proposed.',
    view: /History/,
    record: /^(Chief Executive Officer|Head of Engineering)/,
    sort: 'b',
    why: 'Neither seat has been changed since it was set up.',
  },
  {
    screen: '/staff/people/probation/[employmentId]',
    text: 'No letter yet.',
    record: /^(Mahesh Demo-Prajapati|Swati Demo-Deshpande|Neeraj Demo-Kulkarni)/,
    sort: 'b',
    why: 'A letter is issued with HR’s decision, and none of the three is decided.',
  },
  {
    screen: '/staff/people/probation/[employmentId]',
    text: 'No review has been recorded yet.',
    record: /^Neeraj Demo-Kulkarni/,
    sort: 'b',
    why: 'Not yet due.',
  },
  {
    screen: '/staff/people/probation/[employmentId]',
    text: 'No review has been recorded yet.',
    record: /^(Mahesh Demo-Prajapati|Swati Demo-Deshpande)/,
    sort: 'b',
    why: 'Confirmation is due and the review is not recorded yet: the demo shows HR’s due list with them on it.',
  },
  {
    screen: '/staff/payroll/runs/[id]',
    text: 'Nobody is held in this run.',
    view: /Adjustments and holds/,
    record: /Engineering Private Limited/,
    sort: 'b',
    why: 'Every hold and award of the story is in the projects company (checked in VARIETY, pay.ts).',
  },
  {
    screen: '/staff/payroll/runs/[id]',
    text: 'None in this run.',
    view: /Adjustments and holds/,
    record: /Engineering Private Limited/,
    sort: 'b',
    why: 'Every hold and award of the story is in the projects company (checked in VARIETY, pay.ts).',
  },
  {
    screen: '/staff/payroll/runs/[id]',
    text: 'Nobody is held in this run.',
    view: /Adjustments and holds/,
    record: projectsRunOf(2, 1),
    sort: 'b',
    why: 'The story holds someone in the first of its three closed months and in the current one (VARIETY, pay.ts), not in the two between.',
  },
  {
    screen: '/staff/payroll/runs/[id]',
    text: 'None in this run.',
    view: /Adjustments and holds/,
    record: projectsRunOf(3, 1),
    sort: 'b',
    why: 'The story gives an award in the second of its three closed months and in the current one (VARIETY, pay.ts), not in the first or the third.',
  },
  {
    screen: '/staff/people/exits/[id]',
    text: 'Not answered yet.',
    sort: 'b',
    why: 'The exit interview is held near the last day; the leaver serving notice has not had it.',
  },
  {
    screen: '/staff/payroll/runs/[id]',
    text: 'Not calculated yet',
    view: /Overview/,
    sort: 'b',
    why: 'This month’s run is calculated once its attendance period closes, after the 25th.',
  },
  {
    screen: '/staff/attendance/settings',
    text: 'No boundary set.',
    sort: 'b',
    why: 'The Rajasthan site is drawn as a polygon on its location record; the check uses that shape.',
  },
  {
    screen: '/staff/people/[id]',
    text: 'Nothing is missing',
    sort: 'b',
    why: 'The completeness check: good news.',
  },
  {
    screen: '/staff/attendance/periods/[id]/close',
    text: 'Nothing raised since the close',
    sort: 'b',
    why: 'Nothing was raised about a period after it closed: the right state.',
  },
  {
    screen: '/staff/settings/rules/changes',
    text: 'No changes in progress',
    sort: 'b',
    why: 'Rule values come from the packs; no change to them is under way.',
  },
  {
    screen: '/staff/settings/suggestions',
    text: 'No suggestions yet.',
    sort: 'b',
    why: 'Suggestions are the visitors’ own notes on the demo; the story writes none.',
  },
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
    text: 'No people',
    who: ['admin', 'payroll'],
    sort: 'b',
    why: 'The system administrator and payroll have no team to verify.',
  },
  {
    screen: '/staff/attendance/periods/[id]',
    text: 'Nobody reports here in this period.',
    who: ['admin', 'payroll'],
    sort: 'b',
    why: 'The system administrator and payroll have no team to verify.',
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
  {
    screen: '/staff/organisation',
    text: 'No matches',
    view: /Lines to confirm/,
    sort: 'b',
    why: 'Every reporting line is confirmed; only an import leaves one to confirm.',
  },
  {
    screen: '/staff/people/changes/[id]',
    text: 'Nothing on record',
    sort: 'b',
    why: 'The record before a first entry of its kind (a first emergency contact) had nothing.',
  },
  // ------------------------------------------------------------------------- someone else's
  {
    screen: '/staff/account/access',
    text: 'Nothing has changed.',
    who: [
      'hradmin',
      'hrexec',
      'payrollexec',
      'manager',
      'employee',
      'director',
      'admin',
      'interviewer',
      'itsupport',
      'officeadmin',
      'former',
    ],
    sort: 'c',
    why: 'Their logins were made when the demo was set up and nobody has changed their access since. The story’s one access change is Payroll’s: Vikram Demo-Bose signed out everywhere, asked by the administrator and approved by the director (chapters/access.ts).',
  },
  {
    screen: '/staff/learning/sessions/[id]',
    text: 'Nobody you can see is booked.',
    who: ['employee', 'interviewer', 'payroll', 'payrollexec', 'itsupport', 'officeadmin'],
    sort: 'c',
    why: 'Who else is booked on a session is shown to the trainer, HR and a booked person’s own manager. These sign-ins have no team, and on a session they are not booked on there is nobody for them to see (chapters/learning.ts books others).',
  },
  {
    screen: '/staff/company',
    text: 'No joiners this month or in the coming weeks.',
    who: ['former'],
    sort: 'c',
    why: 'The former employee no longer sees colleagues.',
  },
  {
    screen: '/staff/hiring/onboarding',
    text: 'No joiners yet',
    who: ['hrexec'],
    view: /(The candidate|HR)/,
    sort: 'c',
    why: 'The case waiting on HR is the Ahmedabad candidate’s, outside the HR executive’s company.',
  },
  {
    screen: '/staff/hiring/openings',
    text: 'No matches',
    who: ['hrexec', 'manager'],
    view: /Closed/,
    sort: 'c',
    why: 'The closed opening is the projects company’s Rajasthan site engineer.',
  },
  {
    screen: '/staff/hiring/requisitions',
    text: 'No matches',
    who: ['director'],
    view: /Mine/,
    sort: 'c',
    why: 'The director raises no requisitions; HR and the managers do.',
  },
  {
    screen: '/staff/joining',
    text: 'No joiners yet',
    who: ['hrexec'],
    // The phone opens on the same "Preparing" list.
    view: /(Preparing|phone)/,
    sort: 'c',
    why: 'The joiner still preparing is the Ahmedabad candidate, outside the HR executive’s company.',
  },
  {
    screen: '/staff/hiring/requisitions',
    text: 'No matches',
    who: ['hradmin', 'hrexec', 'director'],
    view: /Awaiting my approval/,
    sort: 'c',
    why: 'The requisition waits for the head of engineering; HR already has six requests waiting.',
  },
  {
    screen: '/staff/approvals',
    text: 'Nothing is waiting for you',
    who: ['hrexec'],
    sort: 'c',
    why: 'No approval step goes to the HR executive role; their waiting work is joining and records.',
  },
  {
    screen: '/staff/joining/tasks',
    text: 'Nothing is waiting for you',
    who: ['hradmin', 'hrexec'],
    sort: 'c',
    why: 'The open joining task is the engineering manager’s first-week goals for the new joiner.',
  },
  {
    screen: '/staff/people/probation',
    text: 'Nothing needs attention',
    who: ['manager'],
    sort: 'c',
    why: 'The confirmation due is in HR’s team; the manager’s new joiner is weeks into probation.',
  },
  {
    screen: '/staff/people/exits',
    text: 'Nobody is leaving',
    who: ['manager'],
    sort: 'c',
    why: 'The leavers are in HR, purchase and the projects company, not in engineering.',
  },
  {
    screen: '/staff/approvals',
    text: 'No delegations',
    who: STAFF.filter((key) => key !== 'hradmin' && key !== 'director'),
    sort: 'c',
    why: 'The director delegates to the HR administrator; nobody else is away.',
  },
  {
    screen: '/staff/approvals',
    text: 'No delegations',
    who: ['admin', 'former'],
    sort: 'c',
    why: 'The director delegates to the HR administrator; nobody else is away.',
  },
  {
    screen: '/staff/approvals',
    text: 'No delegations',
    stale: true,
    sort: 'd',
    why: 'The director’s week away was twelve days after the release; six weeks on it has passed.',
  },
  {
    screen: '/staff/assets/clearance',
    text: 'No one to clear',
    who: ['hrexec'],
    sort: 'c',
    why: 'The leaver being cleared works for the projects company, outside the HR executive’s.',
  },
  {
    screen: '/staff/payroll/settlements',
    text: 'No settlements',
    who: ['hrexec'],
    sort: 'c',
    why: 'The leavers work for the projects company, outside the HR executive’s.',
  },
  {
    screen: '/staff/assets/reports',
    text: 'Nothing reported',
    who: ['manager'],
    sort: 'c',
    why: 'The damaged phone is IT support’s, outside the engineering team.',
  },
  {
    screen: '/staff/me/claims',
    text: 'No claims yet',
    who: ['payroll'],
    sort: 'c',
    why: 'Payroll pays the claims; the HR, payroll executive and director claims are their own.',
  },
  {
    screen: '/staff/attendance/holiday-work',
    text: 'No claims',
    who: ['interviewer'],
    sort: 'c',
    why: 'Own claims: the story’s Sunday worked is the employee’s.',
  },
  {
    screen: '/staff/me/changes',
    text: 'No requests yet',
    who: ['hradmin', 'hrexec', 'interviewer', 'manager'],
    sort: 'c',
    why: 'Own record changes: the story’s are the employee’s and IT support’s.',
  },
  {
    screen: '/staff/people/moves',
    text: 'No moves yet',
    who: ['manager'],
    sort: 'c',
    why: 'The moves under way are in HR and on the site, outside the engineering team.',
  },
  {
    screen: '/staff/attendance/holiday-work',
    text: 'No claims',
    who: ['hrexec', 'itsupport', 'officeadmin'],
    sort: 'c',
    why: 'Own claims: the story’s Sunday worked is the employee’s, decided by the manager.',
  },
  {
    screen: '/staff/hiring/my-interviews',
    text: 'No past interviews yet',
    who: ['hradmin', 'hrexec', 'payroll', 'payrollexec', 'employee', 'director', 'admin'],
    sort: 'c',
    why: 'Past panels were the engineering manager and the interviewer.',
  },
  {
    screen: '/staff/hiring/my-interviews',
    text: 'Nothing coming up',
    who: ['hrexec', 'payroll', 'payrollexec', 'employee', 'director', 'admin'],
    sort: 'c',
    why: 'The coming interview’s panel is the interviewer, the engineering manager and HR.',
  },
  {
    screen: '/staff/hiring/my-interviews',
    text: /^(No past interviews yet|Nothing coming up)$/,
    who: ['itsupport', 'officeadmin', 'former'],
    sort: 'c',
    why: 'Not on any interview panel.',
  },
  {
    screen: '/staff/leave/team',
    text: /^Nobody is out on /,
    who: ['employee', 'payrollexec', 'itsupport', 'officeadmin', 'interviewer'],
    sort: 'c',
    why: 'Without reports a person sees only their own leave; the team’s is seen by the manager and HR.',
  },
  {
    screen: '/staff/me',
    text: 'No exceptions on record.',
    sort: 'c',
    why: 'Pay exceptions are rare: one person has one (Aditya Demo-Kumar’s site allowance).',
  },
  {
    screen: '/staff/people/[id]',
    text: 'No exceptions on record.',
    sort: 'c',
    why: 'Pay exceptions are rare: one person has one (Aditya Demo-Kumar’s site allowance).',
  },
  {
    screen: '/staff/compensation/assignments',
    text: 'No exceptions on record.',
    sort: 'c',
    why: 'Pay exceptions are rare: one person has one (Aditya Demo-Kumar’s site allowance).',
  },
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
    screen: '/staff/leave/loss-of-pay',
    text: 'No loss of pay',
    stale: true,
    sort: 'd',
    why: 'Each release records the month’s loss of pay; six weeks on, the new month waits for it.',
  },
  {
    screen: '/staff/compliance',
    text: 'Nothing falls due this month.',
    stale: true,
    sort: 'd',
    why: 'Each release files last month’s return; six weeks on, this month’s waits for it.',
  },
  {
    screen: '/staff/team',
    text: 'Nothing is planned for the coming weeks.',
    stale: true,
    sort: 'd',
    why: 'Leave planned at the release is past six weeks on; new plans come with the people.',
  },
  {
    screen: '/staff/leave',
    text: 'No leave yet',
    stale: true,
    sort: 'd',
    why: 'Six weeks on is a new year: nobody has taken leave in it yet.',
  },
  {
    screen: '/staff/payroll/settings/ledgers',
    text: 'Nothing is mapped yet',
    sort: 'd',
    why: 'Ledger codes are the company’s own chart of accounts; invented ones would mislead.',
  },
  {
    screen: '/staff/company/celebrations',
    text: 'None right now.',
    stale: true,
    sort: 'd',
    why: 'New joiners are the last 30 days: six weeks without a release, nobody joined.',
  },
  {
    screen: '/staff/company',
    text: 'No joiners this month or in the coming weeks.',
    stale: true,
    sort: 'd',
    why: 'Joiners come with hiring: six weeks without a release, nobody joined.',
  },
  {
    screen: '/staff/compliance/registers',
    text: 'No register has been made for this month.',
    stale: true,
    sort: 'd',
    why: 'Each release makes last month’s registers; six weeks on, the next month waits for it.',
  },
  {
    screen: '/staff/expenses',
    text: 'Nothing paid in this period.',
    stale: true,
    sort: 'd',
    why: 'Each release pays one claim of its month; six weeks on, the next month waits for it.',
  },
  {
    screen: '/staff/hiring/interviews',
    text: 'No interviews in this period',
    stale: true,
    sort: 'd',
    why: 'The coming interview was a week after the release; six weeks on it is past.',
  },
  {
    screen: '/staff/leave/team',
    text: /^Nobody is out on /,
    stale: true,
    sort: 'd',
    why: 'Leave is applied for by the person: the story records someone out on each release day only.',
  },
  {
    screen: '/staff/attendance/overtime',
    text: /^Overtime (for this period )?has not been worked out yet$/,
    stale: true,
    sort: 'd',
    why: 'The screen opens on the newest ended period (chooseDefaultPeriod), which began after the release: HR works its overtime out by hand, and the story did so for the periods up to the release.',
  },
  {
    screen: '/staff/attendance/holiday-work',
    text: 'No claims',
    stale: true,
    sort: 'd',
    why: 'The list shows the last 120 days (claims-page.tsx), and the story’s Sunday worked is in the first week of its second month: six weeks on it can be older than that.',
  },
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
  {
    screen: '/staff/timesheets/approvals',
    text: 'Nothing is waiting for your decision.',
    who: ['admin', 'hradmin', 'hrexec'],
    sort: 'c',
    why: 'Only the reporting manager decides a week: the manager’s queue holds the employee’s newest one and the director’s the head of engineering’s.',
  },
  {
    screen: '/staff/timesheets/reports',
    text: 'No approved hours yet',
    stale: true,
    sort: 'd',
    why: 'The report opens on the last four weeks, and the story logs the weeks up to the release: people log the later ones.',
  },
  // Petty cash (WP-43): a value about one record, not an empty list. Cash from accounts has no bill by
  // nature, and a small payment (a cab fare, tea) may have none.
  ...['/staff/petty-cash/vouchers/[id]', '/staff/petty-cash/payments/[id]'].map(
    (screen): Allowed => ({
      screen,
      text: 'No bill attached',
      sort: 'b',
      why: 'A value about the voucher, not an empty list: not every cash voucher has a bill.',
    }),
  ),
  // ------------------------------------- new package, not in the story yet (one group, by route)
  ...NEW_PACKAGE_SCREENS.map((screen): Allowed => ({
    screen,
    text: /[\s\S]*/,
    sort: 'd',
    why: 'New package, not in the story yet: travel, loans, revisions and increments, goals and reviews arrived after the story was written (see the handoff for what a third piece of the story adds).',
  })),
  // ------------------------------------------------------------------------------ benefits
  {
    screen: '/staff/me/benefits',
    text: 'No claims recorded.',
    who: [
      'hradmin',
      'admin',
      'payroll',
      'hrexec',
      'payrollexec',
      'director',
      'interviewer',
      'itsupport',
      'officeadmin',
    ],
    sort: 'c',
    why: 'Only the employee and the manager have claimed on their insurance in the story.',
  },
  {
    screen: '/staff/me/benefits',
    text: 'No card yet',
    who: ['employee'],
    sort: 'b',
    why: 'The baby added after a birth last week has no card from the insurer yet.',
  },
  // Product faults (own branch): none left; an entry carries `fault` and `branch` while one is open.
  {
    screen: '/candidate/onboarding/forms',
    text: 'Nothing to answer until the list it belongs to is filled.',
    who: ['candidate'],
    sort: 'b',
    why: 'The candidate has done only the first step; the table is filled from a list they have not reached.',
  },
  {
    screen: '/staff/attendance',
    text: 'Nothing about where you are is read for work from home.',
    sort: 'b',
    why: 'A statement about privacy for work from home, not an empty list.',
  },
  {
    screen: '/staff/expenses/claims/[id]',
    text: 'No location: it was refused.',
    record: /-00016$/,
    sort: 'b',
    why: 'The claim shows the refused case on purpose, beside two bills with places (bill-photos.ts).',
  },
  {
    screen: '/staff/me/claims/[id]',
    text: 'No location: it was refused.',
    record: /-00016$/,
    sort: 'b',
    why: 'The claim shows the refused case on purpose, beside two bills with places (bill-photos.ts).',
  },
  {
    screen: '/staff/me/claims/[id]',
    text: 'No reason given.',
    record: /-00015$/,
    sort: 'b',
    why: 'The first of two claims with the same meal bill: the reason is asked of the later one, which has it.',
  },
  {
    screen: '/staff/hiring/openings/[id]/pipeline',
    text: 'Nothing here',
    record: /^Design Engineer \(Solar PV\)/,
    sort: 'b',
    why: 'A stage with nobody in it: the board shows every stage, and nobody is hired while the seat is open.',
  },
  {
    screen: '/staff/payroll/opening/bring',
    text: 'Nothing is used until a second person approves it. The file itself is not kept.',
    sort: 'b',
    why: 'The words of a step of the form, not an empty list.',
  },
  {
    screen: '/staff/payroll/opening/people/[personId]',
    text: 'No earlier pay this year',
    record: /^Imran Demo-Qureshi/,
    sort: 'b',
    why: 'His approved statement that there was none, which is the record itself, with a correction waiting.',
  },
  {
    screen: '/staff/people/exits/absence',
    text: /^Not yet paid: .+: its pay run has still to be locked$/,
    view: /Open/,
    sort: 'b',
    why: 'A status on the open case: the month’s run is not locked yet.',
  },
  {
    screen: '/staff/people/exits/absence/[id]',
    text: /^Not yet paid: .+: its pay run has still to be locked$/,
    record: /^Nandini Demo-Shah/,
    sort: 'b',
    why: 'A status on the open case: the month’s run is not locked yet.',
  },
  {
    screen: '/staff/people/exits/absence/[id]',
    text: 'No attendance record',
    record: /^Nandini Demo-Shah/,
    sort: 'b',
    why: 'Six weeks after the release the newest days have no record yet.',
    stale: true,
  },
  {
    screen: '/staff/people/exits/absence/[id]',
    text: 'No day worked in this month.',
    record: /^Nandini Demo-Shah/,
    sort: 'b',
    why: 'Six weeks after the release the newest pay month has no day she worked.',
    stale: true,
  },
  {
    screen: '/staff/people/exits/absence/[id]',
    text: 'No reply yet.',
    record: /^Nandini Demo-Shah/,
    sort: 'b',
    why: 'She has stopped coming and has not answered. The closed case shows a reply.',
  },
  {
    screen: '/staff/people/exits/absence/[id]',
    text: 'None recorded yet.',
    record: /^Nandini Demo-Shah/,
    sort: 'b',
    why: 'No enquiry is due until the notices have run their time.',
  },
  {
    screen: '/staff/settings/access/[userId]',
    text: /^(A change to the access of Ananya Demo-Sen needs a second user.*|Nobody can approve changes here yet|Nothing has changed yet\.)$/,
    record: /^Ananya Demo-Sen/,
    sort: 'b',
    why: 'The director’s login: nobody but the director and the one administrator could approve a change to it, so none has been made.',
  },
  {
    screen: '/staff/attendance/extra-work',
    text: 'Nothing asked yet',
    who: ['hradmin', 'hrexec', 'payroll', 'manager', 'employee', 'director', 'admin'],
    sort: 'c',
    why: 'Extra work is asked by the worker, who needs an overtime class: the story classes and asks for the interviewer, IT support, office administration and payroll executive sign-ins.',
  },
  {
    screen: '/staff/me',
    text: 'No class set: attendance and pay treat them as before.',
    sort: 'b',
    why: 'A value, not an empty list: nobody has classed this person, which is the normal state until HR does. The story classes four people.',
  },
  {
    screen: '/staff/people/[id]',
    text: 'No class set: attendance and pay treat them as before.',
    sort: 'b',
    why: 'The same value on the Job tab of someone HR has not classed.',
  },
  {
    screen: '/staff/people/overtime-check',
    text: 'Nobody is classed exempt at or under the wage.',
    sort: 'b',
    why: 'The healthy state: nobody classed exempt earns at or under the wage.',
  },
];

/** The entry that allows an empty message on a screen for a sign-in, or null. */
export function allowedFor(
  person: string,
  row: { screen: string; view: string; text: string; about?: string },
): Allowed | null {
  return (
    ALLOWED.find(
      (entry) =>
        entry.screen === row.screen &&
        (typeof entry.text === 'string' ? entry.text === row.text : entry.text.test(row.text)) &&
        (!entry.who || entry.who.includes(person)) &&
        (!entry.view || entry.view.test(row.view)) &&
        (!entry.record || entry.record.test(row.about ?? '')) &&
        (!entry.stale || STALE),
    ) ?? null
  );
}
