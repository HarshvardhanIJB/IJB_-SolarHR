# Demo: no empty screens (second version of the demo story)

**What exists.** The demo story fills the screens a visitor opens, through the services, for invented people only. A sweep keeps it so.
- **Profiles chapter** (`packages/modules/demo/src/story/chapters/profiles.ts`, after records). For the seed's people, the cast and the joiners it fills only what is empty:
  - two addresses, family, an emergency contact, education and earlier work;
  - PF, gratuity and insurance nominations;
  - the Aadhaar consent and number (block `9999 0000 5nn`; proposed by HR, approved by a second HR person) and an education certificate.
- **Profiles chapter, the rest:**
  - each demo sign-in signed the code of conduct a month ago and has the IT policy due;
  - a laptop and an email account for each sign-in who held nothing, plus purchase records on the register's items and a photo with the damaged-phone report;
  - the proof on the employee's address change;
  - one approved site allowance above entitlement (Aditya);
  - a frozen trainee seat and a CAD seat proposed by the manager, waiting for HR;
  - a requisition waiting for the head of engineering, and an approved one whose opening is a draft;
  - office attendance boundaries, taken from the location circles;
  - a day of earned leave given back to Divya;
  - the director's delegation of a coming week to the HR admin.
- **Other chapters:**
  - helpdesk: every demo sign-in has asked HR something (two requests wait past their first-reply target; each queue worker owns one); the employee's grievance, acknowledged by the grievance committee (director presiding, manager); both committees are seated.
  - time: someone of the engineering team is out on each release day and the working day after it: the interviewer, sick, with a medical certificate, or the next in `OUT_PLANS` when less than two days of that leave would be left (when nobody has the days, nobody is out and the release log says so); one unexplained absence a month becomes loss of pay; HR works out each period's overtime in both companies, and the reporting manager or a second HR person decides it; past leave for the payroll executive and the director;
  - expenses: one claim a month paid within the month, and own claims for the HR admin, HR executive, director and payroll executive;
  - statutory: each closed month's PF return filed and paid (both confirmed) by the 12th, and last month's wage register;
  - hiring: HR on the coming panel, Hema in interview, Irfan referred by Divya, the candidate's onboarding step waiting for HR;
  - joiners: Neeraj (Pune, joined this month), Swati (Pune, confirmation due), and Rohit's opening closed once filled;
  - exits: Pooja (Pune) resigned and is serving her notice.
  - access: the payroll login signed out everywhere (asked by the administrator, approved by the director), the one access change, so only Payroll's "Your access" lists one.
- **Spread dates.** Cast birthdays and joining days are spread so the next two weeks always hold a birthday and a work anniversary. `dobWas` moves a birthday that still carries the first version's day.

**The sweep.**
- The test is `apps/web/e2e/demo/sweep.spec.ts`: project and GitHub group `demo-sweep`, never part of `demo`. It runs nightly, by hand, or with `[e2e: demo-sweep]`.
- Lanes are split by sign-in, and each lane runs twice: on the release day, and six weeks on (servers pinned forward, story at the real date).
- Each sign-in opens every screen it can reach, reading a screen only when no API request is under way. It fails on:
  - any empty message `sweep-allowed.ts` does not allow;
  - a screen not reached in time;
  - a failed API call (the expected not-found answers are named by procedure, screen and reason in the test).
- A refused screen names the page that linked to it. Allowed product faults are printed as notices.
- `EmptyState` carries `data-empty="true"`: a contract this test relies on.

**On a site where the first version already ran.** This list comes from reading the code. It is untested: no test runs this version on a database the first version filled.
- Appear on the next release by themselves: everything in the profiles chapter, the birthdays, the monthly and today rows, the PF filings and registers, Neeraj and Pooja, and the closed opening.
- Need a reset:
  - the work anniversaries (joining dates cannot change);
  - Swati's confirmation (her joining day would fall in a closed month);
  - the onboarding step waiting for HR (that case was already checked);
  - Hema and Irfan;
  - the history leave of the payroll executive and the director (never added to a day already recorded).

**Allow-list.** It lists the rows with their sort (b rightly empty, c someone else's, d cannot be honest) and reason, and stale rows for the date six weeks on. An entry about a record's page names the record. No product fault is left on it (the last, joiners on the Company page, was fixed by `claude/company-joiners`). A fault found later gets an entry with `fault` and its fixing branch, taken off when the branch lands.

**How fast the demo goes stale without a release.** These rows are fixed to the release day, so the demo dates without a new release:
- After two working days: "who is out" (two days of leave from the release day; nobody on a weekly off or a holiday).
- Once a period that began after the release has ended: overtime ("not worked out yet", until HR or the next release works it out).
- About a week: the coming interview has passed.
- About two to three weeks: the director's delegation and the leave planned on the Team page.
- The next month: this month's claim paid, loss of pay, the PF return, the registers and "joiners this month".
- About four weeks: new joiners on the celebrations page.

A later release takes one thing away: the new joiner's first-week goals, the one open joining task, are marked done once they are more than a week late, and the manager's "My joining tasks" is then empty until a reset (no new joiner is added later). A first release leaves the task open whatever the weekday. On a host without a browser, where the joiner joins on a later release, it is open only if that release comes within a week of the joining day.

**People who leave after the first release.** Hetal and Pooja serve notice, and their last days pass on later releases. The pay chapter takes their final settlements through verification and approval before the run of their leaving month. A settlement a visitor left open or on hold (Sunil's, for example, if his contract end is approved on the site) makes that company's run wait, and the pay line says so; before, the whole chapter failed when it locked the run.

Release at least weekly to keep the demo alive, and every two weeks at the most, with one release in the first days of each month. Birthdays and work anniversaries never go stale.

**New packages, not in the story yet.** Travel, loans, revisions and increments, and goals and reviews came after the story. Their own screens (`NEW_PACKAGE_SCREENS` in sweep-allowed.ts) may show any empty message; an empty message they bring to an older screen is not allowed. A third piece of the story would add, through each package's own services and approvals:
- Travel: a trip planned and approved for a site visit, one taken and settled with its advance and fares, and one waiting for the manager.
- Loans: a salary advance approved and recovered through the pay runs (its deductions on the payslips, the run tying to the paisa), a loan being repaid, and a pause or early closure waiting.
- Revisions and increments: last year's increment cycle closed with its letters issued (an employee's letter under Me), one revision outside the band through its second approval step, and this year's cycle open for the managers.
- Goals and reviews: a cycle with goals set and one changed through approval, one-on-ones and feedback, self, peer and manager reviews in progress, and a calibration for HR.

**Release days.** Each attendance period has its overtime worked out once it has ended and is closed from the third day after its end, once a working day of the next period has passed (`periodPlan` in timeline.ts, checked for every day of two years). This includes today's month: a release from the 26th works out the period that ended on the 25th. `story-dates.int.test.ts` runs the whole story on 26 and 29 December 2026 and 28 February 2027.

**Run time.** A test holds the story's first run to three minutes; its notice on the Check run names the slowest chapters and steps. The story draws no payroll PDFs: the worker does, and for the browser tests `src/draw-outputs.ts` does after the release.

**Statement budgets.** Seconds depend on the machine, so each chapter also has a budget of database statements (`statementBudget`, beside its key), counted on a first release on 23 December 2026 and printed by `story-dates.int.test.ts` as the notice "Demo story statements". The rule for a new chapter is in `chapters/index.ts`. The budgets do not see slow work that sends no statements (encryption, the pay engine, drawing PDFs): for that, read `pay` and `time` against `people` in the same notice.

**Left open.** The bonus run fills itself from April 2027. Joiners and new-joiner celebrations are monthly and go stale six weeks after a release.
