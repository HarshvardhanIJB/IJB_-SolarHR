# Reference data on a real site

**What exists.** `@solarhr/core/reference`: `defineReferenceData`, `ReferenceContext {db, orgId, demo?, id, once}`, `grantOnce`, `workflowOnce`, `applyReferenceData`, `applyReferenceForRealSite` (one audit entry naming the added keys), `defineTemplateKey`/`listTemplateKeys`, `listApprovalEntities`. Ledger `reference_ledger` (migration 0040, with `orgs.require_verified_rules`): one key per item, insert-only; a key it has is never applied again. Every module seed is split: `src/reference.ts` (`reference`, package export `./reference`) and the demo part; the ordered list is `packages/modules/demo/src/reference-modules.ts` (= `db:seed` order, tested). Packs: `packsReference` (module-rules). Demo ids and values unchanged (`mode: 'demo'`).
**Release (demo off).** Before setup: says so and succeeds. After: applies all reference data in one transaction, one line of counts (`src/real-site.ts`, `reference-run.ts`). Lists missing message channels by name.
**Setup.** `/setup` + `POST /api/setup` (`apps/web/src/lib/setup.ts`, `core/src/setup`): needs `SETUP_CODE` (new variable), constant-time compare, 10 wrong codes per 15 min; one transaction under an advisory lock: org (staff 2FA on, verified rules required), first entity (PAN sealed), reference data, first admin (password hash only). Refuses demo mode, a demo-marked database, and any database with an org, person or login; then 404.
**Also.** No SMS provider: sign-in works, phone codes refused (`errors.auth.smsNotSetUp`), candidate messages refused (`channelNotSetUp`). Unverified rules block a run leaving draft where `require_verified_rules` is on.
**Tests.** `demo/src/real-site.int.test.ts`, `reference-modules.test.ts`, payroll-run guard both ways; browser group `real` (`apps/web/e2e/real-site/`).

| A real site starts without | Screen | Import |
| --- | --- | --- |
| Second legal entity, locations | **none** | none |
| Departments | Organisation › Departments | core.departments |
| Grades, designations, cost centres | Settings | none |
| Leave types; holiday calendars | Leave › Types; Leave › Holidays | —; leave.holidays |
| Shifts; pay groups | Attendance › Shifts; Payroll › Groups | none |
| Pay components and structures | Compensation | none |
| Expense categories; asset types | Expenses › Settings; Assets › Kits | none |
| Document types | **none** (router `documents.types.upsert` has no screen) | none |
| First policy version of each pack | Settings › Rules › pack › new draft | none |

**Open questions for the owner.** (1) Who appoints the next administrator (nothing does today). (2) SMS and e-mail provider. (3) Starting values a real site receives as-is: joining and onboarding settings rows and checklists, consent wordings, published starting letter templates (movements, offboarding, joining undertakings, pay revision): keep, or ship as drafts? (4) Owner task, thresholds: on a real site a step whose demo condition was a number or amount stays and applies to EVERY request (stricter; `withoutDemoValues`, tested in `core/src/reference/items.test.ts`): `leave.request` HR approval (demo: more than 5 days), `recruitment.requisition` Director approval (core: demo ₹12 lakh or more; recruitment's own version: grade rank), `offers.offer_version` director steps (grade rank). No screen edits workflows today (the approvals router has none): a threshold needs a numbered reference change (`<module>:change:0001-…`, a new workflow version) until one exists.
**Defects found, not fixed.** Pre-existing workspace cycle compensation ↔ joining ↔ offers. `recruitment/src/pipeline/register.ts:12` registers hooks again on each call. `offers/src/send.ts:155` may use the e-mail template on SMS. No screen for a second legal entity, locations, document types or approval workflows. `.env.example` should name `SETUP_CODE` (not touched).
