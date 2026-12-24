# SolarHR — Work Packages and Status Board

Version 0.2 — staff-only scope. One row = one sub-chat. The orchestration chat owns this file; sub-chats do not edit it.
Model: **S** = Sonnet 5.5 high · **O** = Opus 5.5 · **S+R** = Sonnet builds, Opus reviews before merge.
Status: `todo` · `ready` (dependencies met) · `running` · `review` · `done`.
Feature IDs refer to [FEATURES.md](FEATURES.md).

## Phase 0 — Foundation

| WP | Title | Model | Depends | Scope | Done when | Status |
|---|---|---|---|---|---|---|
| 00 | Repo scaffold | S | — | Git, pnpm workspaces, TypeScript, lint, Vitest, Playwright, Docker Compose (Postgres, MinIO), CI script, folder layout, pinned versions; keep `data/private/` ignored | `pnpm dev`, `pnpm test`, `pnpm typecheck` work on a clean clone | done |
| 01 | Core schema, auth, roles, scope, audit | O | 00 | CORE-01..04, 06, 12; scope-check helper; field encryption helper; audit writer | Tests prove a department-scoped user cannot read another department; audit rows on every mutation | done |
| 02 | Approval engine and notifications | O | 01 | CORE-05, 07; workflows as data; maker-checker; delegation; escalation job; inbox API | Any module attaches a workflow with one call; sample entity tested | done |
| 03 | Design system, motion, app shell, showcase | O | 00 | UI-01..06; everything in DESIGN.md §2–7; ten signature screens as static showcases with sample data | Showcase runs in both themes; quality gates in DESIGN.md §8 pass; visual baselines saved | done |
| 04 | Documents, templates, e-sign, Excel kit | S | 01, 03 | CORE-08..11 | Sample letter PDF with signature; sample import round-trips with error report | done |
| 05 | Rules engine | O | 00 | RULE-01, 05, 07, 09 as a pure package | Unit tests for date boundaries, scope fallback (country → state → entity → grade), formula safety | done |
| 06 | Rules studio UI | S | 02, 03, 05 | RULE-02, 03, 04, 08 | A PT slab table is uploaded, approved and read back by date | done |
| 07 | Sign-in and account screens | S | 01, 03 | CORE-04 screens: staff sign-in, 2FA setup and challenge, candidate phone OTP, password reset, session list — built from the design system on the WP-01 auth API | A staff user and a candidate can sign in end to end in a browser test | done |

## Phase 1 — Hire to join

| WP | Title | Model | Depends | Scope | Done when | Status |
|---|---|---|---|---|---|---|
| 10 | Organisation, positions, hierarchy import | S | 01, 03, 04 | ORG-01..03, 09; import `data/private/Organizational Hierarchy.xlsx` with a review list (missing entity, shared email, bad phone, inferred reports-to) | 51 positions loaded: 37 filled, 14 vacant; review list shown | done |
| 11 | Org chart canvas | S | 10 | ORG-04..07 (position budget deferred: needs a new column); pan/zoom, search, vacant seats, drag to re-parent with approval, headcount plan | Chart renders all 51 seats smoothly; "Hire for this seat" opens a requisition draft | done |
| 12 | Employee records | S+R | 10 | PPL-01..05, 09; masked IDs; career timeline; directory | Profile complete for imported staff; reveal of a masked field is logged | done |
| 13 | Requisitions, openings, career page | S | 02, 11 | REC-01..04 | Vacant seat → approved requisition → published opening with apply link | done |
| 14 | Pipeline and candidates | S | 13 | REC-05..07, 10, 11; resume extraction (load `claude-api` skill) | Apply → card on board → drag through stages; resume fields extracted and confirmed | done |
| 15 | Interviews and scorecards | S | 14 | REC-08, 09, 12, 13 | Interview scheduled with invite; panel scorecards consolidated into a decision | done |
| 16 | Offers | S+R | 02, 04, 14, 30 | OFR-01..07 | Proposal within band → approval → letter → candidate accepts with signature | done |
| 17 | Candidate portal and verification desk | S | 16 | ONB-01..07, 14 | Candidate completes all steps on a phone; HR verifies item by item; rejects loop back | done |
| 18 | Joining, probation, conversion | S | 12, 17 | ONB-08..12 | Checklist done → employee code issued → seat shows filled on the org chart | done |
| 19 | Hiring analytics | S | 15, 16 | REC-14 | Funnel, time to fill and source reports on seed data | running |

## Phase 2 — Time

| WP | Title | Model | Depends | Scope | Done when | Status |
|---|---|---|---|---|---|---|
| 20 | Attendance | S | 05, 12 | ATT-01, 03..05, 08, 12 | Punch on web and phone produces daily records per rules | done |
| 21 | Verification up the line and period close | S+R | 02, 20 | ATT-06, 07, 09 | Period cannot close until each level verifies; payable days produced | done |
| 22 | Leave and holidays | S | 02, 05, 12 | LVE-01..05, 08 | Accrual by rule; holiday work creates comp-off; loss of pay reaches period close | done |
| 23 | Timesheets and productivity | S | 20 | ATT-10, 11 | Time logged to projects, approved, reported | running |
| 24 | Home, team and organisation spaces, approvals inbox | S | 20, 22 | ESS-01..05 | Each role lands on a useful home; inbox approves across modules | done |

## Phase 3 — Pay and comply

| WP | Title | Model | Depends | Scope | Done when | Status |
|---|---|---|---|---|---|---|
| 30 | Compensation setup | S+R | 05, 06, 10 | CMP-01..07; ORG-08 grade policy matrix; grade bands and allowance matrix; wage-rule validator. Scheduled early because offers need it | Structure assigned by grade; invalid structures blocked | done |
| 31 | Statutory rule packs (data) | O | 05 | All packs in COMPLIANCE.md §2, seeded with sources and `verified=false` | Each pack loads with test cases; sign-off list produced | done |
| 32 | Payroll engine | O | 05, 31 | PAY-04 as a pure package | Golden cases pass (mid-month join/exit, PF ceiling, ESI boundary, arrears, loss of pay, negative pay) | done |
| 33 | Payroll run workflow and UI | S+R | 02, 21, 22, 32 | PAY-01..03, 05..07, 12 | Draft → verify → approve → lock by different users; variance report | done |
| 34 | Payroll outputs | S | 04, 33 | PAY-08..11, 15 | Payslip, salary register, bank file, journal match engine totals to the paisa | done |
| 35 | Income tax | O | 32 | TAX-01, 03, 04, 07 as a pure calculator; declaration storage and screens, certificates and return data (TAX-02, 05, 06) follow as a later package | Golden tax cases for both regimes and both tax-law versions | done |
| 36 | Statutory filings and calendar | S+R | 34 | STAT-01..04, 07, 08 | ECR and ESI files validate against format; reminders fire | done |
| 37 | F&F, bonus, gratuity | O | 32, 33 | PAY-13, 14; STAT-05, 06 | Golden settlement cases pass | done |
| 38 | Revisions, loans, increment planning | S | 33 | CMP-08..10 | Arrears computed across a revision; loan EMIs deducted | done |
| 39 | Payments to former employees | O | 33, 33h, 37 | A bonus or other amount that falls due after exit is paid outside the monthly run, with tax and a payment record. Until then the bonus run stays `approved` and the screen says so | A post-exit bonus reaches `paid` for a leaver, by a separate approver | done |
| 33h | Payroll run: one release per hold under concurrency | O | 37 | Hardening found while verifying WP-37: two draft runs can choose the same held pay; the release-row insert surfaces a raw unique error; `lockRun` does not lock the run row; expenses reads releases with its own filter | Two runs racing for one hold: exactly one wins, the other gets a clear refusal (tested) | done |

## Phase 4 — Requests and rewards

| WP | Title | Model | Depends | Scope | Done when | Status |
|---|---|---|---|---|---|---|
| 40 | Expense claims and reimbursement | S | 02, 04, 12 | EXP-03, 04, 08..11 | Claim → verify → approve → paid; grade limits enforced | done |
| 41 | Bill photo → data | S | 40 | EXP-01, 02 (load `claude-api` skill) | Sample bills extracted; duplicates caught; low confidence goes to manual | ready |
| 42 | Travel | S | 40 | EXP-05, 06 | Advance settled against actuals with entitlement checks | done |
| 43 | Petty cash and vouchers | S+R | 40 | EXP-07 | Numbered vouchers; daily close; count variance flagged | running |
| 44 | Incentives | S+R | 05, 33 | INC-01..04 | Scheme as rule; cycle changed from bi-weekly to monthly without code; payout reaches payroll | done |
| 45 | Benefits and insurance | S | 17, 33 | BEN-01..04 | Portal enrolment flows into policy members; premium deducted | running |

## Phase 5 — Grow and care

| WP | Title | Model | Depends | Scope | Done when | Status |
|---|---|---|---|---|---|---|
| 50 | Goals, reviews, feedback | S | 02, 12 | PRF-01..04 | A review cycle runs end to end for one department | done |
| 51 | Recognition, surveys, announcements | S | 24 | PRF-05; ENG-01..03 | Pulse survey with anonymous results; policy acknowledgement tracked | running |
| 52 | Learning and skills | S | 12 | LRN-01..04; PPL-08 | Mandatory training assigned by grade and tracked | running |
| 53 | Helpdesk, grievance, POSH | S+R | 02 | HLP-01..03 | Restricted cases invisible outside the committee (tested) | done |
| 54 | Offboarding | S | 37, 55 | OFF-01..06 | Exit → clearance → settlement → letters → seat reopens as vacant | done |
| 55 | Assets, transfers, change requests | S | 12 | AST-01; PPL-06, 07, 10 | Asset recovery appears in clearance; promotion updates timeline | done |

## Phase 6 — Insight and extend

| WP | Title | Model | Depends | Scope | Done when | Status |
|---|---|---|---|---|---|---|
| 60 | Reports and dashboards | S | most | RPT-01, 02, 04 | Dashboard per role; standard reports export | todo |
| 61 | Report builder, automation, custom fields | S | 60 | RPT-03; CORE-13..15; UI-07 | A custom report is saved and scheduled; an automation fires an alert | todo |
| 62 | Assistant | S | 60 | AI-01..04; REC-15 (load `claude-api` skill) | Answers from policy with sources; respects the asker's permissions (tested) | todo |
| 63 | Integrations | S | per target | INT-03..08; ATT-02; ONB-13 — one sub-chat per integration | Each integration has a sandbox test | todo |
| 64 | Data migration and backup | S | 12, 33 | INT-01, 02 | Real data imported in a dry run; restore test passes | done |
| 65 | Security and privacy hardening | O | all | Permission audit, encryption review, DPDP items | Findings fixed or listed with owners | todo |

## Fix batches

Small changes that are not a package of their own. Each has a handoff in `docs/handoffs/`.

| Batch | Scope | Handoff | Status |
|---|---|---|---|
| Small fixes 1 | Defects found by the date-proofing run | `small-product-fixes.md` | done |
| Small fixes 2 | Day-first dates in the shared date picker and text helpers; failed lists show an error with a retry; hiring settings forms cannot save defaults over saved values; org chart says a moved holder moved | `small-product-fixes-2.md` | done |
| Settlements and seat moves | A person who moved seats stays in bonus claims and gratuity accruals; one definition of continuous service | `WP-37.md` (WP-55 follow-up) | done |
| Message guard and links | The notification guard read part of a link (a letter followed by nine or more digits in an identifier) as a bank account number and refused about one candidate message in sixty, with no reason recorded . Links, paths and identifiers are now blanked before the number checks, and a refused message records why | no handoff file; branch `claude/notification-guard-links` | done |
| Bank references per run | Two pay groups of one organisation with runs in the same month both got run number 01, so the second bank file was rejected. The run number is now counted across pay groups and kept once a file is made; a clash is refused in words | `bank-reference-per-run.md` | done |
| Test phones | Test helpers drew phone numbers from ten thousand values under a unique key, so a full check failed at random. They now take numbers that never repeat and are never one digit apart (the duplicate-candidate rule); 331 per test database | no handoff file; branch `claude/test-unique-phones` | done |
| Release slip in a regular run | A held salary released in a regular run to a person also paid in that run reached the register and the bank file but no payslip (since WP-33). A separate release slip, in the supplementary path's format, is now made when the run is paid | `release-slip-in-regular-run.md` | done |
| Queries one after another | About 45 places ran several reads at once on one database connection, which the driver warns about and a later version refuses. They now run one after another, and every module's database tests fail if a query starts on a busy connection | `sequential-queries-everywhere.md` | done |
| Checks on GitHub Actions | Full check and build on every push; the browser groups in nine parallel lanes by change, by hand or nightly. Pictures, speed limits and pinned dates stay on the laptop | `ci-github-actions.md` | done |
| Team page and test clocks | The Team page picks the period of the company the viewer's team works in and reads one clock throughout; every browser group puts the server test clocks back after a run | `team-page-clock.md` | done |
| Test database speed-up | Test databases are copied from one migrated template instead of migrating each; project rules moved from `CLAUDE.md` to `CONVENTIONS.md` | no handoff file; branch `claude/speed-fixes` | done |
| Demo story | Months of invented history for 13 demo sign-ins, made through the services on each release of the demo site; leaves visitors' changes alone | `demo-story.md` | done |
| Demo: no empty screens | A sweep of every screen for every demo sign-in; fill what can honestly be filled, keep the rest on an allow-list | `demo-empty-screens.md` | done |
| Joining tax declaration, one year | An earlier employer's income, declared deductions and the regime counted in every later tax year; now only in the year of joining | `joining-tax-year.md` | done |
| Links without access | Some roles were offered screens and records that refuse them; a link is now offered by the screen's own permission | `links-without-access.md` | done |
| Links without access, second part | The rules link on attendance settings and leave policy; 22 palette commands on the same registry; a test that every offered screen opens | `links-without-access-2.md` | done |
| Test promises and speed limits | Promises nobody waited for in tests; speed limits are measured on the laptop only, not on GitHub | no handoff file; branches `claude/unwatched-promises`, `claude/ci-speed-tests-laptop-only` | done |
| Period created twice | On the first day of a period two simultaneous readers could both create it, and one of them (a manager's whole home page) failed | no handoff file; branch `claude/period-create-race` | done |
| Leave: unknown is not empty | My leave said there was no holiday calendar and no leave while the balances were still loading or had failed | no handoff file; branch `claude/leave-unknown-not-empty` | done |
| Policy acknowledgement | An existing employee asked to acknowledge a policy was sent to the joiner's welcome page and could not do it; now read and signed on the Company page | `policy-acknowledge.md` | done |
| Overtime screen says why | "No overtime" also when nothing was worked out or people have no shift; with two companies the screen opened on the other one's period | `WP-21.md` | done |
| Small fixes 3, pay, access and records | Fifteen items: knock-out rules, unsigned letters, confirmer permission, bonus lock order, held-pay releases, settlement and bank references, queued run cancel, missing item after exit, contract ends, a leaver's sign-in reopened for released held pay | `small-product-fixes-3-pay.md` | done |
| Company page joiners | Ordinary staff saw "No joiners this month" because the page read the directory through the viewer's own scope | branch `claude/company-joiners` | done |
| Test database connect limit | Test and browser-test database clients gave up after 3 seconds on a busy machine; now 15 seconds, and the error reports the pool's state | branch `claude/test-db-connect` | done |
| Demo story dates | The story settled only its first leaver, so a release after a later leaver's month was refused at the pay run; the manager's joining task stayed open only on some weekdays. All three leavers are now settled before their month's run, and the task is open on any weekday of a first release. Still open: on a site that runs without a reset the manager's joining list empties after a week | branch `claude/demo-dates`; notes in `demo-empty-screens.md` | done |
| Users, roles and access | After setup nothing could create a second staff login or give anyone a role, and imports create no login. Logins for existing people, a one-time invitation for first sign-in, roles given and removed by two people, the first administrator appoints one more alone, once (owner's decision, 23 Dec 2026). Landed with helpdesk as batch A (migrations 0041, 0042); this month's joiners and the delegate search now answer only colleagues. Still open: no way back in the product when the only administrator cannot sign in and there is no SMS provider (owner's decision); roles cannot be edited permission by permission; the eight access screen pictures (`real-site-access-screens`, and `-phone`) were taken but never passed a comparison rerun | `access-admin.md` | done |
| Company set-up screens | No screen for a second legal entity, locations, document types, or the limits in approval routes on a real site. Landed (migration 0043): entities, locations, document types and limits are changed by two people, the approver reads a before-and-after with PAN and account numbers masked, an entity in use cannot be closed, product document types cannot be removed. Reviewed twice. Still open: the lock-before-read on proposing a change has no test of its own; the 32 screen pictures (`org-company`, `org-company-phone`) were taken unseen | `company-setup.md` | done |
| Reference data on a real site | With demo mode off a release seeded nothing. Each module's reference data (role grants, approval routes, templates, rule packs) is now applied once per item and recorded, and a release never undoes a change made on the site; a one-time setup page creates the first organisation and administrator; staff sign in without an SMS provider; unverified statutory values stop a real pay run, a final settlement and a bonus run, and a shipped value needs two people to verify. Not usable beyond setting up until users and roles land | `reference-data.md` | done |
| What a login with no role can read | Batch A added a role with one permission (external committee member) and so showed what any signed-in login could read. Landed: all 1,025 procedures classed (547 ask for a permission, 444 open of which 373 serve only the caller's own records and 70 are harmless to any sign-in, 28 candidate-only, 6 without sign-in); a test calls every one as a login with no role and as an external member and searches each answer for planted names, pay, PAN, bank account, date of birth, file name and complaint text; a new procedure with no class fails the tests; the leaks found are closed; approvals are delegated and reassigned between colleagues only, and somebody who has left is not a colleague whatever roles the login keeps. Still open: the test database has no row for 43 kinds of record (candidate, offer, joining, payroll run and others), so those procedures are tried with made-up ids only; four procedures reject the test's input before asking who is calling (`documents.consent.record`, `documents.upload.request`, `hiring.applications.enter`, `interviews.scorecard.submit`); Aadhaar, addresses, family members and ratings are not planted; 46 procedures tell a caller who knows an id that the record exists (for WP-65) | `role-less-audit.md` | done |
| Demo story fixed release days | Main's test job went red at 10:00 IST on 24 Dec 2026: the story test releases on 23 Dec 2026, the hiring chapter books an interview for the next working day, and recruitment refuses it by the real clock once that day has passed. A release on a fixed day now runs with its whole process clock on that day (`packages/modules/demo/src/story/release-on.ts`); no release day or check was dropped. The demo inbox cap is raised from four to six, HR from five to seven, on the owner's word (24 Dec 2026) | `test-date-proofing.md` | done |
| Small fixes 4 | Found while batch A, WP-44 and WP-64 were checked. Unstable tests: the joining test "offer letter is still rendering after 5 sweeps" (`packages/modules/joining/src/fixtures.ts:288`) failed once each for two unrelated branches; the demo sweep once timed out loading `/staff/attendance/holiday-work` on the phone (hradmin, six weeks on). The org-chart headcount contrast test is fixed (it waits for the rows to finish fading in). Code: `recruitment/src/pipeline/register.ts:12` adds its hooks on every call; `offers/src/send.ts:155` sends the template text by SMS; `payrollCanLock` (`rules-admin/src/signoff.ts:314`) is unused; the build warns about `node:crypto` on the Edge runtime in core setup; the workspace has a cycle compensation, joining, offers. Not built: an editor for approval routes. The demo's first release with the access chapter signs out the payroll demo login. Dates that will expire: `packages/modules/compensation/src/compensation.int.test.ts:708` and `:733` use a joining date of 2027-01-15 and turn main red from 16 Jan 2027 (do this first); the demo statutory packs end 31 Mar 2027, which tests releasing on the real day meet from late February; the seeded Quality Engineer opening (`recruitment/src/seed.ts:281`) and `apps/web/e2e/hiring/support.ts:51` close on 31 Dec 2027. HR's home makes about 199 queries against a test limit of 200 (`home/src/home.int.test.ts:349`), so new modules load their home part in a request of their own. From the role-less audit: run its every-procedure test on a database that holds the demo story, and give the four procedures above an input their services accept. Also: `packages/ui/src/motion/primitives.tsx:145` rounds every count-up frame, so a tile given a fraction flashes 0 and 1 | `small-product-fixes-4.md`; branch `claude/small-fixes-4-24f9cc` | running |
| Helpdesk follow-ups | Confidential attachments were not copied by a backup, and an administrator could take over a committee member's login. Landed (migration 0046): a backup copies confidential files and is told only each file's random key, size and checksum, readable by the backup's own job alone; every committee member, the external one too, is a guarded login for as long as they sit, set and lifted by the membership row itself. Still open, for the owner (WP-65): the text of a confidential matter is plain in the database and so in a backup, and attachments are stored as uploaded, so whoever holds a backup with its key, or the storage credentials, can read them | `WP-53.md` | done |
| Saved pictures | Sessions can no longer open picture files, so pictures are updated by size and share of pixels only (batch A's 24 sidebar pictures, on the owner's word, 23 Dec 2026; company set-up's 32 first pictures and batch B's 20 updated and 36 first pictures on the same terms, 24 Dec 2026, none of them looked at). A sidebar picture of a short list keeps its size when one entry goes, and the tolerance then hides it (interviewer, former employee lost Company and still passed). Wanted: one clean regeneration of every saved picture in a single slot with someone looking, and a comparison that fails on a missing entry | none yet | ready |
| Small fixes 3 | About 33 native date and month inputs still print the browser's own format (move them to the shared date picker); attendance shift and pattern sheets start with an empty "Effective from"; a replacement requisition says a moved holder "left"; older pages hide a loaded list when a background refresh fails; lists with no error state or retry; an untitled load error cannot tell "no access" from a failure; calendar day names west of UTC; "Sep" and "Sept"; the payment dialog replaces a loaded date with the error on a failed background refresh; the bank-file dialog has no failed state; the org-chart performance tests fail at exactly 100 ms on a busy machine; the joining browser tests rely on the attendance clock other lanes leave behind and fail when run alone (`apps/web/e2e/joining/flow.spec.ts`, set and restore the clock there); the period-close confirmer is chosen without checking the verify permission; the reference on a settlement statement is not guaranteed unique; interview and assessment screens still show a generic refusal text, and an offer's trail does not show why a message was refused; a queued payroll run cannot be cancelled while the worker is down; the shell pictures' 0.5% tolerance hides a new navigation entry; an unsigned seat-move letter is visible to the person as their own document; a clock that runs backwards between two runs of one month refuses the later run's bank file; bonus-run approve and send-back lock the run before the approval request, the opposite of the inbox (`packages/modules/settlements/src/bonus.ts`); a resignation HR closed still reads "Taken back" in the person's requests list and on home (the detail view says "Closed by HR"); a late asset clearance opened from the assets screens for a rehired person's first exit defaults to today's date; `packages/core/src/documents/owners.int.test.ts` builds its sample PDF twice and fails when the two differ in length; navigation access runs queries at once on one connection (`packages/modules/home/src/access.ts`), which the database driver warns about; the rule packs browser tests sometimes fail at their date check when run alone; the "Ctrl" shortcut hint in menus has too little contrast on Windows and Linux (`packages/ui/src/components/menu.tsx`); "Submit application" sticks out of its card on a 360 px phone (`WizardPage` in `packages/ui/src/patterns/layouts.tsx`); held pay released after a leaver's access window ends makes a payslip nobody is told about and the person cannot open; a second hold chosen onto a row that already releases one replaces the first without saying so (`packages/modules/payroll-run/src/holds.ts`); release payslips show today's job title, department and grade, not the held month's; an item found missing after someone has left cannot be recorded (no handover after the exit date, an approved clearance cannot be reopened); the daily job proposes contract ends only for people who came through joining; the browser tests' database client gives up after 3 seconds, which once stopped everything after `payout-setup`; nothing says who is covered by ESIC before a payroll has run, so the numbers cannot be asked for up front; the company page makes one extra round trip for public openings (`packages/modules/home/src/organisation.ts`); the test watch would raise a false alarm if a query throws before it returns a promise, and cannot see a cursor; pictures may differ by 0.5%, enough to hide changed words on a desktop screen: assert the words that matter; a release slip reads the whole held run for each released person; no yearly tax declaration exists, so from the second year nobody can choose the old regime or claim deductions (a package of its own); pay from another legal entity in the same tax year is not treated as an earlier employer's (CA question too); anyone who may read interviews can read which screening answers reject an applicant (`listScreeningQuestions`); within one browser chain later groups still run on clocks pinned by earlier ones (teardowns run at the end); the headcount contrast test (`e2e/org-chart/a11y.spec.ts`) measures rows while they fade in; seeding the demo organisation in every test file is now the slow part of the tests; a second, seeded template would help; first in this batch, because they keep GitHub red: "Submit application" overflows its card at 360 px (`e2e/hiring/flow.spec.ts:184`), and the menu shortcut hint has too little contrast; no approval is ever routed to the HR executive role (a question for the owner: should it be?); on a 360 px phone "Issue employee code" covers the "Employment" heading on the job tab; a run left `running` by a worker that died can be neither computed nor cancelled (`payroll-run/src/compute.ts`); reading periods creates past months as empty open periods; an upgrade test for the demo story on a site that ran an earlier version (nightly); the showcase contrast test measures rows while they fade in (`e2e/showcase/a11y.spec.ts`, components-data); saved pictures within the 0.5% tolerance still show old date fields: one clean regeneration of all pictures; attendance sign-off loads the whole period twice (`packages/modules/period-close/src/verification.ts:636`, `:716`); the demo story has no travel, loans, revisions, increments or goals yet (their 30 routes are on the sweep's allow-list as "New package, not in the story yet"); the demo story test took 140 s of its 180 s limit on a slow GitHub machine: widen the margin; a settlement does not yet read a leaver's outstanding loan balance (`outstandingLoanBalance`) or unsettled travel advances (`unsettledAdvances`); the web database pool of 10 can fill if ten bank files for one organisation and month are made at once; the candidate timeline shows no notice when its refresh fails, so it can stay stale after a message is sent (`apps/web/src/components/hiring/candidate-record.tsx`; `e2e/pipeline/flow.spec.ts:233` failed once on a busy machine); the loans list browser test gives a cold page 15 s and fails on a busy machine (`e2e/loans/screens.spec.ts:52`): warm the route in the setup; the rules browser reset deletes every rule version not marked as seed data, so the packs picture shows "No rule" for attendance, overtime and payroll policy; browser stories give their invented people PANs by the first letter of a prefix and bank accounts by its length (`addTeamKyc`): W3, X4 and Y5 are taken, and a new story that repeats one fails only when it runs after the other in one database | screens part (`small-product-fixes-3.md`) done and the pay part done (its own row); their items are still in this list, the rest are open | ready |

## Dispatch order

1. WP-00 alone.
2. WP-01, WP-03 and WP-05 in parallel (no shared files). WP-03 is the look of the whole product — it gets a design review before anything is built on it.
3. WP-02, WP-04; then WP-06.
4. WP-10 → WP-11 and WP-12 in parallel → WP-30 (needed by offers) → WP-13 → 14 → 15 → 16 → 17 → 18.
5. WP-31 and WP-32 start as soon as WP-05 is done; they need no screens.

Count (52 packages): 32 Sonnet, 9 Sonnet + Opus review, 11 Opus.

## Brief template (the orchestrator fills this per package)

```
WP-<id> <title> · model · branch wp/<id>-<slug>
Goal: <one sentence outcome>
Features: <IDs with the one-line text copied in — the sub-chat does not open FEATURES.md>
Read first: CLAUDE.md, docs/handoffs/<deps>.md, <specific files>
Screens: <page pattern from DESIGN.md §5 per screen; components to use>
Create/own: <folders and migration file name>
Do not touch: <other modules, shared contracts, packages/ui internals>
Contracts: <types/functions to use or expose>
Rules: <business rules and edge cases; golden cases if any>
Done when: <checks from the table> + standard definition of done
Hand off: write docs/handoffs/WP-<id>.md (≤ 20 lines)
```
