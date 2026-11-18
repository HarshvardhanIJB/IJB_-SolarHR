# SolarHR — Master Plan

Version 0.2 · 2026-11-18 · Owner: orchestration chat
Companion docs: [FEATURES.md](FEATURES.md) · [DESIGN.md](DESIGN.md) · [COMPLIANCE.md](COMPLIANCE.md) · [WORK_PACKAGES.md](WORK_PACKAGES.md)

**Changed in 0.2:** scope narrowed to salaried staff. Site labour, crews, contractor workers, labour advances and execution tracking are out. Hiring into the organisational hierarchy is now the centre of the product. A design language is added. Performance, engagement, learning and helpdesk moved into scope to match the reference products.

## 1. What we are building

The HR platform your HR department uses to hire, onboard, pay and grow the staff of a solar EPC company — the roles in the organisational hierarchy, from C-suite to L9 — with feature parity against BambooHR, Zoho People and greytHR, India-ready payroll, and an interface that feels premium and fast.

**Three things that define it**

1. **Hiring starts from the org chart.** Every seat in the hierarchy is a position. A vacant seat is one click from a requisition, an opening, a pipeline and an offer.
2. **One record from candidate to alumni.** What a candidate types in the portal becomes the employee record, the payroll profile and the tax profile — entered once, cross-verified by HR.
3. **Rules are data, not code.** PF, ESI, professional tax, tax slabs, leave and allowance policies are effective-dated tables HR can edit or upload from Excel when Indian rules change.

**Out of scope:** daily-wage and contractor labour, crew attendance, labour advances and retention money, contractor bills, project execution and site productivity tracking.

## 2. What the hierarchy file tells us

Source: `data/private/Organizational Hierarchy.xlsx` (kept out of git; it holds names and contact details).

| Fact | Value | Design consequence |
|---|---|---|
| Positions | 51 | Position is a first-class record, separate from the person |
| Filled / vacant | 37 / 14 | The 14 vacant seats are the opening hiring backlog |
| Grades | C-Suite, L1–L9 | Grade drives salary band, allowances, approval limits, travel class, notice period |
| Departments | 14: Board, PMO, Store & Logistics, Quality, Coordination, Procurement, Project O&M, Finance, HR, Legal, C&I/BESS/Hybrid, Liaisoning, Design, Sales | Department heads are hiring managers and approvers |
| Legal entities | Two appear in remarks (PGE and Renewable) | Entity per employee for PF/ESI registration, payslip and letterhead |
| Project tag | One named project site | Location is a field on the position, not a module |

**Vacant seats to hire (by grade):** L1 — COO, CFO, CTO · L3 — Chief O&M Officer, AVP C&I/BESS/Hybrid, SVP Design · L4 — Store & Yard Logistics Manager, Site In-charge/Senior Project Manager · L5 — HSE & ESG Officer, Chief Quality, Manager Electrical & Grid, Manager Civil Works, Manager Mechanical Works, Project Coordinator.

**Gaps in the file the import must handle**

- No "reports to" column. Reporting lines are inferred from department and grade, then confirmed by HR in the org chart editor.
- Several people share one mailbox, so email cannot be the login identity. Login is by personal phone or a unique email.
- A few rows lack entity, one phone number has an extra digit, and one accounts role is listed under Design. The import shows these as review items rather than guessing.

## 3. Who uses it

| Role | Main jobs |
|---|---|
| HR team | Positions, requisitions, pipeline, offers, joining, records, letters, policies |
| Hiring manager (department head) | Raise requisition, shortlist, interview feedback, approve offer |
| Interviewer | Scorecards |
| Candidate | Portal: apply, accept offer, fill details, upload documents |
| Employee | Punch, leave, payslip, tax, claims, goals, documents |
| Manager | Team attendance and leave, approvals, reviews |
| Payroll / finance | Payroll runs, statutory files, reimbursements |
| Directors / CXO | Dashboards, final approvals |
| Admin | Roles, rules, workflows, templates |

## 4. Assumptions (change any of them)

| # | Decision | Default taken |
|---|---|---|
| A1 | Who it is for | Your company, both legal entities; `org_id` on every table so it can be offered to others later |
| A2 | Scale | About 50 staff today; designed and tested for 1,000 |
| A3 | Devices | Desktop-first for HR; fully responsive, installable on phones for employees and candidates |
| A4 | Language | English at launch; all text in translation files so Hindi/Gujarati can be added |
| A5 | Hosting | Single India-region cloud deployment, managed Postgres |
| A6 | Accounting | Export to Tally; no live sync at first |
| A7 | Stack | TypeScript end to end (section 7) |

**How your original notes map to the staff-only scope**

| Your phrase | Now means |
|---|---|
| Request for labour | Hiring requisition raised against a vacant or new position |
| Database mirroring | Nightly replica and backup, plus one-time import of your existing data |
| Pyramid attendance | Attendance and regularisation verified up the reporting line, level by level, before payroll |
| Labour retention | Staff retention: attrition analytics, retention bonus schemes, probation and confirmation tracking |
| Accidental expenses | An expense category with fast-track approval; insurance claim log |
| Cash voucher | Office petty cash with numbered vouchers and a daily cash book |
| Billing, from photo to data | Bill photo → extracted fields → expense claim |
| Bi-weekly incentive | Incentive schemes with an adjustable processing cycle, default bi-weekly |
| Cross verification | Maker-checker everywhere: the person who creates a record never approves it; HR verifies candidate data against documents |

## 5. Module map

| ID | Module | Covers | Phase |
|---|---|---|---|
| CORE | Platform core | Entities, roles, audit, approvals, notifications, documents, templates, automation | 0 |
| UI | Design system | Tokens, motion, components, app shell, command palette | 0 |
| RULE | Rules studio | Effective-dated rule packs, formulas, Excel upload, simulation | 0 |
| ORG | Organisation and positions | Departments, grades, positions, org chart, vacancies, headcount plan | 1 |
| REC | Recruitment | Requisitions, openings, career page, pipeline, interviews, talent pool | 1 |
| OFR | Offers | Salary proposal, approval, letter, e-acceptance | 1 |
| ONB | Candidate portal and joining | Candidate login, document checklist, declarations, HR verification, joining tasks | 1 |
| PPL | Employee records | Profile, IDs, documents, history, directory | 1 |
| ATT | Attendance and time | Punch, shifts, regularisation, hierarchy verification, timesheets | 2 |
| LVE | Leave and holidays | Calendars, leave types, accrual, comp-off for holiday work | 2 |
| ESS | Home and self-service | My space, team space, organisation space, approvals inbox | 2 |
| CMP | Compensation | Structures, allowances per level, contribution settings, revisions, planning | 3 |
| PAY | Payroll | Runs, payslips, salary register, bank payout, F&F, bonus | 3 |
| TAX | Income tax | Regime, declarations, proofs, TDS, annual certificate | 3 |
| STAT | Statutory compliance | PF, ESI, PT, LWF, bonus, gratuity, registers, calendar | 3 |
| EXP | Expenses, travel, cash | Claims, bill photo → data, travel, petty cash vouchers | 4 |
| INC | Incentives | Schemes, adjustable cycle, approval, payout | 4 |
| BEN | Benefits and insurance | Health and accident insurance, enrolment, claims log | 4 |
| PRF | Performance | Goals/OKR, reviews, 1:1s, feedback, recognition | 5 |
| ENG | Engagement | Surveys, eNPS, announcements, policy acknowledgement | 5 |
| LRN | Learning | Courses, assessments, certificates, skill matrix | 5 |
| HLP | Helpdesk | HR cases, grievance, POSH complaints | 5 |
| OFF | Offboarding | Exit, clearance, settlement, letters | 5 |
| AST | Assets | Laptop, SIM, vehicle, access issue and return | 5 |
| RPT | Reports and dashboards | Standard reports, custom dashboards, builder | 6 |
| AI | Assistant | HR questions, drafting, summaries, anomaly flags | 6 |
| INT | Integrations and migration | Messaging, calendar, Tally, bank, biometric, e-sign, job boards, import | 6 |

## 6. The cycles the platform runs end to end

**Hire to join**
```
Vacant seat on org chart → requisition (grade, budget, reason) → approval
→ opening + job description → career page / referrals / agencies
→ pipeline: screen → interviews + scorecards → select
→ salary proposal by grade → offer approval → offer letter sent
→ candidate portal: accept, details, documents, PF and tax declarations, insurance
→ HR cross-verifies each item → joining checklist → employee code → seat filled
```

**Attend to pay**
```
Punch in/out + leave + holiday work → verified up the reporting line → period closed
→ payroll draft (earnings, incentives, reimbursements, deductions, PF, ESI, PT, TDS)
→ cross-verify → approve → lock → bank payout → payslips + salary register
→ statutory files and returns
```

**Request to reimburse**
```
Photo of bill → fields extracted → employee confirms → policy check by grade
→ verifier → approver(s) → paid with salary or separately → accounting export + paper log
```

**Perform to grow**
```
Goals set → check-ins and feedback → review cycle → rating calibration
→ increment and promotion proposals within budget → revision letter → payroll
```

## 7. Architecture

One modular application. Modules share a database, own their tables and expose typed functions, so each sub-chat works inside one folder.

| Layer | Choice |
|---|---|
| Language | TypeScript everywhere |
| Web + API | Next.js (App Router) + tRPC + zod |
| UI | Tailwind CSS, Radix primitives, Motion for animation, View Transitions API, cmdk, TanStack Table, dnd-kit — wrapped in `packages/ui` (see [DESIGN.md](DESIGN.md)) |
| Database | PostgreSQL 16+, Drizzle ORM, SQL migrations |
| Background jobs | pg-boss (on Postgres): payroll, PDFs, extraction, imports, reminders |
| Files | S3-compatible storage (MinIO in dev) |
| Auth | Better Auth: phone OTP for candidates, email/phone + password or SSO + 2FA for staff |
| PDF | HTML → PDF with headless Chromium |
| Excel | ExcelJS |
| Bill and resume extraction, assistant | Claude API with structured output and a human confirm step (sub-chat loads the `claude-api` skill first) |
| Tests | Vitest (unit, golden payroll cases), Playwright (key flows, visual checks) |

```
apps/web            UI + API (areas: hr, me, candidate, careers)
apps/worker         background jobs
packages/db         schema, migrations, seed
packages/core       auth, roles, scope, audit, approvals, notifications, files, templates
packages/ui         design tokens, motion presets, components, app shell
packages/rules      rule packs, effective dating, formula evaluator
packages/payroll    pure calculation engine (no DB, no I/O)
packages/modules/*  one folder per module: services + routers + tests
data/private/       real company files, git-ignored
docs/               plans, briefs, handoff notes
```

**Rules that hold everywhere**

- **Position vs person vs employment.** A position is a seat (department, grade, reports-to, entity, location). A person exists once. An employment links a person to a position for a period. Vacancy, transfer, promotion and rehire fall out of this without duplicates.
- **Effective dating.** Grade, salary, reporting line, contribution settings and every rule are dated rows. Nothing is overwritten.
- **Money is integer paise.** No floats; rounding is a rule.
- **One approval engine** for requisitions, offers, leave, allowances, claims, incentives, revisions and payroll runs, with maker-checker enforced centrally.
- **Audit everything**: who, what, before/after, when.
- **Sensitive data** (Aadhaar, PAN, bank, salary): field-level encryption, masked display, logged reveals, recorded consent.
- **Grade-driven policy.** Entitlements and approval limits are looked up by grade from the rules studio, never coded per role.

## 8. How the platform absorbs rule changes

The four Labour Codes took effect 21 Nov 2025 with state rules still arriving, and the Income-tax Act 2025 replaced the 1961 Act from 1 Apr 2026 (see [COMPLIANCE.md](COMPLIANCE.md)).

| Mechanism | What it does |
|---|---|
| Rule packs | Each statutory or policy value is a versioned row: rate, ceiling, slab, due date, formula; scoped country → state → entity → grade |
| Effective dates | New version starts on a date; past periods keep old rules; arrears across a change computed automatically |
| Three ways to update | Edit in Payroll Settings; upload an Excel template; import a rule-pack file |
| Old Act / new Code switch | Per rule, per state |
| Simulation | Run the last closed payroll against a draft rule and see the difference per employee |
| Maker-checker and log | Every change needs a second approver and is recorded |
| Pinned runs | Each payroll stores the rule versions used, so any payslip can be reproduced |
| Formula components | New allowances are formulas, not code |

## 9. Quality targets

- Every interaction responds within 100 ms; pages reach usable state within 1.5 s on office broadband; animations hold 60 fps.
- Payroll for 1,000 staff computes in under 30 seconds.
- Accessibility level AA; full keyboard operation; light and dark themes at equal quality.
- Daily backups with point-in-time recovery; restore tested each phase.
- Role and scope enforced on the server for every query, with automated tests.

## 10. Phases

| Phase | Outcome HR can use | Modules |
|---|---|---|
| 0 Foundation | Login, roles, approval engine, rules studio, the design system and app shell | CORE, UI, RULE |
| 1 Hire to join | Org chart with the 51 positions loaded, requisitions, pipeline, offers, candidate portal, verified employee records | ORG, REC, OFR, ONB, PPL |
| 2 Time | Punch, leave, holidays, timesheets, home and approvals inbox | ATT, LVE, ESS |
| 3 Pay and comply | Salary structures, payroll, payslips, salary register, TDS, PF/ESI/PT | CMP, PAY, TAX, STAT |
| 4 Requests and rewards | Expenses, travel, vouchers, bill photos, incentives, insurance | EXP, INC, BEN |
| 5 Grow and care | Performance, engagement, learning, helpdesk, offboarding, assets | PRF, ENG, LRN, HLP, OFF, AST |
| 6 Insight and extend | Dashboards, report builder, assistant, integrations, migration, hardening | RPT, AI, INT |

Each phase ends with a demo on real hierarchy data, a design review, a security pass and a restore test. Payroll calculation (rule packs and engine) starts during Phase 1 because it needs no screens.

## 11. How this chat orchestrates the build

- **This chat (orchestrator):** owns the plan, the shared contracts and the design language; writes each brief; starts sub-chats; checks results; updates the status board. Writes no feature code.
- **Sub-chats:** one work package each, fresh context, own branch; read `CLAUDE.md`, their brief and only the files the brief lists.

| Model | Used for |
|---|---|
| Sonnet 5.5, high effort (default) | Well-specified modules and screens built on the existing design system and engines |
| Opus 5.5 | Design system and motion foundation, core schema and security, approval engine, rules engine, payroll and tax calculation, statutory data, final hardening |
| Sonnet → Opus | Same failure twice, or the task needs a contract change |
| Opus review | Money and compliance packages built by Sonnet; a design review at the end of each phase |

**Token-efficiency rules**

1. Briefs are short and self-contained: scope, files to read, files to own, contracts, done-criteria.
2. Contracts and design tokens are fixed in Phase 0; a sub-chat that needs a change asks the orchestrator.
3. Each package ends with a handoff note of at most 20 lines; later packages read the note, not the source.
4. Rules and payroll are pure packages, built and tested with small context.
5. Golden tests are the spec for payroll and tax.
6. Screens are assembled from `packages/ui` patterns (list, detail, wizard, board, inspector) — sub-chats do not invent layouts or animations.
7. Two or three packages in parallel at most, never touching the same files.

**Definition of done:** typecheck, lint and tests pass · server-side permissions tested · built from design-system components with motion presets · keyboard and screen-reader usable · light and dark checked · audit and approval wired where status or money changes · handoff note written.

## 12. Main risks

| Risk | Mitigation |
|---|---|
| Statutory values wrong or outdated | Nothing hardcoded; each seeded value needs sign-off by your CA / consultant; two months of parallel payroll |
| "Premium" look drifting as many sub-chats add screens | One design package owns tokens, motion and patterns; phase-end design review; visual regression screenshots |
| Animation hurting speed | Motion budget in DESIGN.md; transform/opacity only; reduced-motion support; performance checks in CI |
| Feature breadth (three products' worth) | Phases ship usable outcomes; Phase 1 alone is a complete hiring tool |
| Sensitive data exposure | Encryption, masking, reveal logs, scoped roles, hardening package |
| Hierarchy file incomplete | Import produces a review list; HR confirms reporting lines in the org chart editor |

## 13. Sources

- Product benchmarks: [BambooHR](https://www.bamboohr.com), [Zoho People 5.0 guide](https://help.zoho.com/portal/en/kb/people/administrator-guide/introduction/articles/what-is-zoho-people), [greytHR payroll guide](https://www.greythr.com/guides/complete-guide-payroll/)
- Labour Codes: [WTW summary](https://www.wtwco.com/en-in/insights/2025/12/india-long-awaited-labor-codes-in-effect), [iPleaders tracker](https://blog.ipleaders.in/labour-codes-2026-implementation/), [King Stubb & Kasiva on the 50% wage rule](https://ksandk.com/labour-employment/50-wage-rule-labour-codes-salary-pf-gratuity/)
- Income tax: [Zoho Payroll guide to the Income-tax Act 2025](https://www.zoho.com/in/payroll/academy/taxes-and-compliance/new-income-tax-act-2025.html), [Mynd on employer impact](https://www.myndsolution.com/income-tax-act-2025-payroll-employers/)

Secondary sources only. Official gazette text and your consultant's sign-off are required before any value goes live.
