# SolarHR — Feature Catalogue

Version 0.2 — staff-only scope.
Priority: **P0** = needed for first real use of that module · **P1** = soon after · **P2** = later.
Parity: **B** = BambooHR · **Z** = Zoho People · **G** = greytHR · **U** = from your notes · **+** = our addition.
IDs are stable; work-package briefs refer to them.

## CORE — Platform core

| ID | Feature | Pri | Parity |
|---|---|---|---|
| CORE-01 | Legal entities with their own PF/ESI/PT/LWF registrations, letterhead and bank account | P0 | G |
| CORE-02 | Locations (head office, branch, project site) with state and optional GPS boundary | P0 | Z |
| CORE-03 | Roles and permissions with scope (all / entity / department / team / self); custom roles; field-level masking | P0 | B Z |
| CORE-04 | Login: phone OTP (candidates), password or SSO + 2FA (staff); IP and geo restrictions | P0 | U Z |
| CORE-05 | Approval engine: multi-step, by grade/amount/department, delegation, escalation, maker-checker | P0 | U B Z |
| CORE-06 | Audit trail with before/after values; activity log per record | P0 | U Z |
| CORE-07 | Notifications: in-app, email, SMS, WhatsApp; templates per event | P1 | Z |
| CORE-08 | Document store: versions, expiry reminders, access by role, employee consent | P0 | Z |
| CORE-09 | Letter, email and form templates with merge fields → PDF | P0 | Z |
| CORE-10 | E-signature on letters and policies (typed/drawn, with audit record) | P1 | B Z |
| CORE-11 | Excel import/export kit with templates, dry run and row-level errors | P0 | U |
| CORE-12 | Number sequences (employee code, requisition, offer, voucher) per entity/year | P0 | + |
| CORE-13 | Automation: triggers → email alerts, field updates, task checklists, webhooks, scheduled jobs | P1 | Z |
| CORE-14 | Custom fields and custom forms per module | P2 | Z |
| CORE-15 | Sandbox to try configuration before going live; recycle bin restore | P2 | Z |
| CORE-16 | All text in translation files (English at launch) | P0 | + |

## UI — Design system (full spec in DESIGN.md)

| ID | Feature | Pri | Parity |
|---|---|---|---|
| UI-01 | Design tokens, light and dark themes, typography, elevation, materials | P0 | + |
| UI-02 | Motion presets and page/shared-element transitions; reduced-motion support | P0 | + |
| UI-03 | App shell: translucent sidebar, top bar, inspector panel, responsive down to phone | P0 | + |
| UI-04 | Command palette (⌘K): navigate, search people/candidates, run actions; keyboard shortcuts everywhere | P0 | + |
| UI-05 | Page patterns: list, detail, wizard, board, calendar, inspector, empty and loading states | P0 | + |
| UI-06 | Data table: sort, filter, saved views, column chooser, inline edit, bulk actions, export | P0 | B Z |
| UI-07 | Global search across people, candidates, documents, requests | P1 | B |

## RULE — Rules studio

| ID | Feature | Pri | Parity |
|---|---|---|---|
| RULE-01 | Versioned, effective-dated rule packs scoped by country/state/entity/grade | P0 | U |
| RULE-02 | Edit in Payroll Settings with second-person approval | P0 | U |
| RULE-03 | Upload rule tables from Excel (PT slabs, tax slabs, LWF, holidays, grade entitlements) | P0 | U |
| RULE-04 | Import/export a full rule pack as a file | P1 | U |
| RULE-05 | Formula language for components and eligibility, with a test box | P0 | G |
| RULE-06 | Simulation against the last closed payroll, per employee | P1 | + |
| RULE-07 | Old Act / new Code switch per rule per state | P0 | + |
| RULE-08 | Change log and "what changed since last run" | P1 | U |
| RULE-09 | Policy rules on the same engine: leave, attendance, expense limits, incentives, approval limits | P0 | U |

## ORG — Organisation and positions

| ID | Feature | Pri | Parity |
|---|---|---|---|
| ORG-01 | Departments, designations, grades (C-Suite, L1–L9), cost centres | P0 | B Z |
| ORG-02 | Position master: title, department, grade, reports-to, entity, location, status (filled / vacant / frozen / planned) | P0 | + |
| ORG-03 | Import the hierarchy Excel → positions and people, with a review list for gaps | P0 | U |
| ORG-04 | Interactive org chart: pan, zoom, search, collapse by department; vacant seats shown and clickable | P0 | B Z |
| ORG-05 | Org chart editor: drag to change reporting line, with effective date and approval | P1 | + |
| ORG-06 | "Hire for this seat" from any vacant position → pre-filled requisition | P0 | U |
| ORG-07 | Headcount plan: approved vs filled vs open by department and grade; budget per position | P1 | B |
| ORG-08 | Grade policy matrix: salary band, allowances, notice period, probation, approval limits, travel class per grade | P0 | U |
| ORG-09 | Roles and responsibilities / job description per position | P0 | U |
| ORG-10 | Succession and span-of-control views | P2 | + |

## REC — Recruitment

| ID | Feature | Pri | Parity |
|---|---|---|---|
| REC-01 | Hiring requisition: position, grade, budget, reason (new/replacement), target date; approval by department head → HR → director by grade | P0 | U |
| REC-02 | Job opening from requisition; job description library with templates per role | P0 | B |
| REC-03 | Branded career page and per-job apply links; mobile application form | P0 | B |
| REC-04 | Sources: referral (with reward tracking), agency (with fee terms), job-board links, walk-in, internal move | P1 | B |
| REC-05 | Resume upload → extracted profile (education, experience, solar EPC experience, skills) | P0 | B |
| REC-06 | Pipeline board per opening: drag between stages; custom stages per grade | P0 | B |
| REC-07 | Candidate profile: resume viewer, timeline, notes, mentions, tags, duplicate detection | P0 | B |
| REC-08 | Interview scheduling with calendar invites; panel; video link | P0 | B |
| REC-09 | Scorecards per role with competencies; consolidated feedback; hire / no-hire decision record | P0 | B |
| REC-10 | Candidate emails and SMS from templates; bulk actions; status updates | P0 | B |
| REC-11 | Talent pool: search past candidates by skill, experience, location; re-engage | P1 | B |
| REC-12 | Screening questions and knock-out criteria; assessment links | P1 | B |
| REC-13 | Reference and background checks record | P1 | B |
| REC-14 | Hiring analytics: time to fill, stage conversion, source quality, offer acceptance, cost per hire | P1 | B |
| REC-15 | Assistant: rank applicants against the job description, draft interview questions, summarise feedback | P2 | B |

## OFR — Offers

| ID | Feature | Pri | Parity |
|---|---|---|---|
| OFR-01 | Salary proposal builder: pick grade → structure auto-fills → live CTC, in-hand, statutory split, band check, 50% wage-rule check | P0 | U |
| OFR-02 | Compare with current CTC, band position and internal peers | P1 | B |
| OFR-03 | Offer approval workflow by grade and CTC band | P0 | U B |
| OFR-04 | Offer letter from template with annexure; live preview | P0 | U Z |
| OFR-05 | Send by email/SMS/WhatsApp link; candidate accepts, declines or asks to revise; e-signature | P0 | U B |
| OFR-06 | Revision history, expiry, reminders, withdrawal | P0 | U |
| OFR-07 | Appointment letter on joining | P0 | Z |

## ONB — Candidate portal and joining formalities

| ID | Feature | Pri | Parity |
|---|---|---|---|
| ONB-01 | Candidate login by phone OTP; guided steps with progress; works on phone | P0 | U Z |
| ONB-02 | Document checklist configurable by grade, entity and state; mandatory vs optional; photo capture or upload | P0 | U |
| ONB-03 | Candidate fills personal, family, education, experience, bank details | P0 | U Z |
| ONB-04 | Statutory declarations: PF (previous UAN, nomination), ESI family, gratuity nomination | P0 | U G |
| ONB-05 | Tax: regime choice, investment declaration, previous-employer income | P0 | U G |
| ONB-06 | Health insurance enrolment: dependants and nominee | P0 | U B |
| ONB-07 | HR cross-verification: document beside entered data; accept or reject each item with reason; candidate fixes and resubmits | P0 | U |
| ONB-08 | Joining checklist with owners and due dates: HR, IT, admin, manager (laptop, email, SIM, ID card, seat, induction) | P0 | U B Z |
| ONB-09 | Convert to employee: code issued, position filled, payroll profile created | P0 | U |
| ONB-10 | Policy acknowledgement and e-sign (code of conduct, POSH, IT policy) | P1 | B Z |
| ONB-11 | Welcome page: first-day plan, team, manager, buddy | P1 | B |
| ONB-12 | Probation tracking, review reminder, confirmation or extension letter | P0 | Z |
| ONB-13 | Verification services: bank penny-drop, PAN, DigiLocker | P2 | + |
| ONB-14 | Re-trigger onboarding; assisted mode where HR fills on the candidate's behalf | P1 | Z |

## PPL — Employee records

| ID | Feature | Pri | Parity |
|---|---|---|---|
| PPL-01 | Profile: personal, contact, family, nominees, emergency contact, education, prior experience | P0 | B Z |
| PPL-02 | Statutory IDs: Aadhaar (masked), PAN, UAN, ESIC number, bank account | P0 | U G |
| PPL-03 | Career history timeline: position, grade, salary, manager — effective-dated | P0 | Z |
| PPL-04 | Documents per employee with expiry | P0 | B Z |
| PPL-05 | Directory and people search; profile cards | P0 | B Z |
| PPL-06 | Profile change requests with approval | P1 | B |
| PPL-07 | Transfers, promotions, redesignations with letters | P1 | Z |
| PPL-08 | Skills and certifications with expiry | P1 | Z |
| PPL-09 | Bulk import and bulk update from Excel | P0 | B Z |
| PPL-10 | Birthdays, work anniversaries, new joiners | P2 | B |

## ATT — Attendance and time

| ID | Feature | Pri | Parity |
|---|---|---|---|
| ATT-01 | Punch in/out on web and phone; optional selfie and GPS boundary; work-from-home and on-duty | P0 | U Z |
| ATT-02 | Biometric device import | P1 | Z G |
| ATT-03 | Shifts, rosters, weekly offs | P0 | Z |
| ATT-04 | Rules by grade: grace, late, early leaving, half-day, minimum hours, auto check-out | P0 | Z |
| ATT-05 | Regularisation request and approval | P0 | Z |
| ATT-06 | Verification up the reporting line before period close ("pyramid") | P0 | U |
| ATT-07 | Overtime calculation and approval | P1 | U Z |
| ATT-08 | Work on holiday or weekly off → comp-off or extra pay per policy | P0 | U |
| ATT-09 | Period close: attendance frozen, payable days handed to payroll | P0 | G |
| ATT-10 | Timesheets: time against projects/tasks, breaks, approval, export | P1 | U B Z |
| ATT-11 | Productivity view: hours by project, utilisation, attendance trends per team | P1 | U |
| ATT-12 | Attendance calendar per employee; team view for managers | P0 | Z |

## LVE — Leave and holidays

| ID | Feature | Pri | Parity |
|---|---|---|---|
| LVE-01 | Holiday calendars per location; optional holidays | P0 | U Z |
| LVE-02 | Leave types: paid/earned, casual, sick, comp-off, unpaid, maternity/paternity, bereavement, custom | P0 | U Z |
| LVE-03 | Accrual, proration and eligibility by rule | P0 | Z |
| LVE-04 | Apply, approve, cancel, extend; half day; team calendar; who's out | P0 | B Z |
| LVE-05 | Comp-off earned from holiday work, with expiry | P0 | U Z |
| LVE-06 | Sandwich rules, carry forward, lapse, encashment, negative balance | P1 | Z |
| LVE-07 | Year-end processing; balances on payslip | P1 | G |
| LVE-08 | Loss of pay and its reversal feeding payroll | P0 | Z G |

## ESS — Home and self-service

| ID | Feature | Pri | Parity |
|---|---|---|---|
| ESS-01 | My space: punch, leave balance, payslip, tasks, requests, goals | P0 | Z |
| ESS-02 | Team space: who's in, pending approvals, team calendar, team goals | P0 | Z |
| ESS-03 | Organisation space: announcements, policies, new joiners, holidays, directory | P1 | Z |
| ESS-04 | Approvals inbox across all modules; bulk approve; approve from phone | P0 | B Z |
| ESS-05 | Installable phone experience with push notifications | P1 | B Z |

## CMP — Compensation

| ID | Feature | Pri | Parity |
|---|---|---|---|
| CMP-01 | Salary components with formulas, taxability, PF/ESI/bonus flags | P0 | G |
| CMP-02 | Structure templates per grade; assign with effective date | P0 | Z G |
| CMP-03 | Allowances per grade: HRA, conveyance, site/project, mobile, food, vehicle, daily allowance by city tier | P0 | U |
| CMP-04 | Allowance request and approval outside entitlement | P0 | U |
| CMP-05 | Salary bands per grade; band position on every profile | P1 | B |
| CMP-06 | 50% wage-rule validator on every structure | P0 | + |
| CMP-07 | Per-employee contribution settings: PF basis, voluntary PF, ESI, PT state, LWF — with approval | P0 | U |
| CMP-08 | Revisions with effective date, arrears, revision letter | P1 | Z |
| CMP-09 | Increment cycle planning: budget, manager proposals, approvals, bulk letters | P2 | B |
| CMP-10 | Loans and salary advances with EMI schedule | P1 | G |

## PAY — Payroll

| ID | Feature | Pri | Parity |
|---|---|---|---|
| PAY-01 | Pay groups per entity; monthly cycle with configurable cut-off | P0 | G |
| PAY-02 | Inputs gathered automatically: attendance, leave, incentives, reimbursements, loans; manual adjustments with approval | P0 | U G |
| PAY-03 | Pre-run checks: missing bank/PAN/UAN, joiners, exits, unverified attendance | P0 | G |
| PAY-04 | Calculation: proration, earnings, arrears, deductions, PF, ESI, PT, LWF, TDS, rounding, net pay | P0 | U G |
| PAY-05 | Run stages: draft → cross-verify → approve → lock → pay, each by a different person | P0 | U G |
| PAY-06 | Variance report against the previous run | P0 | G |
| PAY-07 | Hold and release salary | P1 | G |
| PAY-08 | Payslip PDF on portal and email; salary slip adjustments shown clearly | P0 | U G |
| PAY-09 | Salary register generated automatically per run | P0 | U G |
| PAY-10 | Bank payout file per bank format; payment status | P0 | G |
| PAY-11 | Accounting journal export for Tally by department and cost centre | P1 | G |
| PAY-12 | Off-cycle and supplementary runs | P1 | G |
| PAY-13 | Full and final settlement | P0 | G |
| PAY-14 | Statutory bonus and ex-gratia run | P1 | U |
| PAY-15 | Cost reports by department, grade, entity, location | P1 | G |

## TAX — Income tax

| ID | Feature | Pri | Parity |
|---|---|---|---|
| TAX-01 | Regime selection with side-by-side comparison | P0 | U G |
| TAX-02 | Investment declaration window; proof upload; verification | P0 | U G |
| TAX-03 | Monthly TDS projection; tax sheet visible to employee | P0 | U G |
| TAX-04 | HRA, perquisites, previous-employer income | P1 | G |
| TAX-05 | Annual tax certificate generation | P1 | G |
| TAX-06 | Quarterly TDS return data export | P1 | G |
| TAX-07 | Both tax laws supported by payment date | P0 | + |

## STAT — Statutory compliance

| ID | Feature | Pri | Parity |
|---|---|---|---|
| STAT-01 | PF: monthly ECR file, challan record, UAN tracking | P0 | U G |
| STAT-02 | ESI: monthly contribution file, contribution periods | P0 | U G |
| STAT-03 | Professional tax by state: deduction and returns | P0 | U G |
| STAT-04 | Labour welfare fund | P1 | G |
| STAT-05 | Statutory bonus: eligibility, calculation, register | P1 | U |
| STAT-06 | Gratuity: eligibility, accrual, payout | P1 | G |
| STAT-07 | Statutory registers per entity | P1 | U G |
| STAT-08 | Compliance calendar with due dates, owners, reminders, challan upload | P0 | + |

## EXP — Expenses, travel and cash

| ID | Feature | Pri | Parity |
|---|---|---|---|
| EXP-01 | Photo of bill → vendor, date, amount, GSTIN, tax split, category; employee confirms | P0 | U |
| EXP-02 | Duplicate bill detection | P0 | + |
| EXP-03 | Expense claim with multiple bills; limits by grade; project/cost centre | P0 | U |
| EXP-04 | Request cycle: submit → verify → approve → pay; status visible to claimant | P0 | U |
| EXP-05 | Travel request: purpose, route, advance; entitlement by grade (mode, class, hotel cap, daily allowance) | P0 | U |
| EXP-06 | Travel settlement: advance against actuals | P0 | U |
| EXP-07 | Petty cash: float, numbered cash vouchers, daily cash book, reconciliation | P0 | U |
| EXP-08 | Accident / emergency expense with fast-track approval | P1 | U |
| EXP-09 | Paper log: printable voucher/claim with serial and QR; mark original received | P0 | U |
| EXP-10 | Paid with salary or separately; taxable split; Tally export | P0 | U |
| EXP-11 | Spend dashboard and ageing of pending claims | P1 | + |

## INC — Incentives

| ID | Feature | Pri | Parity |
|---|---|---|---|
| INC-01 | Schemes as rules: target-based, slab, per-deal (sales), project milestone, referral, retention | P0 | U |
| INC-02 | Adjustable processing cycle (default bi-weekly): compute → verify → approve → pay | P0 | U |
| INC-03 | Inputs by upload or entry (sales closed, MW commissioned, approvals obtained) | P0 | U |
| INC-04 | Payout through payroll or off-cycle; statement to employee | P0 | U |

## BEN — Benefits and insurance

| ID | Feature | Pri | Parity |
|---|---|---|---|
| BEN-01 | Policies: group health, accident, term; coverage by grade | P0 | U B |
| BEN-02 | Enrolment of employee and dependants; changes on life events | P0 | U B |
| BEN-03 | Premium deduction in payroll; e-card on profile | P1 | U |
| BEN-04 | Claims log and status | P1 | U |
| BEN-05 | Total rewards statement per employee | P2 | B |

## PRF — Performance

| ID | Feature | Pri | Parity |
|---|---|---|---|
| PRF-01 | Goals and OKRs: company → department → individual alignment; progress check-ins | P0 | B Z |
| PRF-02 | Review cycles: self, manager, peer/360; templates per grade | P0 | B Z |
| PRF-03 | Continuous feedback and 1:1 notes | P1 | B Z |
| PRF-04 | Rating calibration and distribution view | P1 | B |
| PRF-05 | Recognition: peer kudos tied to company values; awards | P1 | B |
| PRF-06 | Review outcome feeds increment planning (CMP-09) | P2 | B |

## ENG — Engagement

| ID | Feature | Pri | Parity |
|---|---|---|---|
| ENG-01 | Surveys and pulse surveys; anonymous option; recurrence comparison | P1 | B Z |
| ENG-02 | eNPS with trend and department breakdown | P1 | B |
| ENG-03 | Announcements and policy documents with acknowledgement tracking | P1 | Z |

## LRN — Learning

| ID | Feature | Pri | Parity |
|---|---|---|---|
| LRN-01 | Courses (video, document, link), learning plans by role/grade | P2 | Z |
| LRN-02 | Assessments and certificates | P2 | Z |
| LRN-03 | Training calendar, attendance, feedback; mandatory training tracking (safety, POSH) | P1 | Z |
| LRN-04 | Skill matrix per department | P2 | Z |

## HLP — Helpdesk

| ID | Feature | Pri | Parity |
|---|---|---|---|
| HLP-01 | HR cases: categories, priorities, owners, response-time targets, FAQ | P1 | Z |
| HLP-02 | Grievance redressal with committee workflow | P1 | + |
| HLP-03 | POSH complaints with restricted access | P1 | + |

## OFF — Offboarding

| ID | Feature | Pri | Parity |
|---|---|---|---|
| OFF-01 | Resignation, termination, contract end, retirement flows with approvals | P0 | Z |
| OFF-02 | Notice period tracking, buy-out, last working day | P0 | Z |
| OFF-03 | Clearance checklist across departments | P0 | Z |
| OFF-04 | Triggers full and final settlement with deadline tracker | P0 | G |
| OFF-05 | Relieving and experience letters | P0 | Z |
| OFF-06 | Exit interview; rehire eligibility; position reopens as vacant | P1 | Z |

## AST — Assets

| ID | Feature | Pri | Parity |
|---|---|---|---|
| AST-01 | Asset register; issue and return against employee; recovery at exit | P1 | B |

## RPT — Reports and dashboards

| ID | Feature | Pri | Parity |
|---|---|---|---|
| RPT-01 | Standard reports per module with filters and Excel/PDF export | P0 | B Z G |
| RPT-02 | Role dashboards: headcount, vacancies, hiring funnel, attendance, payroll cost, attrition, pending approvals, compliance | P0 | B |
| RPT-03 | Custom dashboards and report builder; saved and scheduled reports | P1 | B Z |
| RPT-04 | Attrition and retention analytics; benchmarks against own history | P1 | U B |

## AI — Assistant

| ID | Feature | Pri | Parity |
|---|---|---|---|
| AI-01 | Ask HR questions answered from company policy and the person's own data | P2 | B Z |
| AI-02 | Draft job descriptions, letters, emails, survey questions | P2 | B Z |
| AI-03 | Natural-language reports ("attrition in O&M this year") | P2 | Z |
| AI-04 | Anomaly flags in payroll variance and attendance | P2 | + |

## INT — Integrations and migration

| ID | Feature | Pri | Parity |
|---|---|---|---|
| INT-01 | Data migration: employees, balances, salary history from Excel or current payroll tool | P0 | U |
| INT-02 | Nightly replica and backup with restore test ("mirroring") | P0 | U |
| INT-03 | Email, SMS, WhatsApp gateways; calendar sync | P1 | Z |
| INT-04 | Tally export; bank file formats | P1 | G |
| INT-05 | Biometric devices | P1 | Z |
| INT-06 | e-Sign, DigiLocker, bank verification | P2 | + |
| INT-07 | Job boards and LinkedIn posting | P2 | B |
| INT-08 | Public API and webhooks | P2 | B Z |

## Parity summary

| Reference capability | Where it lives |
|---|---|
| BambooHR: applicant tracking, candidate experience, onboarding tasks | REC, OFR, ONB |
| BambooHR: employee records, reporting, custom dashboards, benchmarks, mobile | PPL, RPT, ESS |
| BambooHR: time tracking, time off, payroll, benefits | ATT, LVE, PAY, BEN |
| BambooHR: satisfaction, performance, recognition | ENG, PRF |
| BambooHR: compensation planning, benchmarking, approvals | CMP, OFR |
| BambooHR: AI layer, integrations | AI, INT |
| Zoho People: leave, attendance, shifts, timesheet | LVE, ATT |
| Zoho People: performance, OKR, engagement, LMS, cases | PRF, ENG, LRN, HLP |
| Zoho People: onboarding, offboarding, files, compensation | ONB, OFF, CORE, CMP |
| Zoho People: automation, templates, permissions, approvals, custom forms, sandbox | CORE |
| Zoho People: My / Team / Organisation space | ESS |
| greytHR: pre-payroll, processing, post-payroll, statutory, Form 16, bank advice | PAY, TAX, STAT |
| Not in any reference | Position-led hiring from the org chart, grade policy matrix, rules studio with simulation, bill photo → data, adjustable incentive cycle |
