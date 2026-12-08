# Approval subject rule: handoff

Branch `claude/sleepy-hopper-bc2b0e`. The person a request is about can never approve it. The approval engine now enforces this itself, for every kind of approval.

## The rule (engine, `packages/core/src/approvals/`)

- **Who the subject is.** `facts.subjectId` (stored in `approval_requests.subject_id`) can be a person id or a user id. `subjectUserIds` (`subject.ts`) returns that id plus `people.user_id` of the person. It reads the link each time the check runs, so it is never stale.
- **Assignment.** `assignApprovers` drops subject users from every route: rule, fallback, administrators, escalation (`escalateStep`) and re-routing. `reassignApproval` refuses a subject as the target, and refuses a subject who tries to reassign. Error for all of these: `errors.approvals.subjectChecker` (AccessDenied).
- **Inbox.** `inboxCondition` (`queries.ts`) adds two checks: the viewer is not the subject, and the assignment's approver is not the subject. The second means a delegate never sees work held for the subject, including a stale assignment. `getRequestDetail.can.decide` follows the inbox.
- **Decision.** `decide` resolves the subject again at decision time. It refuses when the actor is the subject, including when acting through a delegation from an approver. It also refuses when the only assignment the actor could act on belongs to the subject. Both refusals use `subjectChecker`, whatever the actor's role, delegation or escalation position. The maker/submitter checks are unchanged and run first.
- **Declaration.** `defineApprovalEntity({ …, subject: 'person' | 'optional' | 'none' })` is a new optional field in `registry.ts`. For `person` entities, `submitForApproval` and `resubmitRequest` refuse a request without a subject (`errors.approvals.subjectRequired`).
- **Re-routing old assignments.** `rerouteSubjectAssignments` runs at the start of every SLA sweep (`escalation.ts`, every 5 minutes). It finds pending assignments held by the request's own subject, sets them to `reassigned`, and writes a system `reassign` trail entry with `{ reason: 'subjectExcluded', fromUserIds }`. If that leaves the active step with nobody, it assigns the step again by its rule. `SweepResult` gained `rerouted`, and the worker logs it.

## When nobody is left (exactly what happens)

1. **Others hold the step's role:** the subject is skipped. The route is unchanged and the trail gets no entry.
2. **Only the subject (after maker, submitter and earlier approvers are excluded) holds the step's role:** the step goes to the workflow's fallback role, still excluding the subject. Assignments get source `fallback` and the step is marked `used_fallback`. The trail gets a system entry: `reassign` with `{ reason: 'subjectExcluded', route: 'fallback', toUserIds }`.
3. **The fallback role is empty too, or is the same role, and the subject was a candidate:** the step goes to the organisation's `admin` role, still excluding the subject. The trail entry is the same with `route: 'admin'`.
4. **Even that is empty** (for example a one-admin organisation and the request is about that admin):
   - The step waits; it is never auto-approved. The trail records `step_unassigned` with `{ fallbackRoleKey, reason: 'noOtherApprover' }`.
   - The maker and submitter get `approvals.request.no_other_approver` (in-app mandatory, email by default).
   - `getRequestDetail` returns `noOtherApprover: true`. The inbox sheet then shows a warning banner: "No one else can approve this…".
   - Another holder of `approvals.request.manage` can still reassign the step; the subject cannot. The maker can take the request back.
5. **Escalation** works the same way, with the subject excluded. The `escalate` entry gets `reason`/`route` when the subject was dropped.
6. **Self-requests** (maker = subject) are unchanged. The maker exclusion already removes them, and the subject never widens the route. Only a subject who would otherwise have been eligible counts towards steps 2–4.
7. **An `all`-mode step** whose only pending assignment was a stale one held by the subject is assigned again by its rule. People who already approved stay excluded, so one more approval is needed; the step never completes by itself.

## Evidence: every approval entity on `main`

All subjects passed today are **person ids**; none is a user id. "Local check" means the module's own guard against deciding your own record. None of the 35 entities has one, and the existing nearby guards were left untouched:
- expenses: `canVerify` excludes the claimant from the verify action (`claims.ts:1120`). That is verification, not the approval.
- period-close: refuses signing off your own days (`errors.periodClose.ownDays`). That is a sign-off, not an approval.

| Entity type | Created in | Maker | Subject passed | Declared |
|---|---|---|---|---|
| leave.request | leave `requests.ts` | actor (self, or HR for someone) | person id | person |
| leave.cancellation | leave `requests.ts` | actor | person id | person |
| leave.adjustment | leave `ledger.ts` | HR actor | person id | person |
| leave.holiday_calendar | leave `holidays.ts` | HR actor | none (a calendar) | none |
| attendance.regularisation | attendance `regularisation.ts` | actor | person id | person |
| attendance.holiday_work | attendance `holiday-work.ts` | the person's own user (self) | person id | person |
| period_close.close / .reopen | period-close `close.ts` | actor | none (a period) | none |
| period_close.overtime | period-close `overtime.ts` | the person's user, else actor | person id | person |
| period_close.adjustment | period-close `adjustments.ts` | HR actor | person id | person |
| payroll.run_verification / .run_approval | payroll-run `stages.ts` | run preparer | none (whole run) | none |
| payroll.adjustment | payroll-run `adjustments.ts` | actor | person id | person |
| payroll.hold | payroll-run `holds.ts` | actor | person id | person |
| expenses.claim / .emergency_claim | expenses `claims.ts` | claimant user, else actor | person id | person |
| payroll.bank_file_release | payroll-outputs `bank.ts` | actor | none (a bank file) | none |
| statutory.challan | statutory `challans.ts` | actor | none (a challan) | none |
| recruitment.requisition | recruitment `requisitions/service.ts` | creator | none (a position) | none |
| recruitment.hiring_decision | recruitment `scorecards/decision.ts` | proposer | none: a candidate, no person record | none |
| offers.offer_version / .offer_withdrawal | offers `proposals.ts`, `approval.ts` | actor | none: a candidate | none |
| joining.conversion | joining `conversion.ts` | HR actor | person id | person |
| joining.probation_decision | joining `probation.ts` | actor | person id | person |
| people.identifier_change / .bank_change | people `sealed.ts` | actor (self or HR) | person id | person |
| org.position_change | org `changes.ts` | actor | **added:** holder's person id when the seat is filled | optional |
| org.import_batch | org `import/service.ts` | batch creator | none | none |
| compensation.structure_version / .grade_structure | compensation | actor | none | none |
| compensation.pay_assignment / .contribution_setting / .allowance_exception | compensation `common.ts` | actor | person id | person |
| rules.version | rules-admin `drafts.ts` | draft creator | none | none |
| templates.template_version | core `templates/service.ts` | version creator | none | none |

## Additive changes per module

- Every `defineApprovalEntity` call got one `subject:` line (24 files).
- `org/changes.ts` passes `subjectId` = the holder of a filled seat. The holder is taken as of max(effective date, today).
- No other module needed a subject added.
- New refusal messages:
  - `approvals.subjectChecker` in the approvals error blocks of hiring, org, people, onboarding and rules.
  - `approvals_subjectChecker` in home, attendance and leave.
  - `subjectChecker` in expenses.
  - One mapping line each in the attendance, leave, period-close and expenses error hooks.
- Also added: the banner text in `home.inbox.detail`, `noOtherApprover` in the home detail view, and the banner in `request-detail.tsx`.

## Requests assigned to their subject before this change

- **Decision:** refused at once with `subjectChecker`. The check reads the subject at decision time, not the assignment. A delegate acting for the subject is refused the same way.
- **Inbox:** the request disappears from the subject's inbox (and their delegates') as soon as this is deployed.
- **Re-route:** the next SLA sweep (within 5 minutes) does it. It sets the subject's pending assignment to `reassigned` and writes a system `reassign` trail entry with `{ reason: 'subjectExcluded', fromUserIds }`. Then:
  - If someone else is still assigned on the step, nothing more happens.
  - If not, the step is assigned again by its rule, with the same fallback → administrators → "no one else" path as a new request (and its trail entries). Tested in `subject.int.test.ts`.
- **Why not at the refused decision:** a refused decision rolls its own transaction back, so the re-route cannot happen there.

## Branches not merged yet (read at `origin` heads 2b72e4f and e0fe06b)

**Which form of subject id to pass.** The engine accepts a person id or a user id, but pass the **person id**. The engine looks up the person's login at every check, so the rule still holds when the person gets a login later, or a different one. Every module on `main`, and every WP-55 entity, already passes the person id.

- **WP-37** (`claude/wp-37-settlement-d1bddb`):
  - `settlements.settlement_verification` and `settlements.settlement_approval` (`submitStage` in `settlements.ts`) pass only `legalEntityId` today. Both must:
    - add `subjectId: input.row.personId` to the facts;
    - declare `subject: 'person'` in `approvals.ts`;
    - pass the same facts on the `resubmitRequest` path too. A sent-back request created before the fix has no subject, so a `person` entity refuses to resubmit it without facts.
  - Keep the local `refuse()` (leaver, preparer, verifier). With the engine rule, the leaver is never assigned in the first place.
  - `settlements.bonus_run_approval` covers a whole run, so it declares `subject: 'none'`. Keep `ownBonusRun`; it is the preparer, and the maker rule covers it too.
- **WP-55** (`claude/wp-55-assets-moves-6c00d3`) already passes person ids, also on its resubmit paths. It only needs the declarations:
  - `movements.move` (`subjectId: input.personId` / `row.personId`) → `subject: 'person'`
  - `people.profile_change` (`subjectId: person.id`) → `subject: 'person'`
  - `assets.recovery` (`subjectId: row.personId`) → `subject: 'person'`
  - `assets.write_off` (`subjectId: held.personId`, only when the asset is held) → `subject: 'optional'`
  - What happens to WP-55's local checks:
    - `keepSubjectFromDeciding` (`people/src/own-decision.ts`) becomes a no-op: the engine never assigns the subject, so there is nothing for it to supersede. Before this change it could supersede the only assignee and leave the step with nobody and no trail entry; the engine now routes such a step to the fallback role or administrators instead.
    - `refuseOwnDecision` now repeats what the engine enforces. Its "approved at an earlier step" case can only arise from an approval made before this change. Keep both helpers: the brief says local checks stay.
- Until both branches declare their subjects, `apps/web/src/components/approvals/subjects.test.ts` fails on them. That failure is intended.

## Tests

- `packages/core/src/approvals/subject.int.test.ts` (database):
  - For each of the 19 entity types above that has a subject: the subject holding `hr_admin` is not assigned, has nothing in the inbox or counts, cannot decide, and is refused on approve, reject and send back; another holder approves.
  - The subject given as a user id.
  - A `person` entity without a subject is refused.
  - Delegation in both directions.
  - Nobody left: fallback, administrators, and the one-admin case with its notice and banner state.
  - Self-requests unchanged.
  - A request assigned to its subject before the change: refused, then re-routed by the sweep.
  - A stale assignment next to a valid one.
  - Escalation that excludes the subject.
- `packages/core/src/approvals/subject.test.ts` (pure): the `person` declaration refuses a request without a subject before touching the database.
- Guard, `apps/web/src/components/approvals/subjects.test.ts`: every product `defineApprovalEntity` declares `subject`, and the 16 entity constants about a person stay `person`. A static check that each call site passes `subjectId` is not reliable, because facts are built in helpers (`submitChange`, `personFacts`). The runtime refusal makes a forgetful module fail its own tests the first time it submits.

## Runs on this head

- Approval database tests (`packages/core/src/approvals/`, 3 workers): 5 files, 65 tests passed.
- `VITEST_MAX_WORKERS=3 TEST_REQUIRE_DB=true TEST_REQUIRE_STORAGE=true pnpm check` on a freshly migrated `solarhr_approvals`: typecheck and lint clean; 216 files, 2,460 tests passed (including `apps/worker/src/quiet.int.test.ts`). No existing test was changed.
- Playwright: not run (not allowed in this slot).

## Open items

- Internal-move applications are not linked to the applicant's person record. Hiring decisions and offers therefore cannot name their subject: an employee who applies internally and holds an approving role is not barred by the engine. Recruitment needs an application → person link; then pass it and declare `optional`.
- Re-routing a stale assignment happens in the next sweep (≤ 5 minutes), not inside the refused decision, because a refused decision rolls its transaction back.
- The trail shows a route change with the existing words ("The system handed over"). No dedicated text was added: the brief limited screen changes.
- Not run: Playwright, and a visual check of the new banner in light and dark.
- If someone puts a `reporting_manager` step on `org.position_change`, it now resolves the holder's manager, because the resolver prefers `facts.subjectId`. The seeded workflow uses `hr_admin`.
- `docs/CONVENTIONS.md` is not in this worktree (it is uncommitted in the main checkout), so I could not read it.
