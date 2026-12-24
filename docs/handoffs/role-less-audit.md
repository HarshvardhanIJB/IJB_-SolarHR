# What a signed-in staff login with no role can reach

Branch `claude/lucid-cray-0370b2`, on `main` at `be8d4050` (batch A: access administration and helpdesk). All five steps of the brief are done here: the list, the classification, the test, the fixes and the rule.

## 1. Status

- **The list.** 1,025 procedures in 45 router files, after the merges of company set-up and batch B (971 in 41 at the audit). 547 ask for a permission before they read their input. 444 ask for none and are open to any signed-in staff login; each is classed below. 28 are for candidates only and 6 need no sign-in. Company set-up added 16 (14 with a permission, 2 open) and turned one open document procedure into a guarded one; batch B (go-live, backup, incentives) added 38, every one with a permission.
- **The classes, after the fixes and the merge:** 373 (a), 70 (b), 1 (d), **0 (c)**. (371 and 71 at the audit. `approvals.delegations.create` moved from (b) to (a) when the colleague rule of section 14 was built; company set-up added two (a) and removed one.)
- **What was (c):** seven. Two returned names and were fixed on batch A (`home.organisation`, `home.delegations.candidates`). Five returned a yes or no about another person's record and are fixed here (`people.job.update`, `people.job.issueCode`, `offboarding.decide`, `offboarding.withdraw`, `offboarding.mine.withdraw`). Section 4 says what each returned.
- **The test** (`apps/web/src/server/routers/role-less.int.test.ts`, second block) calls every procedure as a login with no role and as an external committee member, with an identifier nobody has and with identifiers of real records, and fails on anything of anyone else's in an answer. Section 10.
- **The rule.** A procedure records the permissions it asks for (`ProcedureMeta` in `apps/web/src/server/trpc.ts`). One that asks for none must have a line in `apps/web/src/server/routers/open-procedures.ts` saying what guards it, or the same test fails. Section 10.
- **Two decisions**, put as recommendations with their cost (section 11). Decided since: who may be handed approvals is **built** (colleagues only, section 14); the "existence by answer" procedures (43 at the audit; one closed here and one added by company set-up, so 43 now) are **not started**, and stay written up as a package of their own for the owner.
- **Nothing was run on the laptop** but Prettier and ESLint on the changed files. Everything else is GitHub's "Check" on this branch.

The two logins:

- **Login A:** `userType: 'staff'`, active, no role (`actor.grants` is empty), no person record.
- **Login B:** the same, holding the `external_member` role: one permission, `confidential.case.read`. A grant covers a permission only when it is `*`, a `prefix.*` pattern, or the exact key (`packages/core/src/access/permissions.ts:36-39`). Outside the helpdesk router no code asks for a `confidential.*` key, so Login B gets what Login A gets everywhere else.

The classes:

- **(a)** the code reaches a permission or scope check (or the "is a colleague" check of batch A) before it reads or writes anything about another person, on every branch.
- **(b)** no permission check, but it can only return or change the caller's own records: a filter on the caller's user id, on the person linked to the caller, or on a relationship (the caller is the named approver, signer, interviewer, task owner or maker of that record).
- **(c)** it returns or changes something about another person to any signed-in staff login, or a branch skips the check. A yes or no about a person, or about the state of a person's record, counts.
- **(d)** no check and not own-only, but what comes back names no person. This class is mine, not the brief's: one procedure fits neither (a), (b) nor (c).

## 2. How this was done

**The list.** A script read every router file and took every key inside a `router({ ... })` whose value is a procedure chain, with the kind of procedure it is built on. (The script missed four procedures whose wrapper is called in place, `anyOf('a', 'b').input(...)`; all four are guarded. The rule of section 10 found the two whose wrapper recorded no permission on its first run, and the script and the counts here are corrected.) `authedProcedure` (`apps/web/src/server/trpc.ts`) proves only "signed in, active, two-step verification enrolled where required"; the local `staffProcedure` wrappers add only `userType === 'staff'`. Neither is a permission check.

**What counts as a check.** `ScopedSession` (`packages/core/src/access/scope.ts`): `s.list`, `s.get`, `s.create`, `s.update`, `s.remove` and `s.where` all go through `requireGrants` (`scope.ts:120-124`), which throws when the actor holds no grant for the permission, also for resources read organisation-wide (`scope.ts:135`). `s.allows` returns false without a grant (`scope.ts:171`). `s.tx` is the raw transaction: row-level security confines it to the organisation only, so a raw read with no check before it and no filter on the caller is a leak. `hasPermission` / `grantsFor` are checks when a miss leads to a refusal or an empty answer. `requireStaff` and `requireUser` in the modules prove only that a staff user id exists and are not checks.

**The reading.** Eleven read-only passes, one per group of routers, each opened the router body and the service behind every procedure and returned one line per procedure: class, service function, the line of the deciding check, and that line's text copied out. I did period-close, payroll-run, demo, me, access, helpdesk and the plain routes myself. Then:

1. A script confirmed that the copied text really is at the cited file and line: all 442 lines cited for an (a) or (b), re-checked after the merge of `main` and after my own edits.
2. A second script listed every service function that awaits a read or write before its first check, so I could look at what is read early.
3. I read myself every place a pass reported as (c), as doubtful, or as a read before the check, and every shared gate many procedures rest on.

I changed 9 classes from what the passes returned: seven assets procedures from (c) to (a) (they reveal only that a record id exists, section 5.1) and two offboarding withdraw procedures from (a) to (c) (yes/no only, since fixed).

**The proof.** The reading is now checked by the test of section 10 on every push: it calls all 1,019 procedures that need a sign-in as both logins. For most (a) and (b) rows the note in section 8 is still the reading pass's words; what the test adds is that, whatever the note says, nothing of anyone else's came back.

## 3. Counts by router

| Router (tRPC root) | File | Unguarded procedures | (a) | (b) | (c) | (d) | Existence by answer |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `access` | `access.ts` | 5 | 1 | 4 | 0 | 0 | 2 |
| `approvals` | `approvals.ts` | 14 | 3 | 11 | 0 | 0 | 0 |
| `assets` | `assets.ts` | 45 | 40 | 5 | 0 | 0 | 7 |
| `company` | `company.ts` | 2 | 2 | 0 | 0 | 0 | 1 |
| `compensation` | `compensation.ts` | 3 | 0 | 3 | 0 | 0 | 0 |
| `demo` | `demo.ts` | 1 | 0 | 1 | 0 | 0 | 0 |
| `documents` | `documents.ts` | 12 | 11 | 1 | 0 | 0 | 0 |
| `hiring` | `hiring.ts` | 41 | 41 | 0 | 0 | 0 | 2 |
| `home` | `home.ts` | 10 | 3 | 7 | 0 | 0 | 0 |
| `imports` | `imports.ts` | 5 | 4 | 0 | 0 | 1 | 0 |
| `interviews` | `interviews.ts` | 47 | 45 | 2 | 0 | 0 | 8 |
| `joining` | `joining.ts` | 46 | 35 | 11 | 0 | 0 | 1 |
| `me` | `me.ts` | 1 | 0 | 1 | 0 | 0 | 0 |
| `movements` | `movements.ts` | 12 | 7 | 5 | 0 | 0 | 0 |
| `notifications` | `notifications.ts` | 6 | 0 | 6 | 0 | 0 | 0 |
| `offboarding` | `offboarding.ts` | 36 | 34 | 2 | 0 | 0 | 12 |
| `offers` | `offers.ts` | 22 | 22 | 0 | 0 | 0 | 0 |
| `onboarding` | `onboarding.ts` | 29 | 29 | 0 | 0 | 0 | 0 |
| `payrollRun` | `payroll-run.ts` | 1 | 1 | 0 | 0 | 0 | 0 |
| `people` | `people.ts` | 29 | 28 | 1 | 0 | 0 | 0 |
| `periodClose` | `period-close.ts` | 5 | 5 | 0 | 0 | 0 | 0 |
| `pipeline` | `pipeline.ts` | 43 | 43 | 0 | 0 | 0 | 10 |
| `records` | `records.ts` | 12 | 6 | 6 | 0 | 0 | 0 |
| `signing` | `signing.ts` | 8 | 5 | 3 | 0 | 0 | 0 |
| `templates` | `templates.ts` | 9 | 8 | 1 | 0 | 0 | 0 |
| **Total** | | **444** | **373** | **70** | **0** | **1** | **43** |

## 4. Every (c) that was found: what it returned, and its fix

### 4.1 Returned names (fixed on batch A)

**`home.organisation`** (query). `loadOrganisation` (`packages/modules/home/src/organisation.ts`) called `listNewJoiners`, whose only test was "staff and active". To Login A and Login B it returned `joiners`: **full name, job title, department and joining date** of every active person whose joining took effect between the 1st of the month and today.
Fix (batch A): joiners are answered only to a colleague, someone with a current employment or holding `people.celebrations.read` (`isColleague`, `packages/modules/people/src/joiners.ts:35-50`). Still returned to a login with no role: up to 8 published vacancies (slug, title, department, location), the same openings the public careers page lists.

**`home.delegations.candidates`** (query). `delegateCandidates` (`packages/modules/home/src/inbox.ts`) ran a raw query on `users` with no check and returned the **user id and name** of up to 20 active staff logins whose name contained any typed text of 2 or more letters; repeating it listed every staff login.
Fix (batch A): nobody is returned unless the caller is a colleague (`inbox.ts:230`).

### 4.2 Returned a yes or no (fixed here)

No name, pay, document or count came back from these, and each needed the caller to already know a person id or an exit case id. Each answered differently, before any check, depending on a fact about another person's record.

| Procedure | What a login with no grants learned | The fix |
| --- | --- | --- |
| `people.job.update` (mutation) | Whether a person id had an employment record: with none it answered `{ ok: true }` as if the edit was saved, with one it answered not-found. | The right over the person (`people.employment.manage` in scope) is decided before the employment is looked up: `manageableEmploymentId`, `packages/modules/people/src/employment.ts:62-70`, used by the router (`apps/web/src/server/routers/people.ts:136`, `148`). Both cases now answer not-found. `latestEmploymentId` itself is unchanged: imports and offboarding use it after their own checks. |
| `people.job.issueCode` (mutation) | The same fact: `errors.people.noEmployment` against not-found. | Same function. |
| `offboarding.decide` (mutation) | Whether an exit case id existed and was awaiting approval: `errors.offboarding.notPending`, `errors.offboarding.notApprover` (with a last day) or not-found. | `decideExit` asks first whether the caller has anything to do with the case (`tiedTo`, `packages/modules/offboarding/src/cases.ts:576-593`): its raiser, its person, a holder of `offboarding.case.raise`, `.approve` or `.read`, or someone its approval request is shown to. Anyone else is told not-found before the stage is looked at (`cases.ts:777`). Deciding itself is still the approval engine's. |
| `offboarding.withdraw` and `offboarding.mine.withdraw` (mutations, one service) | Whether an exit case id was one that was set aside: access-denied against not-found. | The same question first (`cases.ts:655`). People tied to the case get what they got before. |

What changes for people who do hold rights: an HR user calling `people.job.update` or `issueCode` with a person id that does not exist is now told not-found (it used to answer "ok" or "no employment"). Nothing else: the module tests of offboarding (14 files) and people run unchanged.

## 5. Weak, but not (c)

### 5.1 Existence by answer (43 procedures, marked **E** in the list)

These read a row by its id before the check and answer not-found when the id does not exist and access-denied (or a conflict) when it does. A login with no grants learns that a record id exists and nothing else: no field of the record comes back and nothing is changed. I class them (a) because the check does stand between the caller and the data. The recommendation is in section 11.

- **assets (7):** `register.writeOffAsset`, `handover.returnItem`, `clearance.person`, `clearance.setDate`, `clearance.setLine`, `clearance.submit`, `clearance.cancel`. Read by me.
- **pipeline (10):** everything that goes through `loadCandidate` (`packages/modules/recruitment/src/candidates/service.ts:88-105`, read by me): `candidates.get`, `.timeline`, `.mentionable`, `.addNote`, `.setTags`, `.updateProfile`, `.withdrawConsent`, `messages.preview` and `messages.send` when given a candidate id; and `extraction.decide` (as reported).
- **interviews (8):** `decision.withdraw`, `assessments.recordResult`, `.cancel`, `.fileUrl`, `checks.references.outcome`, `.remove`, `checks.background.update`, `.reportUrl` (as reported).
- **joining (1):** `probation.letterLink` (read by me).
- **offboarding (12):** everything that loads the case or letter and then calls `requireInScope`: `resume`, `restoreAccess`, `settlement.open`, `rehire`, `letters.signatories`, `letters.prepare`, `letters.link`, `mine.letter`, `change.request`, `change.caseOf`, `mine.answer`, `interview.record`. This one is deliberate: `requireInScope` says "without the right at all: said as that; out of the right's scope: the case is not there" (`packages/modules/offboarding/src/cases.ts`), and an existing test expects it (`apps/web/src/server/routers/offboarding.int.test.ts`, "refuses a person with no rights every procedure, on records that exist").
- **offboarding, for a login that holds an offboarding right or is the person the case is about (3, found in the review of `cd93f183`, not fixed):** `decide`, `withdraw` and `mine.withdraw`. The fix of section 4.2 (`tiedTo`, `packages/modules/offboarding/src/cases.ts:576-593`) answers not-found to a caller with nothing to do with the case, but lets through anyone who holds `offboarding.case.raise`, `.approve` or `.read` at all, in whatever scope, and the person the case is about. So an HR user scoped to another entity, and the subject of a dismissal that is hidden from them, still learn that a case id exists: they are answered `notPending` (a conflict) or access-denied where an id nobody has gets not-found (`cases.ts:655-657`, `777-779`). Neither is Login A or B, which is why the sweep does not see it. It belongs with decision 1: scope the three rights to the case before letting the caller past, and answer not-found to the subject of a hidden case.
- **hiring (2):** `applications.enter` tells whether an opening id exists and is open for applications; `requisitions.create` tells whether a user id belongs to the organisation. Read by me.
- **approvals (was 1, now 0):** `delegations.create` told any signed-in login whether a user id is an active staff login. Closed by section 14: a login that is not a colleague is refused before the id is looked at, and a colleague gets one answer for a login that does not exist and for one that is not a colleague.
- **company (1, added by the merge of company set-up):** `changes.get` reads the change by its id, answers not-found when there is none, and access-denied when there is one the caller may neither see through its approval request nor manage (`packages/core/src/company/service.ts:426`, `448`). Read by me.
- **access (2):** `account.recoveryLink` tells whether an access-change id is a recovery (not-found against access-denied, `packages/core/src/auth/admin/invitations.ts:369-370`); `changes.get` answers not-found in both cases but with two different messages (`packages/core/src/auth/admin/reads.ts:596-598`). Read by me.

The test holds this list (`EXISTENCE_BY_ANSWER`) and fails when a procedure outside it starts to answer differently for a real and a made-up id. The list is "at least": it holds what the passes reported, what I saw, and whatever the test finds with the demo company's records.

### 5.2 Other things seen on the way

1. **Who may be handed approvals** (`approvals.delegations.create`). Section 11, decision 2; built, section 14.
2. **Rows locked before the check.** Several of the "existence" procedures read the row `for update` before checking. A login with no grants can hold a row lock on another person's record for the length of one request. No data moves.
3. **Tasks owned by a role.** A joining task with no assignee belongs to anyone holding the role key named on it (`packages/modules/joining/src/tasks.ts:217-219`, `287-290`), with no permission involved. If a task template ever names `external_member`, Login B would see those tasks with the joiner's name, joining date and position. That is configuration, not code.
4. **`/api/interviews/[id]/invite.ics`** does not apply the two-step-verification enrolment rule that `authedProcedure` applies. It is not a role-less matter: the file is still behind the interview gate, and the existing test asks for it as both logins.
5. **`interviews.mine.list`** (b) filters on the panel seat only, without `recruitment.interview.participate`, while the other panel procedures ask for both. As reported.
6. **Import and export.** Only one spec is registered (`core.departments`). The export gate is the spec's own permission only (`packages/core/src/excel/run.ts:50`); a future spec that exports people must scope its rows itself. As reported.
7. **`movements.resubmit`** (b) lets the creator of a move resubmit it after losing `movements.move.propose`. As reported.
8. **Relationship rows return other people's details by design.** `approvals.request.get`, `home.inbox.detail`, `movements.get` and `access.changes.get` return the subject's name and the request's facts to its maker, submitter, assigned approver or delegate, with no permission. Logins A and B hold no such relationship unless somebody assigns them a step; a delegation no longer reaches them (section 14).
9. **The confidential area.** All 39 helpdesk procedures ask for a permission at the procedure, so Login A is refused all of them. Login B's one permission opens the 15 `helpdesk.confidential.matters.*` procedures that ask for `confidential.case.read`; which matters it may then read is decided in the database (a party or a current committee member, `conf_is_reader` and the policies of migration 0042), not by a permission. That is covered by the helpdesk module's own `restricted.int.test.ts` and by `helpdesk.int.test.ts`; the test here calls all of them as an external member who sits on no committee and is party to nothing.

## 6. The one (d)

**`imports.specs`** (query): returns every registered import spec (key, title, version, and each column's key, header, type, required flag and note) with two booleans saying whether the caller may import or export it. It reads no table and names no person.

## 7. Plain routes under `apps/web/src/app/api/`

| Route | Serves staff data? | What decides |
| --- | --- | --- |
| `GET /api/interviews/[id]/invite.ics` | **Yes**: the candidate's name, the opening, the round, the place or video link, and the panel's names and e-mail addresses, as a calendar file | **(a)**. `apps/web/src/server/invite-route.ts` requires a signed-in active staff login, then `getStaffInvite` goes through `loadInterviewFor` (`packages/modules/recruitment/src/interviews/service.ts`): the caller must hold `recruitment.interview.read` in scope, or sit on the panel and hold `recruitment.interview.participate`; otherwise not-found, for a missing id too |
| `GET /api/candidate/interviews/[id]/invite.ics` | No (the candidate's own invite) | A staff login is refused with 403 |
| `GET /api/demo/suggestions/export` | Suggestion text typed by staff, as CSV; demo mode only | Guarded: `permissionProcedure('demo.suggestion.read')` |
| `GET, POST /api/trpc/[trpc]` | The transport for everything in section 8 | Each procedure decides |
| `GET, POST /api/auth/[...all]` | No: sign-in, one-time codes, two-step verification (Better Auth) | Not read beyond the route file |
| `POST /api/setup` | No: first run of a real site, answers 404 once set up | Setup code; not read beyond the route file |
| `POST /api/site-password` | No: the dev site's shared password | Rate-limited comparison |
| `POST /api/careers/resume` | No: a candidate's own upload | Not read beyond the route file |
| `GET /api/health` | No | None needed |

There is no route handler outside `app/api`, and no server action (`'use server'`) in `apps/web/src`. Staff pages load data through tRPC only.

## 8. The full list of open procedures, by router

Columns: the tRPC path; query (Q) or mutation (M); the class; the service function and where it is; the line of the deciding check or filter (for (a) and (b)); a note. **E** after the class marks "existence by answer" (section 5.1). The class is the one after the fixes; a row that was (c) says so in its note. Every path is relative to the repository root. "Login A" is the staff login with no role; "Login B" is the `external_member`.

### `access`: 5 procedures, 1 (a), 4 (b)

Router file: `apps/web/src/server/routers/access.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `access.account.recoveryLink` | M | (b) **E** | `issueRecoveryLink` `packages/core/src/auth/admin/invitations.ts:359` | `packages/core/src/auth/admin/invitations.ts:370` | Relationship: only the second user who approved that recovery (access_changes.decided_by), who must still be eligible to approve (invitations.ts:395-399). Existence by answer: an id that is not a recovery answers not-found (369), a recovery decided by someone else answers access-denied |
| `access.changes.get` | Q | (a) **E** | `getAccessChange` `packages/core/src/auth/admin/reads.ts:555` | `packages/core/src/auth/admin/reads.ts:593` | core.user.manage or core.role.manage held organisation-wide; otherwise only whoever may see the change's approval request (its proposer and approvers, reads.ts:595-598), else not-found. The row is read by id first (561-590) and nothing of it is returned before the check |
| `access.phone.sendCode` | M | (b) | `sendOwnPhoneCode` `packages/core/src/auth/admin/own-phone.ts:61` | `packages/core/src/auth/admin/own-phone.ts:43` | Own login only (myLogin, own-phone.ts:32-49): sends a code to the caller's own number; refused without a second factor or a number |
| `access.phone.verify` | M | (b) | `verifyOwnPhone` `packages/core/src/auth/admin/own-phone.ts:105` | `packages/core/src/auth/admin/own-phone.ts:43` | Own login only (myLogin): checks the code sent to the caller's own number and marks that number verified |
| `access.mine` | Q | (b) | `myAccess` `packages/core/src/auth/admin/reads.ts:499` | `packages/core/src/auth/admin/reads.ts:510` | Own login only: the caller's name, e-mail, masked phone, roles and the access changes about them (reads.ts:243-251, 532), with the name of whoever proposed each |

### `approvals`: 14 procedures, 3 (a), 11 (b)

Router file: `apps/web/src/server/routers/approvals.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `approvals.inbox.counts` | Q | (b) | `inboxCounts` `packages/core/src/approvals/queries.ts:116` | `packages/core/src/approvals/queries.ts:54` | Own: pending assignments whose approver is the caller or a delegator of the caller (inboxCondition queries.ts:50); no permission needed; returns counts by entity type only. |
| `approvals.inbox.list` | Q | (b) | `listInbox` `packages/core/src/approvals/queries.ts:146` | `packages/core/src/approvals/queries.ts:54` | Own: same inboxCondition on approverId; returns title, entity type and id, step name, SLA, maker id and delegator id of the caller's own items only. |
| `approvals.request.get` | Q | (b) | `getRequestDetail` `packages/core/src/approvals/queries.ts:239` | `packages/core/src/approvals/engine.ts:661` | Relationship only for Login A: maker or submitter (engine.ts:611), approver or actedBy (engine.ts:627), delegate of a pending approver (engine.ts:632-639). The approvals.request.read grant alternative (engine.ts:643) is not reached without a grant. A visible request returns the full request row incl. facts, plus steps, trail and approver and actor names (queries.ts:291-310). Others get NotFound. |
| `approvals.request.approve` | M | (b) | `approveRequest` `packages/core/src/approvals/engine.ts:1007` | `packages/core/src/approvals/engine.ts:910` | Own: decide (engine.ts:873) needs the request visible (engine.ts:886), caller not maker or submitter (engine.ts:888-890), and a pending assignment on the active step whose approverId is the caller or a delegator (engine.ts:910). Writes only that assignment and the request status. A subject refusal writes an approval.refused audit row (engine.ts:846-853). |
| `approvals.request.reject` | M | (b) | `rejectRequest` `packages/core/src/approvals/engine.ts:1014` | `packages/core/src/approvals/engine.ts:910` | Same decide path as approve (engine.ts:873); a reject closes the request for everyone (engine.ts:979-1004). |
| `approvals.request.sendBack` | M | (b) | `sendBackRequest` `packages/core/src/approvals/engine.ts:1021` | `packages/core/src/approvals/engine.ts:910` | Same decide path as approve (engine.ts:873); sends the request back to its maker (engine.ts:979-1004); comment required (engine.ts:883-885). |
| `approvals.request.withdraw` | M | (b) | `withdrawRequest` `packages/core/src/approvals/engine.ts:1029` | `packages/core/src/approvals/engine.ts:1038` | Maker or submitter only. lockVisibleRequest (engine.ts:1037) reads the row first but returns only NotFound. No permission route. |
| `approvals.request.reassign` | M | (a) | `reassignApproval` `packages/core/src/approvals/engine.ts:1114` | `packages/core/src/approvals/engine.ts:1124` | Permission approvals.request.manage (engine.ts:1124 via approvals/registry.ts:9) in a covering scope; s.allows returns false without a grant, so AccessDeniedError. lockVisibleRequest (engine.ts:1121) reads first but returns only NotFound. |
| `approvals.request.search` | Q | (a) | `searchRequests` `packages/core/src/approvals/queries.ts:339` | `packages/core/src/access/scope.ts:135` | Permission approvals.request.read via s.list (queries.ts:349, scope.ts:207); no grant gives AccessDenied. With a grant: org requests in that grant's scope, minus subject-hidden types (queries.ts:351), full rows incl. facts. |
| `approvals.bulkApprove` | M | (b) | `approveRequest` `packages/core/src/approvals/engine.ts:1007` | `packages/core/src/approvals/engine.ts:910` | Router body (approvals.ts:130-143) has no check of its own; each id goes through approveRequest, so only requests the caller could approve singly change. Per-item results. |
| `approvals.mine.list` | Q | (b) | `listMyRequests` `packages/core/src/approvals/queries.ts:314` | `packages/core/src/approvals/queries.ts:329` | Own: requests where the caller is maker or submitter; full rows incl. facts. |
| `approvals.delegations.list` | Q | (b) | `listMyDelegations` `packages/core/src/approvals/delegations.ts:246` | `packages/core/src/approvals/delegations.ts:255` | Own: delegations the caller gave or received; returns both user ids, dates, entity types and reason. |
| `approvals.delegations.create` | M | (a) | `createDelegation` `packages/core/src/approvals/delegations.ts:146` | `packages/core/src/approvals/delegations.ts:163` | Was (b) **E** at the audit. The router never passes delegatorId, so the delegator is always the caller. Since section 14 the caller must be a colleague, asked before the input is looked at (delegations.ts:159-165), and so must the delegate: a login that is not a colleague gets the answer of a login that does not exist (delegateNotStaff, delegations.ts:182-191). Inserts a row and an audit entry. |
| `approvals.delegations.revoke` | M | (b) | `revokeDelegation` `packages/core/src/approvals/delegations.ts:217` | `packages/core/src/approvals/delegations.ts:225` | Only the delegator or delegate of that row (no manage grant). Others get NotFound. The row is read FOR UPDATE first (delegations.ts:219-223) but not returned. |

### `assets`: 45 procedures, 40 (a), 5 (b)

Router file: `apps/web/src/server/routers/assets.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `assets.mine.get` | Q | (b) | `myAssets` `packages/modules/assets/src/mine.ts:20` | `packages/modules/assets/src/mine.ts:25` | own-only: holdings filtered on assetHoldings.personId = myPersonId; handovers (mine.ts:31) and reports (reports.ts:151) also filter on personId; no person record gives linked:false and empty arrays (mine.ts:23) |
| `assets.mine.sign` | M | (b) | `signHandover` `packages/modules/assets/src/handover.ts:422` | `packages/modules/assets/src/handover.ts:438` | own-only: handover filtered on assetHandovers.personId = myPersonId; NotFound when no person (handover.ts:433) |
| `assets.mine.report` | M | (b) | `reportProblem` `packages/modules/assets/src/reports.ts:36` | `packages/modules/assets/src/reports.ts:52` | own-only: holding filtered on assetHoldings.personId = myPersonId, NotFound otherwise (reports.ts:45); side effect: notifies asset managers with holder name (reports.ts:87-93), not returned to caller |
| `assets.mine.photoRequest` | M | (b) | `requestReportPhoto (via reportAccess reports.ts:195)` `packages/modules/assets/src/reports.ts:207` | `packages/modules/assets/src/reports.ts:214` | own-only: own = myPersonId === report.personId (reports.ts:199); non-owners are blocked even with register grants |
| `assets.mine.photoComplete` | M | (b) | `completeReportPhoto (via reportAccess)` `packages/modules/assets/src/reports.ts:233` | `packages/modules/assets/src/reports.ts:240` | own-only report; core completeUpload also requires intent.requestedBy === actor (packages/core/src/documents/service.ts:924) |
| `assets.options` | Q | (a) | `options (router body)` `apps/web/src/server/routers/assets.ts:112` | `apps/web/src/server/routers/assets.ts:114` | permission assets.register.read; raw s.tx reads (assets.ts:117-141) come after; returns department, location, entity code, designation, grade names and can.manage/catalog flags |
| `assets.register.list` | Q | (a) | `listAssets` `packages/modules/assets/src/register.ts:610` | `packages/modules/assets/src/register.ts:615` | permission assets.register.read |
| `assets.register.get` | Q | (a) | `getAsset (via listAssetsById)` `packages/modules/assets/src/register.ts:666` | `packages/modules/assets/src/register.ts:741` | permission assets.register.read; first check hit in listAssetsById (register.ts:737-741) before raw reads at register.ts:669-710 |
| `assets.register.create` | M | (a) | `createAsset` `packages/modules/assets/src/register.ts:164` | `packages/modules/assets/src/register.ts:168` | permission assets.register.manage; check precedes insert |
| `assets.register.update` | M | (a) | `updateAsset (via requireAsset)` `packages/modules/assets/src/register.ts:206` | `packages/modules/assets/src/register.ts:196` | requireAsset called at register.ts:213 with assets.register.manage |
| `assets.register.repair` | M | (a) | `setRepair (via requireAsset)` `packages/modules/assets/src/register.ts:253` | `packages/modules/assets/src/register.ts:196` | requireAsset at register.ts:258 with assets.register.manage |
| `assets.register.writeOffAsset` | Q | (a) **E** | `writeOffAssetId` `packages/modules/assets/src/register.ts:803` | `packages/modules/assets/src/register.ts:809` | assets.register.read via requireAsset (register.ts:196). Existence by answer: the write-off row is read by id first (804-808), so a missing id answers not-found and an existing one access-denied; nothing is returned |
| `assets.register.writeOffPreview` | Q | (a) | `writeOffPreview (via requireAsset)` `packages/modules/assets/src/register.ts:328` | `packages/modules/assets/src/register.ts:196` | requireAsset at register.ts:332 with assets.register.manage; recovery figure only after check |
| `assets.register.writeOff` | M | (a) | `requestWriteOff (via requireAsset)` `packages/modules/assets/src/register.ts:353` | `packages/modules/assets/src/register.ts:196` | requireAsset at register.ts:362 with assets.register.manage; requireUser (register.ts:358) is not a check |
| `assets.register.export` | M | (a) | `exportRegister (via listAssets)` `packages/modules/assets/src/register.ts:747` | `packages/modules/assets/src/register.ts:615` | listAssets at register.ts:751 with assets.register.read; audit written after the check |
| `assets.register.documents` | Q | (a) | `assetDocuments (via requireAsset)` `packages/modules/assets/src/documents.ts:23` | `packages/modules/assets/src/register.ts:196` | requireAsset at documents.ts:24 with assets.register.read |
| `assets.register.uploadRequest` | M | (a) | `requestAssetUpload (via requireAsset)` `packages/modules/assets/src/documents.ts:37` | `packages/modules/assets/src/register.ts:196` | requireAsset at documents.ts:49 with assets.register.manage |
| `assets.register.uploadComplete` | M | (a) | `completeAssetUpload (via requireAsset)` `packages/modules/assets/src/documents.ts:65` | `packages/modules/assets/src/register.ts:196` | requireAsset at documents.ts:71 with assets.register.manage |
| `assets.register.download` | M | (a) | `assetDocumentLink (via assetDocuments)` `packages/modules/assets/src/documents.ts:90` | `packages/modules/assets/src/register.ts:196` | assetDocuments at documents.ts:96, requireAsset at documents.ts:24 with assets.register.read; URL only for a document in that asset's list (documents.ts:97) |
| `assets.types.list` | Q | (a) | `listAssetTypes` `packages/modules/assets/src/catalog.ts:36` | `packages/modules/assets/src/catalog.ts:37` | permission assets.register.read |
| `assets.types.save` | M | (a) | `saveAssetType (via requireOrgWide)` `packages/modules/assets/src/catalog.ts:45` | `packages/modules/assets/src/context.ts:111` | requireOrgWide at catalog.ts:49 with assets.catalog.manage; needs an org-wide grant |
| `assets.kits.list` | Q | (a) | `listKits` `packages/modules/assets/src/catalog.ts:127` | `packages/modules/assets/src/catalog.ts:128` | permission assets.register.read; kit reads follow |
| `assets.kits.save` | M | (a) | `saveKit (via requireOrgWide)` `packages/modules/assets/src/catalog.ts:172` | `packages/modules/assets/src/context.ts:111` | requireOrgWide at catalog.ts:176 with assets.catalog.manage |
| `assets.handover.list` | Q | (a) | `listHandovers` `packages/modules/assets/src/handover.ts:694` | `packages/modules/assets/src/handover.ts:698` | permission assets.register.read |
| `assets.handover.people` | Q | (a) | `handoverCandidates` `packages/modules/assets/src/handover.ts:710` | `packages/modules/assets/src/handover.ts:711` | name search (handover.ts:714) runs only after check; permission assets.register.manage |
| `assets.handover.prepare` | Q | (a) | `prepareHandover (via requireHolderInScope)` `packages/modules/assets/src/handover.ts:755` | `packages/modules/assets/src/handover.ts:84` | requireHolderInScope at handover.ts:760 precedes seat and stock reads; permission assets.register.manage |
| `assets.handover.issue` | M | (a) | `issueHandover (via requireHolderInScope)` `packages/modules/assets/src/handover.ts:142` | `packages/modules/assets/src/handover.ts:84` | requireHolderInScope at handover.ts:155; requireUser (handover.ts:150) is not a check; no person data read before it |
| `assets.handover.askAgain` | M | (a) | `requestAcknowledgementAgain` `packages/modules/assets/src/handover.ts:376` | `packages/modules/assets/src/handover.ts:387` | handover read sits inside s.where; permission assets.register.manage |
| `assets.handover.document` | M | (a) | `handoverDocumentLink` `packages/modules/assets/src/handover.ts:469` | `packages/modules/assets/src/handover.ts:489` | own branch (handover.ts:480-488) returns only the caller's own signing paper (isParty check in packages/core/src/esign/service.ts:329-330); trusted read at handover.ts:475-478 is not returned and both failures are NotFoundError |
| `assets.handover.returnItem` | M | (a) **E** | `returnHolding` `packages/modules/assets/src/handover.ts:503` | `packages/modules/assets/src/handover.ts:521` | assets.register.manage (handover.ts:84). Existence by answer: the holding is read and row-locked by id first (515-520); missing id answers not-found, existing one access-denied; nothing is returned or changed |
| `assets.reports.list` | Q | (a) | `listReports` `packages/modules/assets/src/reports.ts:139` | `packages/modules/assets/src/reports.ts:143` | permission assets.register.read |
| `assets.reports.close` | M | (a) | `closeReport` `packages/modules/assets/src/reports.ts:154` | `packages/modules/assets/src/reports.ts:167` | check inside the select's where, evaluated before the row read; permission assets.register.manage |
| `assets.reports.photos` | Q | (a) | `reportPhotos (via reportAccess)` `packages/modules/assets/src/reports.ts:244` | `packages/modules/assets/src/reports.ts:200` | own report, or in-scope assets.register.read; trusted pre-read (reports.ts:197) ends in NotFoundError on both failures; photo list only after check |
| `assets.reports.photo` | M | (a) | `reportPhotoLink (via reportPhotos, reportAccess)` `packages/modules/assets/src/reports.ts:253` | `packages/modules/assets/src/reports.ts:200` | download only for a document in reportPhotos list (reports.ts:260); same gate |
| `assets.clearance.list` | Q | (a) | `listClearances` `packages/modules/assets/src/clearance.ts:832` | `packages/modules/assets/src/clearance.ts:833` | permission assets.recovery.read; leaving-person SQL (clearance.ts:839) runs after check |
| `assets.clearance.person` | Q | (a) **E** | `clearancePersonId` `packages/modules/assets/src/clearance.ts:871` | `packages/modules/assets/src/clearance.ts:877` | assets.recovery.read / .prepare / .approve (clearance.ts:66). Existence by answer: the clearance is read by id first (872-876); the person id is returned only after the check |
| `assets.clearance.get` | Q | (a) | `clearanceView (via readableSeat)` `packages/modules/assets/src/clearance.ts:716` | `packages/modules/assets/src/clearance.ts:66` | readableSeat at clearance.ts:717; needs assets.recovery.read/prepare/approve plus seat coverage (clearance.ts:68-69) |
| `assets.clearance.outstanding` | Q | (a) | `outstandingAssets` `packages/modules/assets/src/clearance.ts:73` | `packages/modules/assets/src/clearance.ts:82` | own branch (clearance.ts:77) returns only own holdings; other person needs a reader permission and allows() on holdings (clearance.ts:86-90) |
| `assets.clearance.recoveries` | Q | (a) | `assetRecoveriesFor (via readableSeat)` `packages/modules/assets/src/clearance.ts:114` | `packages/modules/assets/src/clearance.ts:66` | readableSeat at clearance.ts:118; amounts read only after check |
| `assets.clearance.open` | M | (a) | `openClearance (via requirePreparer)` `packages/modules/assets/src/clearance.ts:213` | `packages/modules/assets/src/clearance.ts:152` | requirePreparer at clearance.ts:217; requireUser (clearance.ts:151) is not a check |
| `assets.clearance.setDate` | M | (a) **E** | `setClearanceDate (via draftOf)` `packages/modules/assets/src/clearance.ts:342` | `packages/modules/assets/src/clearance.ts:271` | assets.recovery.prepare (clearance.ts:152) via draftOf. Existence by answer: the clearance is read and row-locked by id first (265-270) |
| `assets.clearance.setLine` | M | (a) **E** | `setClearanceLine (via draftOf)` `packages/modules/assets/src/clearance.ts:288` | `packages/modules/assets/src/clearance.ts:271` | assets.recovery.prepare (clearance.ts:152) via draftOf. Existence by answer: the line (295-301) and the clearance (265-270) are read by id first |
| `assets.clearance.submit` | M | (a) **E** | `submitClearance (via draftOf)` `packages/modules/assets/src/clearance.ts:385` | `packages/modules/assets/src/clearance.ts:271` | assets.recovery.prepare (clearance.ts:152) via draftOf. Existence by answer: the clearance is read and row-locked by id first (265-270) |
| `assets.clearance.approve` | M | (a) | `approveClearance` `packages/modules/assets/src/clearance.ts:601` | `packages/modules/assets/src/clearance.ts:606` | first statement; clearance read follows; permission assets.recovery.approve |
| `assets.clearance.cancel` | M | (a) **E** | `cancelClearance (via draftOf)` `packages/modules/assets/src/clearance.ts:450` | `packages/modules/assets/src/clearance.ts:271` | assets.recovery.prepare (clearance.ts:152) via draftOf. Existence by answer: the clearance is read and row-locked by id first (265-270) |

### `company`: 2 procedures, 2 (a)

Router file: `apps/web/src/server/routers/company.ts` (company set-up, merged from `main` after the audit; its other 14 procedures ask for a permission at the procedure). Both read by me.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `company.approvers` | Q | (a) | `companyApprovers` `packages/core/src/company/service.ts:248` | `packages/core/src/company/service.ts:252` | Refuses unless the caller holds one of the four rights to propose company changes (`mayPropose`: core.entity.manage, core.location.manage, approvals.workflow.manage, documents.type.manage), before any read. Returns how many other logins hold the approving roles, and those role keys; no name or id. |
| `company.changes.get` | Q | (a) **E** | `getCompanyChange` `packages/core/src/company/service.ts:421` | `packages/core/src/company/service.ts:448` | Reads the change by id first (not-found if none, service.ts:426), then lets through whoever may see its approval request (`getVisibleRequest`, service.ts:442: maker, approver, a delegate, a reader in scope) or holds the manage right for that kind of change and entity; anyone else is refused. The bank rows of the before-and-after need the request to be visible or core.bank_account.read. Existence by answer: not-found against access-denied. |

### `compensation`: 3 procedures, 3 (b)

Router file: `apps/web/src/server/routers/compensation.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `compensation.revisions.myLetters` | Q | (b) | `myRevisionLetters` `packages/modules/compensation/src/revision-letters.ts:222` | `packages/modules/compensation/src/revision-letters.ts:228` | own: people.userId = actor.userId (also null userId returns [] at :223); no person record gives []; returns revisionId, effectiveFrom, status, available, signed of own letters only |
| `compensation.revisions.letterLink` | M | (b) | `revisionLetterLink` `packages/modules/compensation/src/revision-letters.ts:251` | `packages/modules/compensation/src/revision-letters.ts:248` | own: people.userId via myLetterRow (:241-249); non-owned gives NotFound (:257); link from requestSigningDownload, which also requires signer or creator (packages/core/src/esign/service.ts:327-330) |
| `compensation.revisions.signLetter` | M | (b) | `signRevisionLetter` `packages/modules/compensation/src/revision-letters.ts:262` | `packages/modules/compensation/src/revision-letters.ts:248` | own: same filter via myLetterRow; then signDocument (packages/core/src/esign/service.ts:376, signer match :388-389) and letterStatus set to acknowledged (revision-letters.ts:289-292), audited; changes only own letter |

### `demo`: 1 procedure, 1 (b)

Router file: `apps/web/src/server/routers/demo.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `demo.suggestions.create` | M | (b) | `createSuggestion` `packages/modules/demo/src/suggestions.ts:38` | `packages/modules/demo/src/suggestions.ts:56` | writes one suggestion of the caller's own (created_by = caller); only when demo mode is on; returns its id only |

### `documents`: 12 procedures, 11 (a), 1 (b)

Router file: `apps/web/src/server/routers/documents.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `documents.types.list` | Q | (a) | `listDocumentTypes` `packages/core/src/documents/service.ts:195` | `packages/core/src/documents/service.ts:197` | returns org document-type catalogue (keys, names, media types, sizes, consent config); refused unless documents.document.read, documents.document.upload or documents.type.manage (throw at 128) |
| `documents.list` | Q | (a) | `listDocuments` `packages/core/src/documents/service.ts:430` | `packages/core/src/documents/service.ts:443` | key documents.document.read; rows limited by entity/department/subject grants; typeKey branch reads type config (367) before the check, returns nothing about people; sensitive and readPermission filters at 383-386 |
| `documents.get` | M | (a) | `getDocument` `packages/core/src/documents/service.ts:397` | `packages/core/src/documents/service.ts:341` | via loadReadable (264-280): key documents.document.read; sensitive types also need documents.sensitive.read (272); returns document row and version metadata (no storage key); audited for sensitive types (327) |
| `documents.upload.request` | M | (a) | `requestOwnedUpload` `packages/core/src/documents/service.ts:882` | `packages/core/src/documents/service.ts:865` | existing document: read grant via s.get (792), then documents.document.upload via s.allows (726 for new, 722-723 for existing). New document: scopeOfOwned (787) calls resolveDocumentOwner (805) and the registered resolver must return a scope first; signed PUT URL only after the checks |
| `documents.upload.complete` | M | (b) | `completeUpload` `packages/core/src/documents/service.ts:912` | `packages/core/src/documents/service.ts:924` | own-only, column documentUploadIntents.requestedBy; intent row read raw (844-850) before the filter but not returned; others get NotFound; success path re-checks permission in commitVersion (550, 562) |
| `documents.downloadUrl` | M | (a) | `requestDownload` `packages/core/src/documents/service.ts:534` | `packages/core/src/documents/service.ts:341` | via loadReadable (467): key documents.document.read; sensitive needs documents.sensitive.read (272); returns signed GET URL (120 s) after SHA check; audited (475) |
| `documents.delete` | M | (a) | `deleteDocument` `packages/core/src/documents/service.ts:1024` | `packages/core/src/documents/service.ts:1013` | key documents.document.delete (passed via lockWith at 957); marks the document deleted (959-963) |
| `documents.consent.record` | M | (a) | `recordConsent` `packages/core/src/documents/service.ts:249` | `packages/core/src/documents/service.ts:259` | own = actor.userId equals subjectUserId (185); others need documents.consent.record; router first calls resolveDocumentOwner (documents.ts:138), which NotFounds for a no-grant login; writes consent row (189-201) only |
| `documents.correction.request` | M | (a) | `requestCorrection` `packages/core/src/documents/service.ts:1049` | `packages/core/src/documents/service.ts:341` | via loadReadable (982): key documents.document.read (plus sensitive and readPermission rules); any reader may open a correction on that document (983-991) |
| `documents.correction.resolve` | M | (a) | `resolveCorrection` `packages/core/src/documents/service.ts:1074` | `packages/core/src/documents/service.ts:1013` | key documents.correction.manage (passed at 1006 via lockWith); clears the open correction (1008-1012) |
| `documents.retention.due` | Q | (a) | `listPurgeDue` `packages/core/src/documents/service.ts:1096` | `packages/core/src/documents/service.ts:1097` | key documents.document.read via s.list (scope.ts:207); returns purge_due document rows in the caller's read scope; purge itself needs documents.retention.purge |
| `documents.retention.confirmPurge` | M | (a) | `confirmPurge` `packages/core/src/documents/service.ts:1109` | `packages/core/src/documents/service.ts:1013` | key documents.retention.purge (passed at 1046 via lockWith); deletes stored objects (1051) and marks documents purged (1057-1060); reason validated first (1041), validation only |

### `hiring`: 41 procedures, 41 (a)

Router file: `apps/web/src/server/routers/hiring.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `hiring.requisitions.list` | Q | (a) | `listRequisitions` `packages/modules/recruitment/src/requisitions/service.ts:1036` | `packages/modules/recruitment/src/requisitions/service.ts:1040` | s.list runs where(read) first; requireGrants throws with no grant (packages/core/src/access/scope.ts:135). Permission: requisitionsResource read. |
| `hiring.requisitions.get` | Q | (a) | `getRequisition` `packages/modules/recruitment/src/requisitions/service.ts:1056` | `packages/modules/recruitment/src/requisitions/service.ts:1060` | s.get is list+limit, so the read check on requisitionsResource runs first. Permission: requisitionsResource read. |
| `hiring.requisitions.hireableSeats` | Q | (a) | `hireableSeats` `packages/modules/recruitment/src/requisitions/service.ts:1067` | `packages/modules/recruitment/src/requisitions/service.ts:1093` | Output only includes seats where allows(create) is true; no grant gives []. Raw pre-check reads at service.ts:1069 (loadNodes, holder name/email/phone) and :1072 are not returned. |
| `hiring.requisitions.staffChoices` | Q | (a) | `listStaffChoices` `packages/modules/recruitment/src/requisitions/service.ts:1111` | `packages/modules/recruitment/src/requisitions/service.ts:1112` | Returns staff id and name only after the where check. Permission: recruitment.requisition.create. |
| `hiring.requisitions.startFromSeat` | M | (a) | `startRequisitionFromSeat` `packages/modules/recruitment/src/requisitions/service.ts:417` | `packages/modules/recruitment/src/requisitions/service.ts:421` | s.list read check first. Fallback createRequisition (service.ts:287) then hits its create check. |
| `hiring.requisitions.create` | M | (a) **E** | `createRequisition` `packages/modules/recruitment/src/requisitions/service.ts:287` | `packages/modules/recruitment/src/requisitions/service.ts:365` | Create check is s.create, which runs allows(create) (scope.ts:259) and throws without grant. Seat branch first hits org chart check packages/modules/org/src/chart/service.ts:207. Writes inside withScope transaction roll back. |
| `hiring.requisitions.update` | M | (a) | `updateRequisition` `packages/modules/recruitment/src/requisitions/service.ts:434` | `packages/modules/recruitment/src/requisitions/service.ts:248` | Patch parse, then lockRow (service.ts:440) runs where(create) before any read. Permission: recruitment.requisition.create. Second check s.update (service.ts:501). |
| `hiring.requisitions.submit` | M | (a) | `submitRequisition` `packages/modules/recruitment/src/requisitions/service.ts:507` | `packages/modules/recruitment/src/requisitions/service.ts:248` | lockRow (service.ts:508) is the first statement. Permission: recruitment.requisition.create. |
| `hiring.requisitions.cancel` | M | (a) | `cancelRequisition` `packages/modules/recruitment/src/requisitions/service.ts:756` | `packages/modules/recruitment/src/requisitions/service.ts:248` | Raw read at service.ts:761-764 (state only) is not returned; transition (service.ts:716, lockRow at :726) picks manage or create and throws on where. No state leak: any error is AccessDenied. |
| `hiring.requisitions.hold` | M | (a) | `holdRequisition` `packages/modules/recruitment/src/requisitions/service.ts:768` | `packages/modules/recruitment/src/requisitions/service.ts:248` | Via transition (service.ts:716) and lockRow (:726), manage permission recruitment.requisition.manage (service.ts:722-724). |
| `hiring.requisitions.resume` | M | (a) | `resumeRequisition` `packages/modules/recruitment/src/requisitions/service.ts:770` | `packages/modules/recruitment/src/requisitions/service.ts:248` | Via transition and lockRow. Permission: recruitment.requisition.manage. |
| `hiring.requisitions.close` | M | (a) | `closeRequisition` `packages/modules/recruitment/src/requisitions/service.ts:772` | `packages/modules/recruitment/src/requisitions/service.ts:248` | Via transition and lockRow. Permission: recruitment.requisition.manage. |
| `hiring.requisitions.markFilled` | M | (a) | `markRequisitionFilled` `packages/modules/recruitment/src/requisitions/service.ts:775` | `packages/modules/recruitment/src/requisitions/service.ts:248` | Via transition and lockRow. Permission: recruitment.requisition.manage. |
| `hiring.openings.list` | Q | (a) | `listOpenings` `packages/modules/recruitment/src/openings/service.ts:493` | `packages/modules/recruitment/src/openings/service.ts:497` | s.list read check first. Permission: openingsResource read. |
| `hiring.openings.get` | Q | (a) | `getOpening` `packages/modules/recruitment/src/openings/service.ts:505` | `packages/modules/recruitment/src/openings/service.ts:506` | s.get read check first. Permission: openingsResource read. |
| `hiring.openings.forRequisition` | Q | (a) | `openingForRequisition` `packages/modules/recruitment/src/openings/service.ts:511` | `packages/modules/recruitment/src/openings/service.ts:515` | s.list read check first. Permission: openingsResource read. |
| `hiring.openings.create` | M | (a) | `createOpening` `packages/modules/recruitment/src/openings/service.ts:83` | `packages/modules/recruitment/src/openings/service.ts:85` | First check is the requisition read via s.get. Later allows(recruitment.opening.manage) at service.ts:86-91 also gates before any write. |
| `hiring.openings.update` | M | (a) | `updateOpening` `packages/modules/recruitment/src/openings/service.ts:203` | `packages/modules/recruitment/src/openings/service.ts:71` | lockOpening (service.ts:209) is the first statement. Permission: recruitment.opening.manage. |
| `hiring.openings.applyJobDescription` | M | (a) | `applyJobDescription` `packages/modules/recruitment/src/openings/service.ts:169` | `packages/modules/recruitment/src/openings/service.ts:71` | lockOpening (service.ts:174) runs before the template and position branches. Permission: recruitment.opening.manage. |
| `hiring.openings.publish` | M | (a) | `publishOpening` `packages/modules/recruitment/src/openings/service.ts:262` | `packages/modules/recruitment/src/openings/service.ts:71` | lockOpening (service.ts:263) is the first statement. Permission: recruitment.opening.manage. |
| `hiring.openings.unpublish` | M | (a) | `unpublishOpening` `packages/modules/recruitment/src/openings/service.ts:301` | `packages/modules/recruitment/src/openings/service.ts:71` | lockOpening (service.ts:302). Permission: recruitment.opening.manage. |
| `hiring.openings.close` | M | (a) | `closeOpening` `packages/modules/recruitment/src/openings/service.ts:321` | `packages/modules/recruitment/src/openings/service.ts:71` | lockOpening (service.ts:326). Permission: recruitment.opening.manage. |
| `hiring.openings.createLink` | M | (a) | `createTrackingLink` `packages/modules/recruitment/src/sources/service.ts:197` | `packages/modules/recruitment/src/sources/service.ts:199` | Opening read via s.get is the first data read. Referrer person lookup (sources service.ts:204) comes after it. Then s.create (service.ts:215) checks create. |
| `hiring.openings.setLinkActive` | M | (a) | `setTrackingLinkActive` `packages/modules/recruitment/src/sources/service.ts:226` | `packages/modules/recruitment/src/sources/service.ts:227` | s.update runs lockForChange (scope.ts:234) with the update permission before any write. |
| `hiring.jd.list` | Q | (a) | `listJdTemplates` `packages/modules/recruitment/src/openings/jd.ts:189` | `packages/modules/recruitment/src/openings/jd.ts:190` | s.list read check first. Versions and designation names are returned only after it. |
| `hiring.jd.get` | Q | (a) | `getJdTemplate` `packages/modules/recruitment/src/openings/jd.ts:194` | `packages/modules/recruitment/src/openings/jd.ts:185` | Via getJdTemplateView (jd.ts:184), the first statement. Raw version read at jd.ts:199 comes after. |
| `hiring.jd.fromPosition` | Q | (a) | `jdFromPosition` `packages/modules/recruitment/src/openings/jd.ts:237` | `packages/modules/org/src/job-description.ts:37` | getJobDescription (job-description.ts:56) runs assertVisible(org.position.read) at :60 first. jdFromPosition catches all errors (jd.ts:250-251) and returns null, so a no-grant login gets null. |
| `hiring.jd.create` | M | (a) | `createJdTemplate` `packages/modules/recruitment/src/openings/jd.ts:96` | `packages/modules/recruitment/src/openings/jd.ts:101` | s.list read check runs before the name check. s.create (jd.ts:106) then checks create. |
| `hiring.jd.saveVersion` | M | (a) | `saveJdVersion` `packages/modules/recruitment/src/openings/jd.ts:116` | `packages/modules/recruitment/src/openings/jd.ts:122` | s.get read check is the first data read. Then s.update (jd.ts:126-127) checks update. |
| `hiring.jd.setActive` | M | (a) | `setJdTemplateActive` `packages/modules/recruitment/src/openings/jd.ts:132` | `packages/modules/recruitment/src/openings/jd.ts:137` | s.update runs lockForChange with update permission (scope.ts:234) before writing. |
| `hiring.sources.types` | Q | (a) | `listSourceTypes` `packages/modules/recruitment/src/sources/service.ts:59` | `packages/modules/recruitment/src/sources/service.ts:60` | s.list read check on sourceTypesResource. Config list only, but still gated. |
| `hiring.sources.setTypeActive` | M | (a) | `setSourceTypeActive` `packages/modules/recruitment/src/sources/service.ts:63` | `packages/modules/recruitment/src/sources/service.ts:64` | s.get read check first. Then s.update (service.ts:68) checks update. |
| `hiring.sources.agencies.list` | Q | (a) | `listAgencies` `packages/modules/recruitment/src/sources/service.ts:164` | `packages/modules/recruitment/src/sources/service.ts:165` | s.list read check on agenciesResource. |
| `hiring.sources.agencies.create` | M | (a) | `createAgency` `packages/modules/recruitment/src/sources/service.ts:168` | `packages/modules/recruitment/src/sources/service.ts:170` | s.list read check runs before the duplicate lookup. s.create (service.ts:172) then checks create. |
| `hiring.sources.agencies.update` | M | (a) | `updateAgency` `packages/modules/recruitment/src/sources/service.ts:175` | `packages/modules/recruitment/src/sources/service.ts:181` | s.list read check first, then s.update (service.ts:183) checks update. |
| `hiring.sources.referrals.list` | Q | (a) | `listReferrals` `packages/modules/recruitment/src/sources/service.ts:288` | `packages/modules/recruitment/src/sources/service.ts:302` | Raw s.tx query (service.ts:289) takes the where check as an argument, awaited before the query runs. Applicant and referrer names come back only after it. |
| `hiring.sources.referrals.updateReward` | M | (a) | `updateReferralReward` `packages/modules/recruitment/src/sources/service.ts:252` | `packages/modules/recruitment/src/sources/service.ts:258` | s.list read check first. s.update (service.ts:263) then checks update. |
| `hiring.applications.list` | Q | (a) | `listApplications` `packages/modules/recruitment/src/applications/service.ts:638` | `packages/modules/recruitment/src/applications/service.ts:642` | s.list read check first. Phone and email masking happens in toViews after the check. Permission: applicationsResource read. |
| `hiring.applications.get` | Q | (a) | `getApplication` `packages/modules/recruitment/src/applications/service.ts:650` | `packages/modules/recruitment/src/applications/service.ts:654` | s.get read check first. Permission: applicationsResource read. |
| `hiring.applications.enter` | M | (a) **E** | `enterApplication` `packages/modules/recruitment/src/applications/service.ts:683` | `packages/modules/recruitment/src/applications/service.ts:697` | allows(create) returns false without grant, then NotFound (service.ts:702). Before it, assertOpenForApplications (service.ts:694) reads the opening and can throw ConflictError (service.ts:297-298). |
| `hiring.applications.resumeUrl` | M | (a) | `resumeOf, then requestDownload` `packages/modules/recruitment/src/applications/service.ts:795` | `packages/modules/recruitment/src/applications/service.ts:796` | resumeOf's s.get is the first check, so a no-grant login stops there. Only then does requestDownload (packages/core/src/documents/service.ts:534) run loadReadable (service.ts:341, s.get on documents) and its sensitive/readPermission checks (service.ts:343-351). |

### `home`: 10 procedures, 3 (a), 7 (b)

Router file: `apps/web/src/server/routers/home.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `home.get` | Q | (a) | `loadHome` `packages/modules/home/src/home.ts:454` | `packages/modules/home/src/context.ts:28` | A composite: loadHome (home.ts:454) gathers about twenty parts, each inside settle(), which turns a refusal into null. Own-only parts: punch state, approvals assigned to the caller, the caller's own requests and sent-back requests, own tasks, own welcome and acknowledgements, own handovers and move letters, letters the caller must sign, first name. Every part about other people is behind a permission in its own module and comes back null or empty without one: onboarding cases (onboarding cases.ts:464), payroll runs, statutory filings (statutory calendar.ts:670), expenses (expenses work.ts:20, 27), settlements (settlements work.ts:39), exits (offboarding read.ts:1018-1073), performance (flags from hasPermission, performance work.ts:49-53), celebrations (people scope.ts:42), headcount and who is out (org chart service.ts:340), probation (joining probation.ts:164), verification (period-close verification.ts:81-87). I read each gatherer in home.ts and the head of each service named here |
| `home.team` | Q | (b) | `loadTeam` `packages/modules/home/src/team.ts:125` | `packages/modules/home/src/team.ts:141` | Relationship: teamIds are the caller's reporting line (org/src/resolvers.ts:136-137, personPosition of the caller's seats; empty with no seat). membersOf (team.ts:107), calendar entries (team.ts:146) and waiting items (team.ts:208) also filter on teamIds. Gated parts (teamGrid attendance/src/records.ts:333, probation, periods, leave calendar) return null or empty. Login A gets an empty team. |
| `home.organisation` | Q | (a) | `loadOrganisation` `packages/modules/home/src/organisation.ts:64` | `packages/modules/people/src/joiners.ts:137` | FIXED ON BATCH A (was (c)). Joiners are answered only to a colleague: someone with a current employment, or holding people.celebrations.read (isColleague, people joiners.ts:35-50). Before the fix it returned the full name, job title, department and joining date of everyone who joined this month to any active staff login. Still returned to a login with no role: up to 8 published vacancies (slug, title, department, location), the same openings the public careers page lists; the existing test checks they are only those. Holidays, policies and headcount are null for such a login |
| `home.nav` | Q | (b) | `navigationFor` `packages/modules/home/src/access.ts:45` | `packages/core/src/approvals/queries.ts:54` | Own: approval count from inboxCounts (queries.ts:116), the caller's own person lookup (access.ts:26) and the reporting-line flag. Returns entry ids and link ids only, no permission keys. |
| `home.inbox.list` | Q | (b) | `inboxView` `packages/modules/home/src/inbox.ts:61` | `packages/core/src/approvals/queries.ts:54` | Own inbox via listInbox (inbox.ts:66). makerName and delegatedBy are names of users on the caller's own items (inbox.ts:79-82, 94-95); summaries of those requests (inbox.ts:83). |
| `home.inbox.bulkApprove` | M | (b) | `bulkApprove` `packages/modules/home/src/bulk.ts:19` | `packages/modules/home/src/bulk.ts:32` | Only ids in the caller's own inbox (bulk.ts:25-28) and of bulk-safe kinds; each is approved through approveRequest (engine.ts:1002), relationship test at engine.ts:905. |
| `home.inbox.detail` | Q | (b) | `requestDetailView` `packages/modules/home/src/detail.ts:45` | `packages/core/src/approvals/engine.ts:661` | Same relationship-only visibility as approvals.request.get. Returns steps, approver and actor names, trail and can-flags. Facts (home/src/facts.ts:86-94) come back unavailable or empty for Login A because the module's reads are scoped. |
| `home.inbox.mine` | Q | (b) | `mineView` `packages/modules/home/src/inbox.ts:123` | `packages/core/src/approvals/queries.ts:329` | Own requests only (listMyRequests). closedByHr (home/src/closed-by-hr.ts:10-28) returns ids only. |
| `home.delegations.list` | Q | (b) | `delegationsView` `packages/modules/home/src/inbox.ts:181` | `packages/core/src/approvals/delegations.ts:255` | Own delegations (listMyDelegations); counterpart names (inbox.ts:187-190) only for those rows. |
| `home.delegations.candidates` | Q | (a) | `delegateCandidates` `packages/modules/home/src/inbox.ts:223` | `packages/modules/home/src/inbox.ts:230` | FIXED ON BATCH A (was (c)). Answers nobody unless the caller is a colleague (isColleague, people joiners.ts:28-40). Before the fix it returned the user id and name of up to 20 active staff logins matching any typed text of 2 or more letters to any signed-in staff login. Since section 14 it also offers colleagues only (`colleaguesAmong`, inbox.ts:266-271) |

### `imports`: 5 procedures, 4 (a), 1 (d)

Router file: `apps/web/src/server/routers/imports.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `imports.specs` | Q | **(d)** | `listImportSpecs` `packages/core/src/excel/spec.ts:148` | none | no check: returns every registered spec (key, title, version, column key, header, type, required, note; router imports.ts:50-64); names no person; only core.departments is registered (departments.ts:21-22); canImport and canExport are booleans from hasPermission (imports.ts:62-63) and gate nothing |
| `imports.template` | M | (a) | `createTemplate` `packages/core/src/excel/run.ts:35` | `packages/core/src/excel/run.ts:40` | key is the spec's import permission (core.department.manage for core.departments, departments.ts:26) via assertCan (run.ts:30-32); dropdown lookups of department codes (departments.ts:59-64) run only after the check; no person rows |
| `imports.export` | M | (a) | `exportRecords` `packages/core/src/excel/run.ts:45` | `packages/core/src/excel/run.ts:50` | key core.department.read for core.departments (departments.ts:27); rows via s.list(departmentsResource) at departments.ts:196 (read scope); sensitive columns masked unless spec.permissions.reveal (run.ts:51), none declared; audited (54-59) |
| `imports.dryRun` | M | (a) | `dryRunImport` `packages/core/src/excel/run.ts:96` | `packages/core/src/excel/run.ts:102` | key core.department.manage for core.departments; writes nothing; returns row-level issues and annotated workbook from the uploaded file |
| `imports.commit` | M | (a) | `runImport` `packages/core/src/excel/run.ts:128` | `packages/core/src/excel/run.ts:151` | takes ctx.db and ctx.actor (imports.ts:104-106); the check sits inside withScope (150-151) before the advisory lock (154) and any write; key core.department.manage; writes departments, importRuns (167-181) and audit (182) only after it |

### `interviews`: 47 procedures, 45 (a), 2 (b)

Router file: `apps/web/src/server/routers/interviews.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `interviews.rounds.list` | Q | (a) | `listRounds` `packages/modules/recruitment/src/interviews/service.ts:144` | `packages/modules/recruitment/src/interviews/service.ts:150` | recruitment.interview.settings or recruitment.interview.read; NotFound with neither |
| `interviews.rounds.save` | M | (a) | `saveRound` `packages/modules/recruitment/src/interviews/service.ts:180` | `packages/modules/recruitment/src/interviews/service.ts:177` | recruitment.interview.settings via requireSettings (called at service.ts:185) |
| `interviews.rounds.setActive` | M | (a) | `setRoundActive` `packages/modules/recruitment/src/interviews/service.ts:251` | `packages/modules/recruitment/src/interviews/service.ts:177` | recruitment.interview.settings via requireSettings (called at service.ts:252) |
| `interviews.rounds.move` | M | (a) | `moveRound` `packages/modules/recruitment/src/interviews/service.ts:268` | `packages/modules/recruitment/src/interviews/service.ts:177` | recruitment.interview.settings via requireSettings (called at service.ts:269) |
| `interviews.templates.list` | Q | (a) | `listScorecardTemplates` `packages/modules/recruitment/src/scorecards/templates.ts:129` | `packages/modules/recruitment/src/scorecards/templates.ts:135` | recruitment.interview.settings or recruitment.interview.read; NotFound (templates.ts:138) with neither |
| `interviews.templates.save` | M | (a) | `saveScorecardTemplate` `packages/modules/recruitment/src/scorecards/templates.ts:243` | `packages/modules/recruitment/src/scorecards/templates.ts:111` | recruitment.interview.settings via requireSettings (called at templates.ts:248) |
| `interviews.templates.setActive` | M | (a) | `setScorecardTemplateActive` `packages/modules/recruitment/src/scorecards/templates.ts:345` | `packages/modules/recruitment/src/scorecards/templates.ts:111` | recruitment.interview.settings via requireSettings (called at templates.ts:346) |
| `interviews.scorecard.feedback` | Q | (a) | `getFeedback` `packages/modules/recruitment/src/scorecards/service.ts:320` | `packages/modules/recruitment/src/scorecards/service.ts:323` | recruitment.scorecard.read (service.ts:268-270, application scope) or participate plus panel seat (service.ts:278); with neither, no reads happen |
| `interviews.scorecard.saveDraft` | M | (a) | `saveScorecardDraft` `packages/modules/recruitment/src/scorecards/service.ts:97` | `packages/modules/recruitment/src/interviews/service.ts:712` | panel seat plus recruitment.interview.participate (interviews/service.ts:693) via ownSeat (scorecards/service.ts:87-92); login A hits 712 first |
| `interviews.scorecard.submit` | M | (a) | `submitScorecard` `packages/modules/recruitment/src/scorecards/service.ts:137` | `packages/modules/recruitment/src/interviews/service.ts:712` | as saveDraft, via ownSeat (scorecards/service.ts:144) |
| `interviews.scorecard.amend` | M | (b) | `amendScorecard` `packages/modules/recruitment/src/scorecards/service.ts:202` | `packages/modules/recruitment/src/scorecards/service.ts:214` | interview_scorecards.interviewerUserId = caller's user id; no permission key; login A has no own card so gets NotFound |
| `interviews.decision.list` | Q | (a) | `listDecisions` `packages/modules/recruitment/src/scorecards/decision.ts:96` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.scorecard.read via loadApplicationFor (decision.ts:100); returns rationale, proposer and decider names, evidence |
| `interviews.decision.propose` | M | (a) | `proposeDecision` `packages/modules/recruitment/src/scorecards/decision.ts:164` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.decision.propose via loadApplicationFor (decision.ts:177); requireStaff (168) is not a permission |
| `interviews.decision.withdraw` | M | (a) **E** | `withdrawDecision` `packages/modules/recruitment/src/scorecards/decision.ts:268` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.decision.propose via loadApplicationFor (decision.ts:275); decision row read by id at 270-273 first, not returned |
| `interviews.screening.list` | Q | (a) | `listScreeningQuestions` `packages/modules/recruitment/src/screening/service.ts:51` | `packages/modules/recruitment/src/screening/service.ts:56` | recruitment.interview.settings or recruitment.interview.read; NotFound (service.ts:57) with neither |
| `interviews.screening.save` | M | (a) | `saveScreeningQuestions` `packages/modules/recruitment/src/screening/service.ts:111` | `packages/modules/recruitment/src/screening/service.ts:115` | recruitment.interview.settings; nothing written before it |
| `interviews.screening.forApplication` | Q | (a) | `getApplicationScreening` `packages/modules/recruitment/src/screening/service.ts:244` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.application.read via loadApplicationFor (screening/service.ts:248) |
| `interviews.assessments.list` | Q | (a) | `listAssessments` `packages/modules/recruitment/src/screening/assessments.ts:65` | `packages/modules/recruitment/src/screening/assessments.ts:69` | recruitment.assessment.manage or recruitment.scorecard.read (assessments.ts:61-63), then loadApplicationFor (assessments.ts:73) |
| `interviews.assessments.send` | M | (a) | `sendAssessment` `packages/modules/recruitment/src/screening/assessments.ts:111` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.assessment.manage via loadApplicationFor (assessments.ts:119); requireStaff (115) is not a permission |
| `interviews.assessments.recordResult` | M | (a) **E** | `recordAssessmentResult` `packages/modules/recruitment/src/screening/assessments.ts:178` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.assessment.manage via loadApplicationFor (assessments.ts:192); row read at 186-190 first, not returned |
| `interviews.assessments.cancel` | M | (a) **E** | `cancelAssessment` `packages/modules/recruitment/src/screening/assessments.ts:233` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.assessment.manage via loadApplicationFor (assessments.ts:241); row read at 235-240 first |
| `interviews.assessments.fileUrl` | M | (a) **E** | `getAssessmentFileLink` `packages/modules/recruitment/src/screening/assessments.ts:253` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.assessment.manage via loadApplicationFor (assessments.ts:259) before requestDownload (260); row read at 254-257 first, not returned |
| `interviews.checks.settings.get` | Q | (a) | `getCheckSettings` `packages/modules/recruitment/src/checks/service.ts:96` | `packages/modules/recruitment/src/checks/service.ts:97` | recruitment.interview.settings; returns organisation default and per-opening reference counts and titles |
| `interviews.checks.settings.set` | M | (a) | `setReferencesRequired` `packages/modules/recruitment/src/checks/service.ts:130` | `packages/modules/recruitment/src/checks/service.ts:134` | recruitment.interview.settings; nothing written before it |
| `interviews.checks.references.list` | Q | (a) | `listReferences` `packages/modules/recruitment/src/checks/service.ts:194` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.check.read via loadApplicationFor (checks/service.ts:198); returns referee names, organisations, phones and e-mails (masked unless application.contact.read) |
| `interviews.checks.references.add` | M | (a) | `addReference` `packages/modules/recruitment/src/checks/service.ts:250` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.check.manage via loadApplicationFor (checks/service.ts:253); requireStaff (251) is not a permission |
| `interviews.checks.references.outcome` | M | (a) **E** | `recordReferenceOutcome` `packages/modules/recruitment/src/checks/service.ts:282` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.check.manage via loadApplicationFor (checks/service.ts:293); reference row read at 288-291 first, not returned |
| `interviews.checks.references.remove` | M | (a) **E** | `removeReference` `packages/modules/recruitment/src/checks/service.ts:312` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.check.manage via loadApplicationFor (checks/service.ts:319); row read at 314-317 first |
| `interviews.checks.background.list` | Q | (a) | `listBackgroundChecks` `packages/modules/recruitment/src/checks/service.ts:386` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.check.read via loadApplicationFor (checks/service.ts:390); returns consent state and check providers, results and status |
| `interviews.checks.background.consent` | M | (a) | `recordBackgroundConsent` `packages/modules/recruitment/src/checks/service.ts:428` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.check.manage via loadApplicationFor (checks/service.ts:434) |
| `interviews.checks.background.start` | M | (a) | `startBackgroundCheck` `packages/modules/recruitment/src/checks/service.ts:460` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.check.manage via loadApplicationFor (checks/service.ts:466) |
| `interviews.checks.background.update` | M | (a) **E** | `updateBackgroundCheck` `packages/modules/recruitment/src/checks/service.ts:516` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.check.manage via loadApplicationFor (checks/service.ts:530); check row read at 524-528 first, not returned |
| `interviews.checks.background.reportUrl` | M | (a) **E** | `getBackgroundReportLink` `packages/modules/recruitment/src/checks/service.ts:594` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.check.read via loadApplicationFor (checks/service.ts:600) before requestDownload (601); check row read at 595-598 first |
| `interviews.mine.list` | Q | (b) | `listMyInterviews` `packages/modules/recruitment/src/interviews/service.ts:606` | `packages/modules/recruitment/src/interviews/service.ts:623` | interview_panel.userId = caller (requireStaff, service.ts:613); no permission key; returns only interviews the caller sits on, with candidate name, co-panel names, scorecard counts |
| `interviews.mine.candidate` | Q | (a) | `getPanelCandidate` `packages/modules/recruitment/src/scorecards/service.ts:460` | `packages/modules/recruitment/src/interviews/service.ts:712` | panel seat plus recruitment.interview.participate (interviews/service.ts:693), or recruitment.interview.read scope (697); login A hits 712 first |
| `interviews.mine.resumeUrl` | M | (a) | `getPanelResumeLink` `packages/modules/recruitment/src/scorecards/service.ts:510` | `packages/modules/recruitment/src/interviews/service.ts:712` | same gate as mine.candidate via loadInterviewFor (scorecards/service.ts:511); link issued only after it (514) |
| `interviews.panelOptions` | Q | (a) | `listPanelOptions` `packages/modules/recruitment/src/interviews/service.ts:309` | `packages/modules/recruitment/src/interviews/service.ts:310` | recruitment.interview.manage; returns staff names holding participate (service.ts:312) |
| `interviews.schedulable` | Q | (a) | `listSchedulableApplications` `packages/modules/recruitment/src/interviews/service.ts:1587` | `packages/modules/recruitment/src/interviews/service.ts:1591` | recruitment.interview.manage; returns candidate names, application numbers, openings |
| `interviews.conflicts` | Q | (a) | `previewConflicts` `packages/modules/recruitment/src/interviews/service.ts:448` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.interview.manage via loadApplicationFor (interviews/service.ts:454); requireStaff (452) is not a permission; personName returned only after this |
| `interviews.list` | Q | (a) | `listInterviews` `packages/modules/recruitment/src/interviews/service.ts:578` | `packages/modules/recruitment/src/interviews/service.ts:583` | recruitment.interview.read (scope via s.where) |
| `interviews.get` | Q | (a) | `getInterview` `packages/modules/recruitment/src/interviews/service.ts:730` | `packages/modules/recruitment/src/interviews/service.ts:712` | recruitment.interview.read (hr, service.ts:696-697) or panel seat plus participate (693); login A hits 712 first; row read by id at 675-679 but not returned |
| `interviews.forApplication` | Q | (a) | `listApplicationInterviews` `packages/modules/recruitment/src/interviews/service.ts:1564` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.interview.read via loadApplicationFor (service.ts:1568) |
| `interviews.schedule` | M | (a) | `scheduleInterview` `packages/modules/recruitment/src/interviews/service.ts:890` | `packages/modules/recruitment/src/interviews/shared.ts:58` | recruitment.interview.manage via loadApplicationFor (service.ts:897); requireStaff (894) is not a permission |
| `interviews.reschedule` | M | (a) | `rescheduleInterview` `packages/modules/recruitment/src/interviews/service.ts:1046` | `packages/modules/recruitment/src/interviews/service.ts:712` | write needs manage via lockInterview (service.ts:1053, gate at 1036 `if (!manage) throw new AccessDeniedError();`); login A hits 712 first |
| `interviews.cancel` | M | (a) | `cancelInterview` `packages/modules/recruitment/src/interviews/service.ts:1192` | `packages/modules/recruitment/src/interviews/service.ts:712` | as reschedule via lockInterview (service.ts:1198; gate 1036) |
| `interviews.noShow` | M | (a) | `markNoShow (simpleChange)` `packages/modules/recruitment/src/interviews/service.ts:1272` | `packages/modules/recruitment/src/interviews/service.ts:712` | as reschedule via simpleChange (service.ts:1247) and lockInterview (service.ts:1254; gate 1036) |
| `interviews.complete` | M | (a) | `completeInterview (simpleChange)` `packages/modules/recruitment/src/interviews/service.ts:1275` | `packages/modules/recruitment/src/interviews/service.ts:712` | as noShow (service.ts:1247, 1254; gate 1036) |

### `joining`: 46 procedures, 35 (a), 11 (b)

Router file: `apps/web/src/server/routers/joining.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `joining.me.welcome` | Q | (b) | `getWelcome` `packages/modules/joining/src/welcome.ts:82` | `packages/modules/joining/src/joiner.ts:57` | Own joining only via joinerAccess (joiner.ts:50 throws NotFound when no people row has userId = caller). Returns own welcome incl. manager/team/buddy names and work emails of own seat (welcome.ts:104-157). Logins A and B: NotFound. |
| `joining.me.welcomeOpen` | Q | (b) | `welcomeIsOpenFor` `packages/modules/joining/src/welcome.ts:68` | `packages/modules/joining/src/joiner.ts:57` | Returns boolean only. joinerAccess NotFound/AccessDenied caught and returned as false (welcome.ts:73). Logins A and B: false. |
| `joining.me.completeTask` | M | (b) | `completeMyTask` `packages/modules/joining/src/welcome.ts:194` | `packages/modules/joining/src/welcome.ts:203` | Task must be in caller's own joining (joiner.ts:57 via joinerAccess) and ownerKind 'joiner' (welcome.ts:204). Logins A and B: NotFound at joiner.ts:50. |
| `joining.me.policies` | Q | (b) | `listMyAcknowledgements` `packages/modules/joining/src/policies.ts:347` | `packages/modules/joining/src/policies.ts:358` | Own acknowledgements only (personId from joinerAccess). Logins A and B: NotFound at joiner.ts:50. |
| `joining.me.openPolicy` | M | (b) | `openAcknowledgement` `packages/modules/joining/src/policies.ts:434` | `packages/modules/joining/src/policies.ts:396` | myAck (policies.ts:388-400) filters on own personId; then download link for the policy version document or own signed copy (policies.ts:441-459). |
| `joining.me.prepareUndertaking` | M | (b) | `prepareUndertaking` `packages/modules/joining/src/policies.ts:472` | `packages/modules/joining/src/policies.ts:396` | Own acknowledgement only via myAck; writes disclosure and renderRequestedBy on own row (policies.ts:487-494). |
| `joining.me.signPolicy` | M | (b) | `signAcknowledgement` `packages/modules/joining/src/policies.ts:519` | `packages/modules/joining/src/policies.ts:396` | Own acknowledgement only via myAck (policies.ts:528). Signer is the session user. |
| `joining.me.signReport` | M | (b) | `signJoiningReport` `packages/modules/joining/src/report.ts:284` | `packages/modules/joining/src/joiner.ts:57` | Own joining via joinerAccess (report.ts:291); report row then by own joiningId (report.ts:296). Logins A and B: NotFound. |
| `joining.me.reportLink` | M | (b) | `joiningReportLink` `packages/modules/joining/src/report.ts:347` | `packages/modules/joining/src/joiner.ts:57` | Router passes {} so staff branch (report.ts:353-357) is unreachable; own joining via joinerAccess (report.ts:361). Returns link to own report document. |
| `joining.task.mine` | Q | (b) | `listMyTasks` `packages/modules/joining/src/tasks.ts:207` | `packages/modules/joining/src/tasks.ts:216` | Filter on assigneeUserId = caller, OR unassigned role-owned tasks for roles the caller holds (tasks.ts:217-219). Returns joiner name, joining date and position title for those tasks (tasks.ts:245-254). Logins A and B hold no role: assigned tasks only (none). |
| `joining.task.complete` | M | (a) | `completeTask (via taskAccess)` `packages/modules/joining/src/tasks.ts:333` | `packages/modules/joining/src/tasks.ts:279` | Owner branch (tasks.ts:278, assigneeUserId) and role branch (tasks.ts:287-290) are own/role-relation; HR branch needs joining.record.manage (tasks.ts:279-280). Row read via system session before any check (tasks.ts:269-275) but not returned; no-grant login gets NotFound (tasks.ts:292). |
| `joining.task.notNeeded` | M | (a) | `markTaskNotNeeded (via taskAccess)` `packages/modules/joining/src/tasks.ts:344` | `packages/modules/joining/src/tasks.ts:279` | Same as task.complete (close at tasks.ts:301 writes only after taskAccess). |
| `joining.task.reassign` | M | (a) | `reassignTask (via taskAccess)` `packages/modules/joining/src/tasks.ts:356` | `packages/modules/joining/src/tasks.ts:362` | Only how==='hr' passes, which needs joining.record.manage (tasks.ts:279-285). Write at tasks.ts:376-379 comes after. |
| `joining.task.assignable` | Q | (a) | `listAssignableStaff` `packages/modules/joining/src/tasks.ts:407` | `packages/modules/joining/src/tasks.ts:411` | Key joining.record.manage. Returns staff id and name (tasks.ts:412-418) only after check. |
| `joining.task.refresh` | M | (a) | `refreshTasks` `packages/modules/joining/src/tasks.ts:422` | `packages/modules/joining/src/tasks.ts:427` | Key joining.record.manage; s.where scope at tasks.ts:428. |
| `joining.report.record` | M | (a) | `recordJoiningReport` `packages/modules/joining/src/report.ts:159` | `packages/modules/joining/src/context.ts:147` | Via staffJoining (report.ts:165); key joining.record.manage. |
| `joining.report.confirm` | M | (a) | `confirmJoiningReport` `packages/modules/joining/src/report.ts:331` | `packages/modules/joining/src/context.ts:147` | Via staffJoining (report.ts:332); key joining.record.manage. |
| `joining.report.link` | M | (a) | `joiningReportLink` `packages/modules/joining/src/report.ts:347` | `packages/modules/joining/src/report.ts:356` | Staff branch with joiningId needs joining.record.read (report.ts:359 via staffJoining). Other branch is own-only via joinerAccess (report.ts:361; joiner.ts:57). Logins A and B: NotFound (joiner.ts:50). |
| `joining.conversion.prepare` | M | (a) | `prepareConversion` `packages/modules/joining/src/conversion.ts:381` | `packages/modules/joining/src/context.ts:147` | Via staffJoining (conversion.ts:386); key joining.record.manage. Writes conversion row and approval request. |
| `joining.conversion.withdraw` | M | (a) | `withdrawConversion` `packages/modules/joining/src/conversion.ts:449` | `packages/modules/joining/src/context.ts:147` | Via staffJoining (conversion.ts:450); key joining.record.manage. |
| `joining.policy.tracker` | Q | (a) | `policyTracker` `packages/modules/joining/src/policies.ts:652` | `packages/modules/joining/src/policies.ts:657` | Key joining.policy.read; s.where at policies.ts:658. Returns person names and acknowledgement rows after the check (policies.ts:672-690). |
| `joining.policy.library` | Q | (a) | `listLibrary` `packages/modules/joining/src/policies.ts:757` | `packages/modules/joining/src/policies.ts:762` | Passes with joining.policy.read OR joining.policy.manage (policies.ts:761-765). Returns policy titles and asked/signed counts (policies.ts:772-790). |
| `joining.policy.save` | M | (a) | `savePolicy` `packages/modules/joining/src/settings.ts:291` | `packages/modules/joining/src/settings.ts:293` | Key joining.policy.manage; writes policy row. |
| `joining.policy.request` | M | (a) | `requestAcknowledgement` `packages/modules/joining/src/policies.ts:176` | `packages/modules/joining/src/policies.ts:181` | Key joining.policy.manage; placementOf (policies.ts:208) only after check. |
| `joining.policy.status` | Q | (a) | `acknowledgementStatus` `packages/modules/joining/src/policies.ts:717` | `packages/modules/joining/src/policies.ts:722` | Key joining.policy.read; counts only. |
| `joining.policy.requestUpload` | M | (a) | `requestPolicyUpload` `packages/modules/joining/src/policies.ts:824` | `packages/modules/joining/src/policies.ts:830` | Key joining.policy.manage; upload link only after check. |
| `joining.policy.completeUpload` | M | (a) | `completePolicyUpload` `packages/modules/joining/src/policies.ts:864` | `packages/modules/joining/src/policies.ts:870` | Key joining.policy.manage; then addPolicyVersion (policies.ts:897, same key). |
| `joining.policy.addTemplateVersion` | M | (a) | `addPolicyVersion` `packages/modules/joining/src/policies.ts:886` | `packages/modules/joining/src/policies.ts:897` | Key joining.policy.manage; inserts version row. |
| `joining.probation.tracker` | Q | (a) | `probationTracker` `packages/modules/joining/src/probation.ts:154` | `packages/modules/joining/src/probation.ts:164` | Key joining.probation.read; currentPeriods only after check (probation.ts:167). |
| `joining.probation.record` | Q | (a) | `getProbationRecord` `packages/modules/joining/src/probation.ts:309` | `packages/modules/joining/src/probation.ts:314` | Key joining.probation.read; returns periods, reviews and letters after check (probation.ts:315-334). |
| `joining.probation.review` | M | (a) | `recordProbationReview` `packages/modules/joining/src/probation.ts:435` | `packages/modules/joining/src/probation.ts:441` | Key joining.probation.review; s.where scope at probation.ts:445. |
| `joining.probation.withdrawReview` | M | (b) | `withdrawProbationReview` `packages/modules/joining/src/probation.ts:551` | `packages/modules/joining/src/probation.ts:557` | Review read via system session before check (probation.ts:553-556) but returned only if the caller recorded it (recordedBy). Otherwise NotFound. No permission check in this function. |
| `joining.probation.letterLink` | M | (a) **E** | `letterLink` `packages/modules/joining/src/probation.ts:740` | `packages/modules/joining/src/probation.ts:758` | Own letter (probation.ts:756: letter's person userId = caller) skips the check; otherwise key joining.probation.read gates the link (probation.ts:758-766). Letter row read via system session before check (probation.ts:747-755) but not returned. Minor existence oracle: NotFound at probation.ts:751 when letter has no document. |
| `joining.settings.get` | Q | (a) | `readConfiguration` `packages/modules/joining/src/settings.ts:393` | `packages/modules/joining/src/settings.ts:395` | Key joining.settings.manage. Returns role keys and names, department names, templates and plans (settings.ts:398-408) only after check. |
| `joining.settings.update` | M | (a) | `updateSettings` `packages/modules/joining/src/settings.ts:62` | `packages/modules/joining/src/settings.ts:64` | Key joining.settings.manage; writes settings row. |
| `joining.settings.saveTaskTemplate` | M | (a) | `saveTaskTemplate` `packages/modules/joining/src/settings.ts:156` | `packages/modules/joining/src/settings.ts:158` | Key joining.settings.manage; writes template. |
| `joining.settings.retireTaskTemplate` | M | (a) | `retireTaskTemplate` `packages/modules/joining/src/settings.ts:216` | `packages/modules/joining/src/settings.ts:221` | Key joining.settings.manage; writes template. |
| `joining.settings.savePlan` | M | (a) | `savePlanTemplate` `packages/modules/joining/src/settings.ts:242` | `packages/modules/joining/src/settings.ts:244` | Key joining.settings.manage; writes plan template. |
| `joining.list` | Q | (a) | `listJoiners` `packages/modules/joining/src/joinings.ts:189` | `packages/modules/joining/src/joinings.ts:194` | Key joining.record.read; s.where at joinings.ts:196; returns joiner names and task/onboarding counts after check. |
| `joining.get` | Q | (a) | `getJoiningView` `packages/modules/joining/src/view.ts:63` | `packages/modules/joining/src/context.ts:147` | Via staffJoining (view.ts:64); key joining.record.read. |
| `joining.postpone` | M | (a) | `postponeJoining` `packages/modules/joining/src/joinings.ts:281` | `packages/modules/joining/src/context.ts:147` | Via staffJoining (joinings.ts:286); key joining.record.manage. |
| `joining.didNotJoin` | M | (a) | `markDidNotJoin` `packages/modules/joining/src/joinings.ts:360` | `packages/modules/joining/src/context.ts:147` | Via staffJoining (joinings.ts:365); key joining.record.manage. |
| `joining.arrangements` | M | (a) | `setArrangements` `packages/modules/joining/src/welcome.ts:237` | `packages/modules/joining/src/context.ts:147` | Via staffJoining (welcome.ts:242); key joining.record.manage. |
| `joining.links` | Q | (a) | `joiningLinksFor` `packages/modules/joining/src/joinings.ts:536` | `packages/modules/joining/src/joinings.ts:539` | joiningId returned only under joining.record.read (joinings.ts:540-545); probationEmploymentId only under joining.probation.read (joinings.ts:548-555); else nulls. |
| `joining.buddyOptions` | Q | (a) | `listBuddyOptions (via buddyAccess)` `packages/modules/joining/src/joinings.ts:405` | `packages/modules/joining/src/joinings.ts:441` | Colleague names returned only after buddyAccess (joinings.ts:432-457): HR under joining.record.manage (441-447) or the joiner's seat manager (joinings.ts:455). Joining row read via system session before any check (joinings.ts:435-440), not returned. No-grant login: NotFound (joinings.ts:456). |
| `joining.assignBuddy` | M | (a) | `assignBuddy (via buddyAccess)` `packages/modules/joining/src/joinings.ts:463` | `packages/modules/joining/src/joinings.ts:441` | Same gate as joining.buddyOptions; writes buddy and open buddy tasks (joinings.ts:488-502) only after buddyAccess. |

### `me`: 1 procedure, 1 (b)

Router file: `apps/web/src/server/routers/me.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `me.get` | Q | (b) | `(router body)` `apps/web/src/server/routers/me.ts:5` | `apps/web/src/server/routers/me.ts:6` | returns the caller's own user id, organisation, type and grants from ctx.actor; reads no table |

### `movements`: 12 procedures, 7 (a), 5 (b)

Router file: `apps/web/src/server/routers/movements.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `movements.list` | Q | (a) | `listMovements` `packages/modules/movements/src/read.ts:66` | `packages/modules/movements/src/read.ts:70` | Permission movements.move.read via s.where (access/scope.ts:135); without it AccessDenied before any row is read. With it: name, before and after seats, pay-revision flag for every move in scope (read.ts:75-85). |
| `movements.get` | Q | (b) | `getMovement` `packages/modules/movements/src/read.ts:105` | `packages/modules/movements/src/read.ts:141` | Relationship only: own person by people.userId (read.ts:113) for scheduled or applied moves; the creator (row.createdBy); the assigned approver (read.ts:135, approver_id). Creator or approver gets subject personName (read.ts:46), before and after seats (only manager redacted, movements/src/visibility.ts:35-36), reason, proposer and approver names. The movements.move.read alternative (read.ts:115-116) is not reached. Others get NotFound. |
| `movements.mine` | Q | (b) | `myMovements` `packages/modules/movements/src/read.ts:90` | `packages/modules/movements/src/read.ts:100` | Own: person found by people.userId (read.ts:96); own scheduled or applied moves only, payRevision null (read.ts:61). |
| `movements.people` | Q | (a) | `movableePeople` `packages/modules/movements/src/propose.ts:380` | `packages/modules/movements/src/propose.ts:381` | Permission movements.move.propose, checked first; then per-person s.allows scope (propose.ts:395). Returns name and title of matching active staff with a current employment (propose.ts:401). |
| `movements.options` | Q | (a) | `movementOptions` `packages/modules/movements/src/propose.ts:407` | `packages/modules/movements/src/propose.ts:48` | Reached through requireProposable (propose.ts:47), called at propose.ts:413 before any person, seat or lookup list is read (only the org date is read first, propose.ts:411). Without the permission it throws; departments, designations, locations, seats and team people are never reached. |
| `movements.propose` | M | (a) | `proposeMovement` `packages/modules/movements/src/propose.ts:84` | `packages/modules/movements/src/propose.ts:48` | requireUser (propose.ts:91) checks only a staff id; requireProposable (propose.ts:92) then applies the permission. The move and approval are written only after this check. |
| `movements.resubmit` | M | (b) | `resubmitMovement` `packages/modules/movements/src/propose.ts:188` | `packages/modules/movements/src/propose.ts:195` | Creator only (createdBy). No permission check; the row is read with the trusted session (propose.ts:189-194) first, but only NotFound comes back. The approval resubmit goes through resubmitRequest (engine.ts:757-766, maker check). A former proposer who lost movements.move.propose can still resubmit own sent-back or failed moves. |
| `movements.cancel` | M | (a) | `cancelMovement` `packages/modules/movements/src/propose.ts:272` | `packages/modules/movements/src/propose.ts:286` | Permission movements.move.cancel via s.where (access/scope.ts:135) inside the select's where; without a grant it throws before the row is read or the status is set (propose.ts:295-298). |
| `movements.letter` | M | (b) | `movementLetterLink` `packages/modules/movements/src/letters.ts:193` | `packages/modules/movements/src/letters.ts:190` | Subject only: myLetter (letters.ts:180-191) matches the letter's person user id to the caller. Returns a signing download link for the caller's own letter (letters.ts:198-201). Others get NotFound. |
| `movements.sign` | M | (b) | `signMovementLetter` `packages/modules/movements/src/letters.ts:204` | `packages/modules/movements/src/letters.ts:190` | Subject only via myLetter. Signs the caller's own ready letter (signDocument, letters.ts:218), marks it acknowledged and moves the document to the person (letters.ts:231-241). |
| `movements.payRevisions.pending` | Q | (a) | `pendingPayRevisions` `packages/modules/movements/src/read.ts:232` | `packages/modules/movements/src/read.ts:233` | Permission movements.pay_marker.read; without it AccessDenied. With it: pending pay-revision markers with person id and name, employment id, kind and effective date (read.ts:234-248). |
| `movements.payRevisions.handled` | M | (a) | `markPayRevisionHandled` `packages/modules/movements/src/read.ts:251` | `packages/modules/movements/src/read.ts:265` | Permission movements.pay_marker.manage inside the select's where (read.ts:260-267). requireUser (read.ts:256) and the reference length check (read.ts:258-259) run first and touch no data. The status change (read.ts:272-275) comes after the check. |

### `notifications`: 6 procedures, 6 (b)

Router file: `apps/web/src/server/routers/notifications.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `notifications.list` | Q | (b) | `listNotifications` `packages/core/src/notifications/service.ts:176` | `packages/core/src/notifications/service.ts:190` | own-only: mine() (172-173) filters notifications.userId = actor.userId; requireUser (167-170) only proves a user id exists, it is not a permission check |
| `notifications.unreadCount` | Q | (b) | `unreadNotificationCount` `packages/core/src/notifications/service.ts:199` | `packages/core/src/notifications/service.ts:204` | own-only, column notifications.userId via mine(); count of the caller's unread rows |
| `notifications.markRead` | M | (b) | `markNotificationsRead` `packages/core/src/notifications/service.ts:209` | `packages/core/src/notifications/service.ts:218` | own-only, column notifications.userId; ids of other users match nothing (comment 208); changes readAt only |
| `notifications.markAllRead` | M | (b) | `markAllNotificationsRead` `packages/core/src/notifications/service.ts:223` | `packages/core/src/notifications/service.ts:228` | own-only, column notifications.userId; sets readAt on the caller's unread rows |
| `notifications.preferences.get` | Q | (b) | `getNotificationPreferences` `packages/core/src/notifications/service.ts:241` | `packages/core/src/notifications/service.ts:249` | own-only, column notificationPreferences.userId; returns every declared event and channel (config: eventKey, channel, mandatory) with the caller's own enabled flag (252-267) |
| `notifications.preferences.set` | M | (b) | `setNotificationPreference` `packages/core/src/notifications/service.ts:271` | `packages/core/src/notifications/service.ts:275` | own-only: upsert keyed on that userId (283-300, column userId at 287); mandatory channels cannot be switched off (280-282); audited (301) |

### `offboarding`: 36 procedures, 34 (a), 2 (b)

Router file: `apps/web/src/server/routers/offboarding.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `offboarding.mine.get` | Q | (a) | `myExit` `packages/modules/offboarding/src/read.ts:743` | `packages/modules/offboarding/src/read.ts:745` | Key offboarding.exit.own. Then own person only (myPersonId, people.user_id). |
| `offboarding.mine.resign` | M | (a) | `resign` `packages/modules/offboarding/src/cases.ts:370` | `packages/modules/offboarding/src/cases.ts:376` | Key offboarding.exit.own. Then raises a case for the caller's own person only (cases.ts:377). |
| `offboarding.mine.withdraw` | M | (a) | `withdrawExit` `packages/modules/offboarding/src/cases.ts:622` | `packages/modules/offboarding/src/cases.ts:655` | FIXED HERE (was (c), yes/no only). Same service as offboarding.withdraw |
| `offboarding.mine.interview` | Q | (a) | `interviewFor` `packages/modules/offboarding/src/interview.ts:76` | `packages/modules/offboarding/src/interview.ts:82` | Own branch (own = myPersonId, interview.ts:79) ungated. Others need interview.read or record (interview.ts:83), else NotFound (interview.ts:84). |
| `offboarding.mine.answer` | M | (a) **E** | `submitInterview` `packages/modules/offboarding/src/interview.ts:124` | `packages/modules/offboarding/src/interview.ts:136` | Own branch needs offboarding.exit.own and shownToPerson (interview.ts:134). A login with no person hits 136 (offboarding.interview.record). |
| `offboarding.mine.letter` | M | (a) **E** | `letterLink` `packages/modules/offboarding/src/letters.ts:386` | `packages/modules/offboarding/src/letters.ts:401` | Returns a download URL (letters.ts:403). Own branch: signed letters only (letters.ts:398-399). Named signer (letters.ts:400, exit_letters.signer_user_id) skips permission. Others need offboarding.letter.issue. |
| `offboarding.list` | Q | (a) | `listExits` `packages/modules/offboarding/src/read.ts:139` | `packages/modules/offboarding/src/read.ts:145` | Keys offboarding.case.read or offboarding.resignation.review. requireUser (read.ts:143) is not a check. |
| `offboarding.get` | Q | (a) | `openExit` `packages/modules/offboarding/src/read.ts:369` | `packages/modules/offboarding/src/read.ts:70` | Gate is levelOf, then covers (read.ts:90). Self returns null (read.ts:89). getExit throws NotFound (read.ts:428). caseRow (load.ts:109) reads before the check but nothing is returned. |
| `offboarding.noticeChoices` | Q | (a) | `noticeChoices` `packages/modules/offboarding/src/notice-choices.ts:49` | `packages/modules/offboarding/src/notice-choices.ts:54` | Returns allowed release kinds and in-lieu state only, no names. Keys offboarding.case.raise or offboarding.case.approve. |
| `offboarding.forPerson` | Q | (a) | `exitOfPerson` `packages/modules/offboarding/src/read.ts:876` | `packages/modules/offboarding/src/read.ts:888` | accessTo (packages/modules/people/src/scope.ts:150-186) grants per people.profile.read / basic.read. Self branch is own only and returns the own exit summary (read.ts:904-918). Login A gets NotFound. |
| `offboarding.options` | Q | (a) | `exitOptions` `packages/modules/offboarding/src/read.ts:1117` | `packages/modules/offboarding/src/read.ts:1122` | Key offboarding.case.raise. Then returns personName and title (read.ts:1134-1135) after s.allows (read.ts:1125). |
| `offboarding.candidates` | Q | (a) | `exitCandidates` `packages/modules/offboarding/src/read.ts:922` | `packages/modules/offboarding/src/read.ts:927` | Key offboarding.case.raise. The name search (read.ts:930-937, trusted SQL on people.full_name) runs only after it. |
| `offboarding.raise` | M | (a) | `raiseExit` `packages/modules/offboarding/src/cases.ts:468` | `packages/modules/offboarding/src/cases.ts:474` | Key offboarding.case.raise. s.allows scope at cases.ts:481 before any write. |
| `offboarding.decide` | M | (a) | `decideExit` `packages/modules/offboarding/src/cases.ts:743` | `packages/modules/offboarding/src/cases.ts:777` | FIXED HERE (was (c), yes/no only). decideExit now answers not-found, before looking at the case's stage, to anyone with nothing to do with the case: not its raiser, not its person, no right over exit cases (offboarding.case.raise, .approve or .read) and not someone its approval request is shown to (tiedTo, cases.ts:576-593). Before the fix the stage was tested first: a case not awaiting approval answered errors.offboarding.notPending, one awaiting approval answered errors.offboarding.notApprover (with a last day) and a missing id not-found, so any signed-in staff login learned whether an exit case id existed and was awaiting approval. Deciding itself is still the approval engine's: only the assigned approver |
| `offboarding.resubmit` | M | (b) | `resubmitExit` `packages/modules/offboarding/src/cases.ts:596` | `packages/modules/offboarding/src/cases.ts:607` | Own only: exit_cases.raised_by (raiserOf, cases.ts:568). No permission check anywhere in the path; only the raiser acts. |
| `offboarding.withdraw` | M | (a) | `withdrawExit` `packages/modules/offboarding/src/cases.ts:622` | `packages/modules/offboarding/src/cases.ts:655` | FIXED HERE (was (c), yes/no only). withdrawExit now answers not-found first to anyone with nothing to do with the case (tiedTo, cases.ts:576-593). Before the fix a case that was set aside answered access-denied and every other case not-found, so any signed-in staff login learned whether an exit case id was one that was set aside. Unchanged for people tied to the case: a set-aside case needs offboarding.case.raise in scope (cases.ts:657); otherwise only its raiser withdraws it (cases.ts:673) |
| `offboarding.resume` | M | (a) **E** | `resumeExit` `packages/modules/offboarding/src/cases.ts:272` | `packages/modules/offboarding/src/cases.ts:279` | Gate cases.ts:755 (can, then s.allows). Before it only a lock read of the case (cases.ts:278), nothing returned. |
| `offboarding.close` | M | (a) | `closeSentBack` `packages/modules/offboarding/src/cases.ts:710` | `packages/modules/offboarding/src/cases.ts:715` | Key offboarding.case.raise. requireInScope again at cases.ts:717 before any write. |
| `offboarding.dismiss` | M | (a) | `dismissProposal` `packages/modules/offboarding/src/cases.ts:680` | `packages/modules/offboarding/src/cases.ts:685` | Key offboarding.case.raise. requireInScope at cases.ts:687 before the write. |
| `offboarding.change.request` | M | (a) **E** | `requestChange` `packages/modules/offboarding/src/changes.ts:77` | `packages/modules/offboarding/src/changes.ts:74` | Check is in mayAsk (changes.ts:67-75). Own branch needs offboarding.exit.own (changes.ts:70). Case lock read (changes.ts:83) precedes it, not returned. |
| `offboarding.change.withdraw` | M | (b) | `withdrawChange` `packages/modules/offboarding/src/changes.ts:164` | `packages/modules/offboarding/src/changes.ts:170` | Own only: exit_case_changes.requested_by. No permission check; only the requester's change can be withdrawn. |
| `offboarding.change.caseOf` | Q | (a) **E** | `caseOfChange` `packages/modules/offboarding/src/changes.ts:362` | `packages/modules/offboarding/src/changes.ts:371` | Returns only caseId. Requester branch (changes.ts:370, requested_by) ungated; others need offboarding.case.read. NotFound (changes.ts:368) vs AccessDenied reveals a change id's existence. |
| `offboarding.clearance.queue` | Q | (a) | `clearanceQueue` `packages/modules/offboarding/src/clearance.ts:147` | `packages/modules/offboarding/src/clearance.ts:150` | mine = CLEARANCE_PERMISSIONS the caller holds (clearance.ts:149). Returns person names and items only for those; maySignOff (clearance.ts:175) per row. |
| `offboarding.clearance.signOff` | M | (a) | `signOffItem` `packages/modules/offboarding/src/clearance.ts:81` | `packages/modules/offboarding/src/clearance.ts:87` | Per item, maySignOff (clearance.ts:107) adds the item permission and not-self. Item reads (clearance.ts:92-103) come after the check. |
| `offboarding.clearance.assets` | M | (a) | `openExitAssetClearance` `packages/modules/offboarding/src/asset-clearance.ts:13` | `packages/modules/offboarding/src/asset-clearance.ts:18` | Key assets.recovery.prepare. Then levelOf must be full (asset-clearance.ts:20). Opens asset clearance for the person. |
| `offboarding.clearance.override` | M | (a) | `overrideClearance` `packages/modules/offboarding/src/clearance.ts:191` | `packages/modules/offboarding/src/clearance.ts:196` | Key offboarding.clearance.override. Then s.allows scope (clearance.ts:198). |
| `offboarding.restoreAccess` | M | (a) **E** | `restoreAccessAfterReinstatement` `packages/modules/offboarding/src/reinstate.ts:82` | `packages/modules/offboarding/src/reinstate.ts:91` | Before it only the reason length check (reinstate.ts:87-89) and a lock read; nothing returned. |
| `offboarding.clearTypedExit` | M | (a) | `clearTypedExitDate` `packages/modules/offboarding/src/typed-exit.ts:20` | `packages/modules/offboarding/src/typed-exit.ts:25` | Key people.employment.manage (literal string). Clears a typed exit date on the latest employment. |
| `offboarding.settlement.open` | M | (a) **E** | `reopenSettlementFor` `packages/modules/offboarding/src/settle.ts:14` | `packages/modules/offboarding/src/settle.ts:17` | Case lock read (settle.ts:16) precedes, not returned. Opens a settlement after the check. |
| `offboarding.letters.signatories` | Q | (a) **E** | `signatories` `packages/modules/offboarding/src/letters.ts:81` | `packages/modules/offboarding/src/letters.ts:86` | Returns names (users.name via raw SQL, letters.ts:89-101) of signers, only after the check. Case read at letters.ts:85 precedes it: NotFound vs AccessDenied reveals case existence only. |
| `offboarding.letters.prepare` | M | (a) **E** | `prepareLetters` `packages/modules/offboarding/src/letters.ts:121` | `packages/modules/offboarding/src/letters.ts:128` | Case lock read (letters.ts:127) precedes, not returned. Letters are written only after the check. |
| `offboarding.letters.sign` | M | (a) | `signLetter` `packages/modules/offboarding/src/letters.ts:328` | `packages/modules/offboarding/src/letters.ts:340` | First hit for a no-grant login: the named signer (exit_letters.signer_user_id). Permission offboarding.letter.sign is also required (letters.ts:345) before signing. |
| `offboarding.letters.link` | M | (a) **E** | `letterLink` `packages/modules/offboarding/src/letters.ts:386` | `packages/modules/offboarding/src/letters.ts:401` | Same as mine.letter: returns a download URL (letters.ts:403) for the letter's document. |
| `offboarding.interview.get` | Q | (a) | `interviewFor` `packages/modules/offboarding/src/interview.ts:76` | `packages/modules/offboarding/src/interview.ts:82` | Same as mine.interview: own branch ungated; others need interview.read or record, else NotFound (interview.ts:84). |
| `offboarding.interview.record` | M | (a) **E** | `submitInterview` `packages/modules/offboarding/src/interview.ts:124` | `packages/modules/offboarding/src/interview.ts:136` | Same as mine.answer: own branch needs offboarding.exit.own (interview.ts:134). |
| `offboarding.rehire` | M | (a) **E** | `setRehire` `packages/modules/offboarding/src/interview.ts:178` | `packages/modules/offboarding/src/interview.ts:182` | Case lock read (interview.ts:181) precedes, not returned. Gate is cases.ts:755. Writes rehire fields only after the check. |

### `offers`: 22 procedures, 22 (a)

Router file: `apps/web/src/server/routers/offers.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `offers.draft.workspace` | Q | (a) | `getWorkspace` `packages/modules/offers/src/proposals.ts:176` | `packages/modules/offers/src/proposals.ts:177` | key offers.offer.read; then loadApplication, seat, settings, structure (candidate name, budget, pay structure) only after the check |
| `offers.draft.load` | M | (a) | `loadDraft` `packages/modules/offers/src/proposals.ts:613` | `packages/modules/offers/src/proposals.ts:618` | key offers.offer.manage (requireStaff at 617 is not a check); draft proposal read and audited after the check |
| `offers.draft.evaluate` | M | (a) | `evaluateDraft` `packages/modules/offers/src/proposals.ts:331` | `packages/modules/offers/src/proposals.ts:337` | key offers.offer.manage; computes pay figures; peer comparison only if hasPermission compensation.pay.read (proposals.ts:341) |
| `offers.draft.preview` | M | (a) | `previewOfferLetter` `packages/modules/offers/src/letter.ts:327` | `packages/modules/offers/src/letter.ts:333` | key offers.offer.manage; returns letter HTML with amounts to manage holders only |
| `offers.draft.save` | M | (a) | `saveProposal` `packages/modules/offers/src/proposals.ts:415` | `packages/modules/offers/src/proposals.ts:421` | key offers.offer.manage; writes proposal and audit after the check |
| `offers.draft.submit` | M | (a) | `submitProposal` `packages/modules/offers/src/proposals.ts:664` | `packages/modules/offers/src/proposals.ts:669` | key offers.offer.manage; changes offer state and writes audit after the check |
| `offers.appointment.issue` | M | (a) | `issueAppointmentLetter` `packages/modules/offers/src/appointment.ts:33` | `packages/modules/offers/src/appointment.ts:38` | key offers.appointment.issue; inserts appointment letter after the check |
| `offers.appointment.list` | Q | (a) | `listAppointmentLetters` `packages/modules/offers/src/appointment.ts:84` | `packages/modules/offers/src/appointment.ts:88` | key offers.offer.read; returns status, issueDate, hasDocument of one offer's letters |
| `offers.appointment.link` | M | (a) | `getAppointmentLetterLink` `packages/modules/offers/src/appointment.ts:106` | `packages/modules/offers/src/appointment.ts:112` | key offers.appointment.issue (requireStaff at 111 is not a check); returns short-lived PDF URL, audited |
| `offers.settings.get` | Q | (a) | `readOfferSettings` `packages/modules/offers/src/settings.ts:16` | `packages/modules/offers/src/settings.ts:17` | key offers.offer.read; returns offer settings (getSettings) only after the check |
| `offers.settings.update` | M | (a) | `updateOfferSettings` `packages/modules/offers/src/settings.ts:22` | `packages/modules/offers/src/settings.ts:24` | key offers.settings.manage (requireStaff at 23 is not a check); writes settings and audit |
| `offers.list` | Q | (a) | `listOffers` `packages/modules/offers/src/views.ts:505` | `packages/modules/offers/src/views.ts:509` | key offers.offer.read, then s.where(offersResource) at views.ts:510; candidate name returned; annualPay and currentPay masked to PAY_MASK (views.ts:557) |
| `offers.forApplication` | Q | (a) | `getOfferForApplication` `packages/modules/offers/src/views.ts:418` | `packages/modules/offers/src/views.ts:422` | key offers.offer.read; view built only after the check; pay masked (views.ts:350-351), no amounts |
| `offers.byId` | Q | (a) | `getOfferById` `packages/modules/offers/src/views.ts:413` | `packages/modules/offers/src/views.ts:414` | key offers.offer.read; view built only after the check; pay masked (views.ts:350-351), no amounts |
| `offers.states` | Q | (a) | `offerStatesFor` `packages/modules/offers/src/views.ts:563` | `packages/modules/offers/src/views.ts:567` | key offers.offer.read; returns {} without it; with it, offer id and state per application (no amounts) |
| `offers.reveal` | M | (a) | `revealOffer` `packages/modules/offers/src/views.ts:450` | `packages/modules/offers/src/views.ts:456` | pay gate: offers.offer.read at 456, then canActOn(revealPermission('salary')) at views.ts:458 (hasPermission plus s.allows on the offer row); returns decrypted annual, monthly, current pay and breakdown, audited first |
| `offers.takeBack` | M | (a) | `takeBackProposal` `packages/modules/offers/src/approval.ts:282` | `packages/modules/offers/src/approval.ts:284` | key offers.offer.manage; withdraws the pending approval request after the check |
| `offers.send` | M | (a) | `sendOffer` `packages/modules/offers/src/send.ts:83` | `packages/modules/offers/src/send.ts:89` | key offers.offer.manage; creates signing request, changes state, messages candidate after the check |
| `offers.shareLink` | M | (a) | `getShareLink` `packages/modules/offers/src/send.ts:185` | `packages/modules/offers/src/send.ts:187` | key offers.offer.manage (requireStaff at 186 is not a check); returns candidate portal link, logged |
| `offers.letterLink` | M | (a) | `getLetterLink` `packages/modules/offers/src/send.ts:198` | `packages/modules/offers/src/send.ts:205` | file gate: offers.offer.read at 205, then at 209 manage OR salary reveal must hold, else NotFound; returns PDF URL for a version, audited |
| `offers.requeueLetter` | M | (a) | `requeueLetter` `packages/modules/offers/src/letter.ts:598` | `packages/modules/offers/src/letter.ts:600` | key offers.offer.manage; requeues letter generation after the check |
| `offers.withdraw` | M | (a) | `withdrawOffer` `packages/modules/offers/src/approval.ts:310` | `packages/modules/offers/src/approval.ts:316` | key offers.offer.manage; changes offer state and writes audit after the check |

### `onboarding`: 29 procedures, 29 (a)

Router file: `apps/web/src/server/routers/onboarding.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `onboarding.assisted.save` | M | (a) | `assistedSave` `packages/modules/onboarding/src/desk.ts:480` | `packages/modules/onboarding/src/context.ts:168` | onboarding.case.manage via manage() (desk.ts:477-478) into staffAccess; requireStaff at context.ts:167 runs first, then the check; no read before it |
| `onboarding.assisted.submit` | M | (a) | `assistedSubmit` `packages/modules/onboarding/src/desk.ts:487` | `packages/modules/onboarding/src/context.ts:168` | onboarding.case.manage via manage() (desk.ts:488) |
| `onboarding.assisted.uploadType` | Q | (a) | `assistedUploadType` `packages/modules/onboarding/src/desk.ts:540` | `packages/modules/onboarding/src/context.ts:168` | onboarding.case.manage via manage(s, caseId, false) (desk.ts:541) |
| `onboarding.assisted.requestUpload` | M | (a) | `assistedRequestUpload` `packages/modules/onboarding/src/desk.ts:504` | `packages/modules/onboarding/src/context.ts:168` | onboarding.case.manage via manage() (desk.ts:511); upload intent filed to the case's candidate |
| `onboarding.assisted.completeUpload` | M | (a) | `assistedCompleteUpload` `packages/modules/onboarding/src/desk.ts:514` | `packages/modules/onboarding/src/context.ts:168` | onboarding.case.manage via manage() (desk.ts:521) |
| `onboarding.assisted.toFollow` | M | (a) | `assistedToFollow` `packages/modules/onboarding/src/desk.ts:527` | `packages/modules/onboarding/src/context.ts:168` | onboarding.case.manage via manage() (desk.ts:528) |
| `onboarding.assisted.prepareForm` | M | (a) | `assistedPrepareForm` `packages/modules/onboarding/src/desk.ts:531` | `packages/modules/onboarding/src/context.ts:168` | onboarding.case.manage via manage() (desk.ts:532) |
| `onboarding.assisted.recordPaperForm` | M | (a) | `assistedRecordPaperForm` `packages/modules/onboarding/src/desk.ts:535` | `packages/modules/onboarding/src/context.ts:168` | onboarding.case.manage via manage() (desk.ts:536); forms-service.ts:219 also requires access.via to be hr |
| `onboarding.settings.get` | Q | (a) | `readConfiguration` `packages/modules/onboarding/src/settings.ts:535` | `packages/modules/onboarding/src/settings.ts:537` | onboarding.case.read; returns settings, checklist, wordings, tax heads, insurance rules (no person data) |
| `onboarding.settings.update` | M | (a) | `updateSettings` `packages/modules/onboarding/src/settings.ts:61` | `packages/modules/onboarding/src/settings.ts:63` | onboarding.settings.manage; check precedes the update at settings.ts:68 |
| `onboarding.settings.saveChecklistItem` | M | (a) | `saveChecklistItem` `packages/modules/onboarding/src/settings.ts:174` | `packages/modules/onboarding/src/settings.ts:176` | onboarding.settings.manage; check precedes any read or write |
| `onboarding.settings.retireChecklistItem` | M | (a) | `retireChecklistItem` `packages/modules/onboarding/src/settings.ts:257` | `packages/modules/onboarding/src/settings.ts:262` | onboarding.settings.manage |
| `onboarding.settings.addWording` | M | (a) | `addWording` `packages/modules/onboarding/src/settings.ts:338` | `packages/modules/onboarding/src/settings.ts:340` | onboarding.settings.manage |
| `onboarding.settings.saveTaxHead` | M | (a) | `saveTaxHead` `packages/modules/onboarding/src/settings.ts:434` | `packages/modules/onboarding/src/settings.ts:436` | onboarding.settings.manage |
| `onboarding.settings.saveInsuranceRule` | M | (a) | `saveInsuranceRule` `packages/modules/onboarding/src/settings.ts:487` | `packages/modules/onboarding/src/settings.ts:492` | onboarding.settings.manage |
| `onboarding.list` | Q | (a) | `listCases` `packages/modules/onboarding/src/cases.ts:459` | `packages/modules/onboarding/src/cases.ts:464` | onboarding.case.read; list then filtered by s.where at cases.ts:465 |
| `onboarding.case` | Q | (a) | `getCaseView` `packages/modules/onboarding/src/desk.ts:146` | `packages/modules/onboarding/src/context.ts:168` | onboarding.case.read via staffAccess (desk.ts:147); returns names, personId, events after the check |
| `onboarding.item` | Q | (a) | `getItemDetail` `packages/modules/onboarding/src/desk.ts:314` | `packages/modules/onboarding/src/context.ts:168` | onboarding.case.read via staffAccess (desk.ts:319); file list only with onboarding.document.read (desk.ts:321, 327) |
| `onboarding.decide` | M | (a) | `decideItem` `packages/modules/onboarding/src/desk.ts:361` | `packages/modules/onboarding/src/context.ts:168` | onboarding.item.verify via staffAccess (desk.ts:367); maker cannot accept at desk.ts:370 |
| `onboarding.originalSeen` | M | (a) | `markOriginalSeen` `packages/modules/onboarding/src/desk.ts:400` | `packages/modules/onboarding/src/context.ts:168` | onboarding.item.verify via staffAccess (desk.ts:401) |
| `onboarding.reopen` | M | (a) | `reopen` `packages/modules/onboarding/src/desk.ts:412` | `packages/modules/onboarding/src/context.ts:168` | onboarding.case.manage via staffAccess (desk.ts:417) |
| `onboarding.documentLink` | M | (a) | `deskDocumentLink` `packages/modules/onboarding/src/desk.ts:549` | `packages/modules/onboarding/src/context.ts:168` | onboarding.document.read via staffAccess (desk.ts:556); itemDocumentLink files.ts:234 needs an item-document link row; URL minted with access.writer |
| `onboarding.formLink` | M | (a) | `deskFormLink` `packages/modules/onboarding/src/desk.ts:565` | `packages/modules/onboarding/src/context.ts:168` | onboarding.document.read via staffAccess (desk.ts:571); formLink forms-service.ts:272 needs the case's latest form |
| `onboarding.formPreview` | M | (a) | `previewCaseForm` `packages/modules/onboarding/src/desk.ts:544` | `packages/modules/onboarding/src/context.ts:168` | onboarding.case.read only (desk.ts:545), not document.read; renders the form from candidate data via previewForm (forms-service.ts:125) |
| `onboarding.reveal` | M | (a) | `revealSealed` `packages/modules/onboarding/src/desk.ts:581` | `packages/modules/onboarding/src/context.ts:168` | onboarding.item.verify via staffAccess (desk.ts:586); then needs a sensitive.*.reveal grant (desk.ts:589-590); record must belong to the case's person (desk.ts:593-605) |
| `onboarding.forApplication` | Q | (a) | `caseIdForApplication` `packages/modules/onboarding/src/cases.ts:572` | `packages/modules/onboarding/src/cases.ts:576` | onboarding.case.read; returns only the case id, scoped by s.where at cases.ts:577 |
| `onboarding.start` | M | (a) | `startCase` `packages/modules/onboarding/src/cases.ts:591` | `packages/modules/onboarding/src/cases.ts:593` | onboarding.case.manage; application scope at cases.ts:594 |
| `onboarding.refreshChecklist` | M | (a) | `refreshChecklist` `packages/modules/onboarding/src/cases.ts:610` | `packages/modules/onboarding/src/context.ts:168` | onboarding.case.manage via staffAccess (cases.ts:614) |
| `onboarding.cancel` | M | (a) | `cancelCase` `packages/modules/onboarding/src/cases.ts:626` | `packages/modules/onboarding/src/context.ts:168` | onboarding.case.manage via staffAccess (cases.ts:627) |

### `payrollRun`: 1 procedure, 1 (a)

Router file: `apps/web/src/server/routers/payroll-run.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `payrollRun.stages.sendBack` | M | (a) | `sendBackRun` `packages/modules/payroll-run/src/stages.ts:323` | `packages/modules/payroll-run/src/stages.ts:328` | payroll.run.verify, .approve or .lock, else AccessDeniedError (line 332) |

### `people`: 29 procedures, 28 (a), 1 (b)

Router file: `apps/web/src/server/routers/people.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `people.mine` | Q | (b) | `inline router body` `apps/web/src/server/routers/people.ts:69` | `apps/web/src/server/routers/people.ts:73` | own only: returns the caller's personId (null without a person); filter column people.userId |
| `people.directory.list` | Q | (a) | `listDirectory` `packages/modules/people/src/directory.ts:71` | `packages/modules/people/src/directory.ts:48` | keys people.profile.read / people.profile.basic.read; no grant gives sql false (directory.ts:64), zero rows; phone via org.person.contact.read |
| `people.directory.names` | Q | (a) | `peopleNames` `packages/modules/people/src/directory.ts:175` | `packages/modules/people/src/directory.ts:48` | keys people.profile.read / people.profile.basic.read via visibility() (directory.ts:184); empty for A and B |
| `people.directory.search` | Q | (a) | `searchPeople (via listDirectory)` `packages/modules/people/src/directory.ts:144` | `packages/modules/people/src/directory.ts:48` | keys people.profile.read / people.profile.basic.read via listDirectory (directory.ts:155); empty for A and B |
| `people.profile.get` | Q | (a) | `readProfile` `packages/modules/people/src/profile.ts:84` | `packages/modules/people/src/profile.ts:85` | people.profile.basic.read or people.profile.read; no grant gives NotFound (scope.ts:214); full record needs people.profile.read |
| `people.profile.updateDetails` | M | (a) | `updateDetails` `packages/modules/people/src/profile.ts:176` | `packages/modules/people/src/profile.ts:177` | people.profile.manage at full level (requireManage profile.ts:154-156; requireFullPerson scope.ts:224-229) |
| `people.profile.setAddress` | M | (a) | `setAddress` `packages/modules/people/src/profile.ts:225` | `packages/modules/people/src/profile.ts:226` | people.profile.manage at full level (profile.ts:156) |
| `people.profile.saveNomination` | M | (a) | `saveNomination` `packages/modules/people/src/profile.ts:288` | `packages/modules/people/src/profile.ts:289` | people.profile.manage at full level (profile.ts:156) |
| `people.profile.saveRow` | M | (a) | `saveListRow` `packages/modules/people/src/profile.ts:349` | `packages/modules/people/src/profile.ts:355` | people.profile.manage at full level (profile.ts:156) |
| `people.profile.removeRow` | M | (a) | `removeListRow` `packages/modules/people/src/profile.ts:392` | `packages/modules/people/src/profile.ts:398` | people.profile.manage at full level (profile.ts:156) |
| `people.profile.completeness` | Q | (a) | `personCompleteness` `packages/modules/people/src/completeness.ts:140` | `packages/modules/people/src/completeness.ts:144` | people.profile.read at full level (scope.ts:229 NotFound) |
| `people.profile.timeline` | Q | (a) | `careerTimeline` `packages/modules/people/src/timeline.ts:214` | `packages/modules/people/src/timeline.ts:215` | people.profile.read (timeline.ts:216 AccessDenied for basic); no grant gives NotFound |
| `people.profile.activity` | Q | (a) | `personActivity` `packages/modules/people/src/activity.ts:44` | `packages/modules/people/src/activity.ts:49` | people.activity.read (activity.ts:50); no grant gives NotFound |
| `people.job.update` | M | (a) | `latestEmploymentId (raw read, no check)` `packages/modules/people/src/employment.ts:44` | `packages/modules/people/src/employment.ts:66` | FIXED HERE (was (c), yes/no only). people.employment.manage over the person, decided before the employment is looked up (manageableEmploymentId, employment.ts:62-70). Before the fix the router looked the employment up first: a person id with no employment answered { ok: true } as if saved, one with an employment answered not-found, so any signed-in staff login learned whether a person id had an employment record |
| `people.job.issueCode` | M | (a) | `latestEmploymentId (raw read, no check)` `packages/modules/people/src/employment.ts:44` | `packages/modules/people/src/employment.ts:66` | FIXED HERE (was (c), yes/no only). Same check first (manageableEmploymentId). Before the fix a person id with no employment answered errors.people.noEmployment and one with an employment answered not-found |
| `people.job.issueMissingCodes` | M | (a) | `issueMissingEmployeeCodes` `packages/modules/people/src/employment.ts:258` | `packages/modules/people/src/employment.ts:259` | people.employment.manage; personCondition throws AccessDenied (scope.ts:42) with no grant |
| `people.identifiers.list` | Q | (a) | `listIdentifiers` `packages/modules/people/src/sealed.ts:195` | `packages/modules/people/src/sealed.ts:199` | people.profile.read at full level, then people.identifier.read (sealed.ts:191 requireIdentifierAccess) |
| `people.identifiers.propose` | M | (a) | `proposeIdentifier` `packages/modules/people/src/sealed.ts:270` | `packages/modules/people/src/sealed.ts:275` | people.identifier.manage (sealed.ts:276 AccessDenied) |
| `people.identifiers.reveal` | M | (a) | `revealIdentifier (via reveal)` `packages/modules/people/src/sealed.ts:570` | `packages/modules/people/src/sealed.ts:544` | sensitive.<kind>.reveal plus people.identifier.read (scope.ts:142-146, sealed.ts:545, 588); raw read of the sealed value at sealed.ts:576-586 precedes the check, |
| `people.bank.list` | Q | (a) | `listBankAccounts` `packages/modules/people/src/sealed.ts:411` | `packages/modules/people/src/sealed.ts:412` | people.bank.read (sealed.ts:413) |
| `people.bank.propose` | M | (a) | `proposeBankAccount` `packages/modules/people/src/sealed.ts:437` | `packages/modules/people/src/sealed.ts:442` | people.bank.manage (sealed.ts:443) |
| `people.bank.reveal` | M | (a) | `revealBankAccount (via reveal)` `packages/modules/people/src/sealed.ts:594` | `packages/modules/people/src/sealed.ts:544` | sensitive.bank_account.reveal plus people.bank.read (sealed.ts:612); raw read at sealed.ts:600-610 precedes the check, |
| `people.documents.types` | Q | (a) | `personDocumentTypes` `packages/modules/people/src/documents.ts:101` | `packages/modules/people/src/documents.ts:105` | people.profile.read at full level (documents.ts:105); document type config returned only after check |
| `people.documents.list` | Q | (a) | `listPersonDocuments` `packages/modules/people/src/documents.ts:126` | `packages/modules/people/src/documents.ts:130` | people.profile.read at full level (documents.ts:130); core listDocuments runs after the check |
| `people.documents.detail` | M | (a) | `personDocumentDetail (via ownedDocument)` `packages/modules/people/src/documents.ts:243` | `packages/modules/people/src/documents.ts:244` | full level (documents.ts:227) and document owner = person (documents.ts:236 ownerEntityId) |
| `people.documents.requestUpload` | M | (a) | `requestPersonUpload` `packages/modules/people/src/documents.ts:160` | `packages/modules/people/src/documents.ts:166` | full level (documents.ts:83) and people.profile.manage or self (documents.ts:84) |
| `people.documents.completeUpload` | M | (a) | `completePersonUpload` `packages/modules/people/src/documents.ts:196` | `packages/modules/people/src/documents.ts:202` | full level and people.profile.manage or self (documents.ts:83-84) |
| `people.documents.download` | M | (a) | `personDocumentDownload (via ownedDocument)` `packages/modules/people/src/documents.ts:249` | `packages/modules/people/src/documents.ts:256` | full level and document owner = person (documents.ts:227, 236); core requestDownload only after the check |
| `people.documents.recordConsent` | M | (a) | `recordPersonConsent` `packages/modules/people/src/documents.ts:261` | `packages/modules/people/src/documents.ts:266` | full level and people.profile.manage or self (documents.ts:83-84) |

### `periodClose`: 5 procedures, 5 (a)

Router file: `apps/web/src/server/routers/period-close.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `periodClose.periods.recent` | Q | (a) | `recentPeriods` `packages/modules/period-close/src/verification.ts:76` | `packages/modules/period-close/src/verification.ts:82` | period.verify.team, period.verify.line, period.period.read or period.overtime.read, else AccessDeniedError (line 87) |
| `periodClose.team.days` | Q | (a) | `personDays` `packages/modules/period-close/src/verification.ts:522` | `packages/modules/period-close/src/verification.ts:534` | period.verify.team / .line / .behalf or period.period.read, else AccessDeniedError (line 539); then assertCanSee for the person |
| `periodClose.team.signOff` | M | (a) | `signOff` `packages/modules/period-close/src/verification.ts:611` | `packages/modules/period-close/src/verification.ts:630` | a login with no person record never takes the manager branch (me is null), so it needs period.verify.behalf |
| `periodClose.team.sendBack` | M | (a) | `sendBack` `packages/modules/period-close/src/verification.ts:749` | `packages/modules/period-close/src/verification.ts:757` | period.verify.team / .line / .behalf or period.period.read, else AccessDeniedError (line 762) |
| `periodClose.line.get` | Q | (a) | `lineOverview` `packages/modules/period-close/src/verification.ts:430` | `packages/modules/period-close/src/verification.ts:435` | period.verify.line or period.period.read |

### `pipeline`: 43 procedures, 43 (a)

Router file: `apps/web/src/server/routers/pipeline.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `pipeline.board.get` | Q | (a) | `getBoard` `packages/modules/recruitment/src/pipeline/service.ts:103` | `packages/modules/recruitment/src/pipeline/service.ts:109` | s.get runs list then where(read) which calls requireGrants (packages/core/src/access/scope.ts:207, 135); ensureOpeningStages and backfill run after the check |
| `pipeline.board.move` | M | (a) | `moveApplication` `packages/modules/recruitment/src/pipeline/service.ts:285` | `packages/modules/recruitment/src/pipeline/service.ts:292` | key recruitment.pipeline.manage; zod parse at 290 is validation only |
| `pipeline.bulk.move` | M | (a) | `bulkMove` `packages/modules/recruitment/src/pipeline/service.ts:487` | `packages/modules/recruitment/src/pipeline/service.ts:490` | key recruitment.pipeline.manage; refused as a whole before any item is touched |
| `pipeline.bulk.tag` | M | (a) | `bulkTag` `packages/modules/recruitment/src/candidates/service.ts:858` | `packages/modules/recruitment/src/candidates/service.ts:867` | key recruitment.candidate.manage; tag and candidate reads come after |
| `pipeline.bulk.message` | M | (a) | `bulkSendMessage` `packages/modules/recruitment/src/messages/service.ts:452` | `packages/modules/recruitment/src/messages/service.ts:454` | key recruitment.message.send; each item also re-checked in resolveRecipient (messages/service.ts:203) |
| `pipeline.bulk.export` | M | (a) | `exportApplications` `packages/modules/recruitment/src/exports.ts:100` | `packages/core/src/excel/run.ts:50` | key recruitment.application.export (exports.ts:31); exportRows scope at exports.ts:58 runs after; phone and email are masked unless recruitment.application.contact.read (exports.ts:32, 43-44) |
| `pipeline.settings.templates.list` | Q | (a) | `listPipelineTemplates` `packages/modules/recruitment/src/pipeline/service.ts:573` | `packages/modules/recruitment/src/pipeline/service.ts:579` | passes only with recruitment.pipeline.settings (578) or application.read; no-grant login throws before ensureDefaultTemplate |
| `pipeline.settings.templates.save` | M | (a) | `savePipelineTemplate` `packages/modules/recruitment/src/pipeline/service.ts:630` | `packages/modules/recruitment/src/pipeline/service.ts:558` | via requireSettings called at 635; key recruitment.pipeline.settings |
| `pipeline.settings.templates.setActive` | M | (a) | `setPipelineTemplateActive` `packages/modules/recruitment/src/pipeline/service.ts:730` | `packages/modules/recruitment/src/pipeline/service.ts:558` | via requireSettings at 731; key recruitment.pipeline.settings |
| `pipeline.settings.reasons.list` | Q | (a) | `listRejectionReasons` `packages/modules/recruitment/src/pipeline/service.ts:750` | `packages/modules/recruitment/src/pipeline/service.ts:754` | key recruitment.application.read; org reference list read only after |
| `pipeline.settings.reasons.save` | M | (a) | `saveRejectionReason` `packages/modules/recruitment/src/pipeline/service.ts:771` | `packages/modules/recruitment/src/pipeline/service.ts:558` | via requireSettings at 776; key recruitment.pipeline.settings |
| `pipeline.settings.reasons.setActive` | M | (a) | `setRejectionReasonActive` `packages/modules/recruitment/src/pipeline/service.ts:824` | `packages/modules/recruitment/src/pipeline/service.ts:558` | via requireSettings at 825; key recruitment.pipeline.settings |
| `pipeline.settings.tags.list` | Q | (a) | `listTags` `packages/modules/recruitment/src/candidates/service.ts:725` | `packages/modules/recruitment/src/candidates/service.ts:726` | key recruitment.application.read |
| `pipeline.settings.tags.save` | M | (a) | `saveTag` `packages/modules/recruitment/src/candidates/service.ts:745` | `packages/modules/recruitment/src/candidates/service.ts:746` | key recruitment.pipeline.settings |
| `pipeline.settings.tags.setActive` | M | (a) | `setTagActive` `packages/modules/recruitment/src/candidates/service.ts:792` | `packages/modules/recruitment/src/candidates/service.ts:793` | key recruitment.pipeline.settings |
| `pipeline.settings.statusMap.get` | Q | (a) | `getCandidateStatusMap` `packages/modules/recruitment/src/pipeline/service.ts:854` | `packages/modules/recruitment/src/pipeline/service.ts:558` | via requireSettings at 855; key recruitment.pipeline.settings |
| `pipeline.settings.statusMap.set` | M | (a) | `setCandidateStatusMap` `packages/modules/recruitment/src/pipeline/service.ts:861` | `packages/modules/recruitment/src/pipeline/service.ts:558` | via requireSettings at 865; key recruitment.pipeline.settings |
| `pipeline.settings.messageTemplates.list` | Q | (a) | `listMessageTemplates` `packages/modules/recruitment/src/messages/service.ts:76` | `packages/modules/recruitment/src/messages/service.ts:80` | key recruitment.application.read |
| `pipeline.settings.messageTemplates.save` | M | (a) | `saveMessageTemplate` `packages/modules/recruitment/src/messages/service.ts:113` | `packages/modules/recruitment/src/messages/service.ts:118` | key recruitment.pipeline.settings |
| `pipeline.settings.messageTemplates.setActive` | M | (a) | `setMessageTemplateActive` `packages/modules/recruitment/src/messages/service.ts:165` | `packages/modules/recruitment/src/messages/service.ts:166` | key recruitment.pipeline.settings |
| `pipeline.settings.organisation.get` | Q | (a) | `getExtractionSettings` `packages/modules/recruitment/src/extraction/service.ts:81` | `packages/modules/recruitment/src/extraction/service.ts:85` | key recruitment.application.read; returns settings plus canManage flag only after check |
| `pipeline.settings.organisation.update` | M | (a) | `updateRecruitmentSettings` `packages/modules/recruitment/src/extraction/service.ts:101` | `packages/modules/recruitment/src/extraction/service.ts:105` | key recruitment.settings.manage |
| `pipeline.candidates.list` | Q | (a) | `listCandidates` `packages/modules/recruitment/src/candidates/service.ts:270` | `packages/modules/recruitment/src/candidates/service.ts:276` | key recruitment.application.read; backfillPlacements write runs after |
| `pipeline.candidates.get` | Q | (a) **E** | `getCandidateRecord` `packages/modules/recruitment/src/candidates/service.ts:404` | `packages/modules/recruitment/src/candidates/service.ts:77` | via loadCandidate (service.ts:408, default key recruitment.application.read); loadCandidate reads the candidates row at 94-99 before this check, returns nothing, leaks only NotFound vs AccessDenied |
| `pipeline.candidates.timeline` | Q | (a) **E** | `getCandidateTimeline` `packages/modules/recruitment/src/candidates/service.ts:449` | `packages/modules/recruitment/src/candidates/service.ts:77` | via loadCandidate at 453 (recruitment.application.read); same pre-check existence read as candidates.get |
| `pipeline.candidates.mentionable` | Q | (a) **E** | `listMentionable` `packages/modules/recruitment/src/candidates/service.ts:630` | `packages/modules/recruitment/src/candidates/service.ts:77` | via loadCandidate at 631 (recruitment.application.read); staff names returned only after; same existence read |
| `pipeline.candidates.addNote` | M | (a) **E** | `addNote` `packages/modules/recruitment/src/candidates/service.ts:653` | `packages/modules/recruitment/src/candidates/service.ts:77` | via loadCandidate at 655 with recruitment.candidate.manage; same existence read |
| `pipeline.candidates.setTags` | M | (a) **E** | `setCandidateTags` `packages/modules/recruitment/src/candidates/service.ts:825` | `packages/modules/recruitment/src/candidates/service.ts:77` | via loadCandidate at 826 with recruitment.candidate.manage; same existence read |
| `pipeline.candidates.updateProfile` | M | (a) **E** | `updateCandidateProfile` `packages/modules/recruitment/src/candidates/service.ts:1097` | `packages/modules/recruitment/src/candidates/service.ts:77` | via loadCandidate at 1102 with recruitment.candidate.manage; profile write after; same existence read |
| `pipeline.candidates.withdrawConsent` | M | (a) **E** | `withdrawConsent` `packages/modules/recruitment/src/candidates/service.ts:1126` | `packages/modules/recruitment/src/candidates/service.ts:77` | via loadCandidate at 1127 with recruitment.candidate.manage; same existence read |
| `pipeline.candidates.duplicates.list` | Q | (a) | `listDuplicates` `packages/modules/recruitment/src/candidates/service.ts:905` | `packages/modules/recruitment/src/candidates/service.ts:906` | key recruitment.application.read; duplicate pairs read only after |
| `pipeline.candidates.duplicates.merge` | M | (a) | `mergeCandidates` `packages/modules/recruitment/src/candidates/service.ts:984` | `packages/modules/recruitment/src/candidates/service.ts:990` | key recruitment.candidate.manage; loadCandidate at 992-993 after |
| `pipeline.candidates.duplicates.dismiss` | M | (a) | `dismissDuplicate` `packages/modules/recruitment/src/candidates/service.ts:951` | `packages/modules/recruitment/src/candidates/service.ts:952` | key recruitment.candidate.manage; duplicate row read at 953 after |
| `pipeline.extraction.get` | Q | (a) | `getExtraction` `packages/modules/recruitment/src/extraction/service.ts:362` | `packages/modules/recruitment/src/extraction/service.ts:368` | key recruitment.application.read; extraction runs and decisions read after |
| `pipeline.extraction.request` | M | (a) | `requestExtraction` `packages/modules/recruitment/src/extraction/service.ts:177` | `packages/modules/recruitment/src/extraction/service.ts:183` | key recruitment.candidate.manage; row lock at 184-189 after |
| `pipeline.extraction.decide` | M | (a) **E** | `decideExtractionFields` `packages/modules/recruitment/src/extraction/service.ts:445` | `packages/modules/recruitment/src/extraction/service.ts:457` | key recruitment.candidate.manage; resumeExtractions row read and locked at 451-455 before this check, not returned; NotFound before check for a missing or non-done run |
| `pipeline.messages.preview` | M | (a) **E** | `previewMessage` `packages/modules/recruitment/src/messages/service.ts:346` | `packages/modules/recruitment/src/messages/service.ts:203` | via prepare (service.ts:314) then resolveRecipient (service.ts:327); key recruitment.message.send; candidateId branch uses loadCandidate at service.ts:233 (candidates/service.ts:77); template read at 316 is org config |
| `pipeline.messages.send` | M | (a) **E** | `sendMessage` `packages/modules/recruitment/src/messages/service.ts:376` | `packages/modules/recruitment/src/messages/service.ts:203` | via prepare and resolveRecipient as messages.preview; queue write only after |
| `pipeline.pool.search` | Q | (a) | `searchPool` `packages/modules/recruitment/src/pool/service.ts:89` | `packages/modules/recruitment/src/pool/service.ts:52` | via requirePool at line 93; key recruitment.pool.read |
| `pipeline.pool.views.list` | Q | (a) | `listPoolViews` `packages/modules/recruitment/src/pool/service.ts:188` | `packages/modules/recruitment/src/pool/service.ts:52` | via requirePool at 189; own-or-shared filter at 196 runs after |
| `pipeline.pool.views.save` | M | (a) | `savePoolView` `packages/modules/recruitment/src/pool/service.ts:212` | `packages/modules/recruitment/src/pool/service.ts:52` | via requirePool at 213 |
| `pipeline.pool.views.delete` | M | (a) | `deletePoolView` `packages/modules/recruitment/src/pool/service.ts:232` | `packages/modules/recruitment/src/pool/service.ts:52` | via requirePool at 233; delete also filtered on userId at 240 |
| `pipeline.pool.invite` | M | (a) | `inviteToApply` `packages/modules/recruitment/src/pool/service.ts:256` | `packages/modules/recruitment/src/pool/service.ts:52` | via requirePool at 260; recruitment.message.send also checked at pool/service.ts:261 before any read |

### `records`: 12 procedures, 6 (a), 6 (b)

Router file: `apps/web/src/server/routers/records.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `records.changes.mine` | Q | (b) | `myChangeRequests (via me)` `packages/modules/people/src/change-requests.ts:653` | `packages/modules/people/src/change-requests.ts:170` | own only: me() (change-requests.ts:166, 170) resolves the caller's person; filter personChangeRequests.personId = own person (change-requests.ts:655) |
| `records.changes.list` | Q | (a) | `listProfileChangeRequests` `packages/modules/people/src/change-requests.ts:659` | `packages/modules/people/src/change-requests.ts:663` | people.profile.manage (core access/scope.ts:120-122 AccessDenied) |
| `records.changes.get` | Q | (a) | `getChangeRequest (via access)` `packages/modules/people/src/change-requests.ts:709` | `packages/modules/people/src/change-requests.ts:710` | access() gate at change-requests.ts:705: own, or people.profile.manage in scope plus sealed read for identifier/bank sections, or approver assignment; by-id read via trusted session (676-682) returns nothing before the gate |
| `records.changes.request` | M | (b) | `requestMyChange (via me)` `packages/modules/people/src/change-requests.ts:340` | `packages/modules/people/src/change-requests.ts:170` | own only: me() at change-requests.ts:347 resolves the caller's person; writes are for person.id (change-requests.ts:361); login A gets NotFound |
| `records.changes.resubmit` | M | (b) | `resubmitMyChange (via me)` `packages/modules/people/src/change-requests.ts:514` | `packages/modules/people/src/change-requests.ts:521` | own only: me() at change-requests.ts:515; filter personChangeRequests.personId = own person |
| `records.changes.withdraw` | M | (b) | `withdrawMyChange (via me)` `packages/modules/people/src/change-requests.ts:571` | `packages/modules/people/src/change-requests.ts:578` | own only: me() at change-requests.ts:572; filter personChangeRequests.personId = own person |
| `records.changes.uploadRequest` | M | (a) | `requestChangeDocument (via access)` `packages/modules/people/src/change-requests.ts:756` | `packages/modules/people/src/change-requests.ts:762` | access() gate change-requests.ts:705 (same keys as changes.get); then own-only gate change-requests.ts:763; core requestUpload runs only after both |
| `records.changes.uploadComplete` | M | (a) | `completeChangeDocument (via access)` `packages/modules/people/src/change-requests.ts:781` | `packages/modules/people/src/change-requests.ts:787` | access() gate change-requests.ts:705; own-only gate at change-requests.ts:788 |
| `records.changes.download` | M | (a) | `changeDocumentLink (via getChangeRequest)` `packages/modules/people/src/change-requests.ts:801` | `packages/modules/people/src/change-requests.ts:807` | getChangeRequest -> access() gate change-requests.ts:705; then document must belong to the request (change-requests.ts:808); requestDownload uses DOC_GRANTS 'all' (change-requests.ts:809) |
| `records.celebrations.list` | Q | (a) | `celebrations` `packages/modules/people/src/celebrations.ts:32` | `packages/modules/people/src/celebrations.ts:36` | people.celebrations.read (scope.ts:42 AccessDenied with no grant); names, birthdays, anniversaries, joiners only after the check |
| `records.celebrations.preference` | Q | (b) | `myBirthdayPreference (via myPersonRow)` `packages/modules/people/src/celebrations.ts:98` | `packages/modules/people/src/celebrations.ts:93` | own only: returns the caller's own hideBirthday flag, or null with no person; filter people.userId (celebrations.ts:89 userType test is not a permission check) |
| `records.celebrations.setPreference` | M | (b) | `setMyBirthdayPreference (via myPersonRow)` `packages/modules/people/src/celebrations.ts:108` | `packages/modules/people/src/celebrations.ts:93` | own only: writes the caller's own preference row (keyed on own person id); login A gets NotFound (celebrations.ts:113), no write |

### `signing`: 8 procedures, 5 (a), 3 (b)

Router file: `apps/web/src/server/routers/signing.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `signing.create` | M | (a) | `createSigningRequest` `packages/core/src/esign/service.ts:81` | `packages/core/src/esign/service.ts:86` | key esign.request.create; then document read (loadReadable 99) and documents.document.upload via s.allows (102-106); signers must be active org users (124-138) |
| `signing.mine` | Q | (b) | `listMySigningTasks` `packages/core/src/esign/service.ts:222` | `packages/core/src/esign/service.ts:234` | own-only, column signingRequestSigners.userId (the caller's signer row); returns requests where the caller is a pending signer (title, documentId, expiresAt) and that signer row |
| `signing.get` | Q | (a) | `getSigningRequest` `packages/core/src/esign/service.ts:255` | `packages/core/src/esign/service.ts:268` | passes for signer (signerUserId, 266), creator (createdBy, 267) or key esign.request.read; else NotFound (269); on pass returns signer names (271-283), signatures, can-flags |
| `signing.download` | M | (a) | `requestSigningDownload` `packages/core/src/esign/service.ts:321` | `packages/core/src/esign/service.ts:268` | reached through getSigningRequest (326); then party check isParty (327-330): signer (signingRequestSigners.userId) or creator (signingRequests.createdBy); signed URL for the version to sign (331-346), audited (347) |
| `signing.sign` | M | (b) | `signDocument` `packages/core/src/esign/service.ts:376` | `packages/core/src/esign/service.ts:388` | own-only, column signingRequestSigners.userId; requires only an active user (383), no document permission; NotFound at 389 if not a signer; only the caller's signature is written (trusted session 366-369, after gates) |
| `signing.decline` | M | (b) | `declineSigning` `packages/core/src/esign/service.ts:620` | `packages/core/src/esign/service.ts:629` | own-only, column signingRequestSigners.userId; NotFound at 630 if not a signer; then caller's row declined, other waiting or pending signers cancelled, request declined (633-650), creator notified (664) |
| `signing.cancel` | M | (a) | `cancelSigningRequest` `packages/core/src/esign/service.ts:674` | `packages/core/src/esign/service.ts:682` | passes for creator (signingRequests.createdBy) or key esign.request.manage; else NotFound (683); lockRequest (681) row-locks first without changing it; then cancels signers and request (686-699) |
| `signing.verify` | M | (a) | `verifySignedDocument` `packages/core/src/esign/service.ts:787` | `packages/core/src/documents/service.ts:341` | via loadReadable (esign/service.ts:792): document must be readable (documents.document.read, sensitive rules); then hashes caller bytes or stored object; returns signer user ids and order (836-840) for that document's chain |

### `templates`: 9 procedures, 8 (a), 1 (b)

Router file: `apps/web/src/server/routers/templates.ts`.

| Procedure | | Class | Service function | Check or filter | Note |
| --- | --- | --- | --- | --- | --- |
| `templates.list` | Q | (a) | `listTemplates` `packages/core/src/templates/service.ts:316` | `packages/core/src/templates/service.ts:319` | key templates.template.read via s.list (scope.ts:207); returns template key, name, kind, description, document type key, published version number; no person data |
| `templates.get` | Q | (a) | `getTemplate` `packages/core/src/templates/service.ts:344` | `packages/core/src/templates/service.ts:348` | key templates.template.read via s.get; then returns all versions with bodyHtml, fields and options (349-359) |
| `templates.create` | M | (a) | `createTemplate` `packages/core/src/templates/service.ts:142` | `packages/core/src/templates/service.ts:148` | key templates.template.manage enforced inside s.create (scope.ts:259, allows returns false, throw AccessDenied); key validation before it (146-147) returns nothing |
| `templates.createDraft` | M | (a) | `createDraftVersion` `packages/core/src/templates/service.ts:200` | `packages/core/src/templates/service.ts:204` | first check is read via s.get; write check templates.template.manage via s.where at 205; version reads (206-215) and insert (221-235) come after both |
| `templates.saveDraft` | M | (a) | `saveDraft` `packages/core/src/templates/service.ts:246` | `packages/core/src/templates/service.ts:251` | key templates.template.manage; loadVersion (181-197) then updates the draft only (255-265) |
| `templates.submit` | M | (a) | `submitVersionForPublish` `packages/core/src/templates/service.ts:279` | `packages/core/src/templates/service.ts:283` | key templates.template.manage; moves version to pending_approval and submits to approval engine (291-304); creator is maker |
| `templates.preview` | M | (a) | `previewVersion` `packages/core/src/templates/service.ts:390` | `packages/core/src/templates/service.ts:191` | inside loadVersion (181): key templates.template.read; merges caller-supplied data into template HTML with sensitive fields masked (reveal false, 401); reads no person record |
| `templates.render.request` | M | (a) | `queueRender` `packages/core/src/templates/render-queue.ts:51` | `packages/core/src/templates/render-queue.ts:56` | key templates.document.generate (hasPermission, no scope); then owner resolver (61) must return the owner (person from it, 90); legal entity via s.get (64); merge data stored encrypted for the worker (77-87) |
| `templates.render.status` | Q | (b) | `getRenderStatus` `packages/core/src/templates/render-queue.ts:116` | `packages/core/src/templates/render-queue.ts:124` | own-only, column documentRenderRequests.requestedBy; returns status, resultDocumentId, letterNumber, errorCode of that request (128-133); others get NotFound (127) |

## 9. Procedures outside the 443

### 9.1 Candidate-only (28): refused to every staff login at the procedure

Each uses a local `candidateProcedure` that throws unless `userType` is `candidate` (`careers.ts`, `interviews.ts`, `offers.ts`, `onboarding.ts`, `pipeline.ts`, all under `apps/web/src/server/routers/`). A staff login, with or without a role, is refused before any service runs; the sweep checks that. What they return to a candidate was not part of this question and was not read.

`careers.me`, `careers.mine`, `careers.submit`, `interviews.screening.forApplicant`, `interviews.candidate.list`, `interviews.candidate.respond`, `offers.candidate.list`, `offers.candidate.get`, `offers.candidate.letter`, `offers.candidate.accept`, `offers.candidate.decline`, `offers.candidate.requestRevision`, `onboarding.candidate.case`, `onboarding.candidate.section`, `onboarding.candidate.taxAmounts`, `onboarding.candidate.save`, `onboarding.candidate.submit`, `onboarding.candidate.agreement`, `onboarding.candidate.document.get`, `onboarding.candidate.document.requestUpload`, `onboarding.candidate.document.completeUpload`, `onboarding.candidate.document.link`, `onboarding.candidate.document.toFollow`, `onboarding.candidate.form.prepare`, `onboarding.candidate.form.preview`, `onboarding.candidate.form.sign`, `onboarding.candidate.form.link`, `pipeline.mine`.

### 9.2 No sign-in at all (6)

`health` (database reachability only), `careers.list`, `careers.get` (published openings, the public careers page), `careers.consent` (the consent wording), and `access.invitation.check` and `access.invitation.accept` (the screen that takes an invitation's token: rate-limited, token only). None serves staff data to a signed-in login; the sweep does not call them.

### 9.3 Permission at the procedure (547)

508 procedures use `permissionProcedure(...)` (455 at the audit; company set-up added 14 and `documents.types.readPermissions`; batch B added 38: 11 in `go-live.ts`, 2 in `backup.ts`, 25 in `incentives.ts`) and 39 use a local wrapper that requires one of several permissions (`anyOf` in `expenses.ts`, `performance.ts`, `settlements.ts`, `travel.ts`, `helpdesk.ts` and `payroll-outputs.ts`; `demoPermission` in `demo.ts`; `accessReader` in `access.ts`). Each now records its permissions on the procedure, which is how the test knows it is guarded. Login A holds none of those permissions, so all of them refuse it at the door; the sweep checks that for every one. Login B holds `confidential.case.read`, which opens the 15 `helpdesk.confidential.matters.*` procedures that ask for it (section 5.2, item 9). Whether each service applies the right scope for a login that does hold its permission is a different question and was not looked at. By router file: `access` 11, `attendance` 24, `audit` 1, `compensation` 43, `demo` 3, `expenses` 36, `helpdesk` 39, `leave` 38, `loans` 9, `org-chart` 3, `org-structure` 28, `org` 7, `payroll-outputs` 33, `payroll-run` 39, `performance` 48, `period-close` 20, `rules` 26, `settlements` 36, `statutory` 28, `travel` 22.

## 10. The test and the rule

Both are in `apps/web/src/server/routers/role-less.int.test.ts` (the second block; batch A's block above it is unchanged), with two small supports: `ProcedureMeta` in `apps/web/src/server/trpc.ts` and the list `apps/web/src/server/routers/open-procedures.ts`.

**The rule (step 5).** `permissionProcedure` now records the permissions it asks for on the procedure (`meta.permissions`), through a new `anyPermissionProcedure(...)`; the eight local wrappers that ask for one of several permissions record theirs the same way (`anyOf` in expenses, performance, settlements, travel, helpdesk and payroll-outputs, `demoPermission`, `accessReader`). A procedure with no recorded permission is open, and every open procedure must have a line in `open-procedures.ts` saying which it is: `checked` (its service asks for a permission), `own` (only the caller's own records), `reference` (names nobody), `candidate` or `public`. The first test fails when an open procedure has no line, and when a line's procedure is gone or has gained a permission. So a new procedure written on `authedProcedure` cannot land without somebody writing down what guards it, and the second test then checks that what they wrote is true for a login with no role.

What the rule does not do: it does not read the service. A line saying `checked` for a service that checks nothing is caught only by what the sweep can see (below). It is a list beside the code, not a marker on each procedure; putting `.meta({ own: true })` on 443 procedures was not small.

**The sweep (step 3).** Nothing is written per procedure. For each of the 1,019 procedures that need a sign-in, the smallest input its own schema accepts is built from that schema (optional fields left out, unless a rule such as "either an existing seat or a new one" needs one), and it is called as Login A and as Login B (the real `external_member` role), on the test database described below:

- once with an identifier nobody has;
- again, where the input takes an identifier, with real ones: a real person and login in every person and login field, and in every other identifier field one real row of each kind of record the database holds (17 kinds, listed below). Both logins are offered every kind; until the review of `cd93f183` the external member was offered only the person outside the helpdesk router;
- where a real-row call is answered "bad input" and the input takes two records, once more with a second row of the kind in the second field;
- reads first for both logins, then mutations.

It fails when:

- a guarded procedure does anything but refuse at its door, or a candidate's procedure answers a staff login;
- any answer, or the message of any refusal, holds the name, e-mail address or phone number of any person, login or candidate, or one of the planted values (below);
- any answer holds the identifier of a record that is neither the caller's own nor one the call itself sent, or a count above zero;
- a mutation succeeds that is not classed `own`;
- a procedure fails with an internal error where it should refuse;
- no input its own schema accepts could be built for a procedure whose door is open to either login;
- a procedure outside the known 43 answers differently for a real and a made-up identifier;
- any table of the database changed, other than the caller's own notifications and notification preferences and the audit of these (a delegation was allowed here at the audit; since section 14 these two logins can make none, and a delegation naming either fails the test);
- a kind of record in the test's list has no row, or a value could not be planted.

**Planted values.** The checks on identifiers, names and counts would let a salary or the words of a complaint through, so the set-up puts invented values into real rows and every answer is searched for them: a person's name and a login's name (each word on its own, so a first name alone is caught), a date of birth, a PAN and a bank account number (sealed as the product seals them, in the rows offered for those tables; the masked form is looked for too), a yearly pay figure (sealed; looked for in paise and in rupees), a document's file name and title, and the words of a confidential complaint. The complaint is a matter raised through the helpdesk package by a colleague, with a committee neither login sits on; its id is offered to every procedure like any other record's, the external member included.

**What the test database holds.** The base seed and `seedHomeForTest`, one exit case raised by the test and that one confidential matter. That gives a row of 17 kinds of record: person, login, employment, position, job opening, requisition, joining policy, exit case, asset, approval request, document, document template, person identifier, person bank account, pay assignment, notification, confidential matter. The test fails if any of these has no row.

It holds **no row** of 43 other kinds that procedures read by id, because the seeds make none: candidates, applications, interviews, assessments, background checks, references, hiring decisions, resume extractions, candidate duplicates, talent pool views, offers, appointment letters, onboarding cases and items, joinings, joining tasks, letters, probation reviews and acknowledgements, exit letters, exit case changes and clearance items, asset holdings, hand-overs, clearances, clearance lines, reports and write-offs, delegations, access changes, signing requests, render requests, movements and their letters, person change requests, pay revisions, payroll runs, period closes, ordinary helpdesk cases, company changes, go-live batches, incentive cycles and statements. These are named in the test (`TABLES_WITHOUT_ROWS`), offered the moment a seed makes one, and named in the run's notes. Until then the procedures that read them are asked only with an identifier nobody has.

**What the sweep proves, and what it does not.** Stated plainly, because an earlier sentence here claimed more than the test checked.

It proves, for these two logins and this database: every guarded procedure refuses at its door; no open procedure hands back a name, a contact, a planted value, an identifier of somebody else's record or a count, for an input built as above; no mutation succeeds outside the caller's own; nothing in the database changes but their own notifications; and no procedure outside the known list tells a real row of the 17 kinds from a made-up one.

It does not prove:

- anything about a kind of record the database has no row of (the 43 above). 32 of the 43 known existence-by-answer procedures read such kinds (assets 7, pipeline 10, interviews 8, joining 1, three of offboarding's, company 1, access 2), so the sweep has never seen them differ; of the other 11 it has seen 9, all offboarding.
- anything about a branch that only an optional field opens: one input is built per procedure, with optional fields left out.
- anything a call answered "bad input" would have shown. Those calls are counted, and the procedures are listed below from the run.
- that an unplanted value of a kind it does not plant stays in: an Aadhaar or UAN, a home address, a family member, a phone number of a nominee, a performance rating, the body of an ordinary helpdesk case. It plants one value of each of eight kinds.
- anything about a login that holds a role, or about a candidate.
- that a count is safe when its field is not named like a count (it is recognised by the field's name).

Two further tests: the five fixed procedures must answer not-found, with the same message, for an identifier nobody has, for a real person with and without an employment, and for a real exit case both while it awaits approval and once set aside; and HR still gets past the check on `people.job.update` while an employee is still refused.

**Fails before the fixes, passes after.** On the code before the fixes `people.job.update` succeeds for a made-up person id (a mutation not classed `own`), `people.job.issueCode` answers differently for a real and a made-up person, and `offboarding.decide` and both withdraws answer conflict or access-denied for the real case where the made-up id gets not-found. `home.organisation` and `home.delegations.candidates` were already closed on `main`; the sweep would report names for both on the code before batch A.

**On GitHub.** "Check" is green on `035a8470` (lint, typecheck, build; fresh database and all tests). The browser groups `people`, `home` and `off` are green on `e14ebfcb`, the commit that holds the five fixes; the commit after it changed only the test, this note and one line of recorded permissions. What the sweep reported on that run:

- 39 procedures answer a login with no role at all, every one with nothing of anyone else's in it: `me.get`, `people.mine`, `people.directory.list`, `.names` and `.search` (empty), `access.mine`, `approvals.inbox.counts`, `.inbox.list`, `.mine.list`, `.delegations.list`, `notifications.list`, `.unreadCount`, `.preferences.get`, `signing.mine`, `imports.specs`, `hiring.requisitions.hireableSeats` (empty), `hiring.jd.fromPosition` (null), `compensation.revisions.myLetters`, `interviews.mine.list`, `offers.states` (empty), `joining.me.welcomeOpen` (false), `joining.task.mine`, `joining.links` (nulls), `home.get`, `.team`, `.organisation`, `.nav`, `.inbox.list`, `.inbox.mine`, `.delegations.list`, `.delegations.candidates` (nobody), `assets.mine.get`, `movements.mine`, `records.celebrations.preference`, and five mutations of the caller's own: `approvals.bulkApprove` and `home.inbox.bulkApprove` (each id refused), `approvals.delegations.create`, `notifications.markRead`, `.markAllRead`. Everything else refused.
- The external committee member gets the same 39 and three more: `helpdesk.confidential.matters.list` (empty), `.year` (zeros) and `.today`.
- Existence by answer was seen for 10 of the 43: `approvals.delegations.create` and nine of offboarding's twelve, with the exit case the test raises. The others were not seen on this database, which holds no row of the records they ask about (or, for three of offboarding's, no letter or change request).

The first run, on `e14ebfcb`, failed on three things, none of them a leak: nine procedures whose input is "either this field or that", which the input builder did not yet satisfy; the payslip wrapper described in section 2; and two confidential table names in the test's list of record tables, which the helpdesk boundary test rightly refuses outside its own package.

**What the sweep cannot see** is set out under "What the sweep proves, and what it does not" above.

## 11. Two decisions, as recommendations

### Decision 1: should the 43 "existence by answer" procedures answer the same for a made-up id and a real one the caller may not see?

**Decided: not now.** It stays written up here as a package of its own, to be put to the owner with the security hardening package. Nothing of it is started. One of the 43 (`approvals.delegations.create`) was closed by decision 2, and company set-up added one (`company.changes.get`), so there are 43 again; that one is fixed the cheap way too (ask "may this caller see or manage company changes at all" before reading the row, or answer not-found both ways).

**Recommendation: yes, as its own small package, and in the cheaper direction.** There are two ways to make the answers agree, and they cost differently:

- **Refuse first, then look** (the caller without the right is told "forbidden" whether or not the id exists). The permission test that today sits behind the row read moves in front of it. No procedure's meaning changes for anyone who holds the right, and the existing tests that expect "forbidden" on real records keep passing. This fits every procedure with no own-record branch.
- **"Not found" both ways.** Needed only where the same procedure also serves the record's own person, signer or requester without a permission, because there the code must read the row to know who is asking.

Cost by module (no migration anywhere):

| Module | Procedures | What changes | Existing tests |
| --- | ---: | --- | --- |
| assets | 7 | One `hasPermission` line before the row read in six functions (`register.ts`, `handover.ts`, `clearance.ts`); the helpers that hold the check today stay | `wp55.int.test.ts` not read for what it expects of made-up ids; to be seen on a run |
| recruitment: pipeline | 10 | One edit: `loadCandidate` asks for the permission before it reads the candidate; one more in `extraction.decide` | Not read |
| recruitment: interviews | 8 | One early permission line in eight functions (decision, assessments, references, background checks), or one shared loader for "a row of an application I may act on" | Not read |
| recruitment: hiring | 2 | `applications.enter`: `hasPermission` before the opening is read; `requisitions.create`: the two "is this user in the organisation" tests move after the create check | Not read |
| joining | 1 | `probation.letterLink` has an own-record branch: "not found" both ways | Not read |
| offboarding | 12 | Seven have no own-record branch (`resume`, `restoreAccess`, `settlement.open`, `rehire`, `letters.signatories`, `letters.prepare`, and `change.caseOf` apart from its requester): `can()` before the case is loaded. Five serve the case's own person or signer (`letters.link`, `mine.letter`, `change.request`, `mine.answer`, `interview.record`): "not found" both ways, with the `tiedTo` test added here | The five need six lines of `offboarding.int.test.ts` changed: that test expects "forbidden" for them on real records, and its `HIDDEN` list would gain them. This is the one place an existing expectation changes, so it needs the owner's word |
| core: approvals | 1 | Part of decision 2 | |
| core: access | 2 | `account.recoveryLink`: "not found" unless the caller decided that recovery; `changes.get`: one message for both not-found cases | `access.int.test.ts` not read for the message it expects |

About 35 small edits in 8 places. When it is done, `EXISTENCE_BY_ANSWER` in the test is emptied and the test then refuses any difference at all.

What it buys is modest: an identifier is a random UUID, and Logins A and B have no listing to get one from. The reason to do it anyway is that the same pattern is where the five (c) of this audit came from (a branch on the record before the question "who is asking"), and an empty list is a rule the test can hold for every new procedure.

### Decision 2: should `approvals.delegations.create` require the delegate to be someone who could hold approvals at all?

**Decided: yes, and built.** Section 14 says what was built and how. The text below is the recommendation as it was put, describing the code before it.

**Recommendation: yes, and it matters more than decision 1.** Today the delegate must only be an active staff login (`packages/core/src/approvals/delegations.ts:171-182`). A delegate gets the delegator's pending approvals in their own inbox and may decide them (`packages/core/src/approvals/queries.ts:50-60`, `engine.ts`), and reads each request's details and its subject's name. The picker offers an external committee member to a colleague by name: batch A's test asserts exactly that ("A colleague still picks a delegate by name"). So any employee, on purpose or by a wrong click, can hand their leave, expense or exit approvals, with the names and facts in them, to somebody from outside the company. The same is true of a login whose roles were all taken away.

The other direction is harmless but untidy: a login with no role can make a delegation of its own (empty) approvals to anyone, which writes a row and a notification naming that person with free text as the reason.

What I would build:

1. **Who may be a delegate, and who may delegate:** a colleague, by the rule batch A already wrote (`isColleague`: a current employment, or `people.celebrations.read`). Refused when the delegation is made.
2. **A delegation counts only while that is still true.** Roles are taken away after delegations are made, so the inbox and the decision must ignore a delegation whose delegate is not a colleague on the day, not only refuse it at creation.
3. **The picker** (`home.delegations.candidates`) stops offering logins that are not colleagues.

Cost: the rule lives in `@solarhr/module-people` and the engine in `@solarhr/core`, which may not import a module, so core needs a small registered resolver ("may this login hold approvals today"), the way the subject resolver is registered: about 40 lines in core, 20 in people, and the three call sites. One existing assertion changes (the batch A line that expects the external member among a colleague's delegates), so this too needs the owner's word. No migration. Delegations already made to a login that is not a colleague simply stop counting.

## 12. What the `employee` role holds

Read for the fixes; none of them needed a new permission or changed what an employee holds.

- core: read of legal entities, locations and departments; `core.user.read` (self). org: `org.grade.read`, `org.designation.read`, `org.cost_centre.read`.
- people: `people.profile.read`, `people.identifier.read`, `people.bank.read` (all self), `people.celebrations.read`. documents: `documents.document.read`, `.upload`, `documents.sensitive.read` (all self).
- attendance: `attendance.punch.self`, `attendance.regularisation.request`, and self-scoped reads of records, regularisations and holiday work. leave: `leave.request.create`, `leave.holiday.read`, `leave.type.read`, and self-scoped reads of balances and requests.
- loans: `loans.loan.request`, `loans.loan.read` (self). expenses: `expenses.claim.read` (self), `expenses.settings.read`. travel: `travel.trip.read` (self). payslips: `payroll.payslip.own`. period close: `period.overtime.read` (self).
- performance: own goals, own review, peer and feedback giving, own one-on-ones. offboarding: `offboarding.exit.own`. recruitment: `recruitment.interview.participate`.
- helpdesk: `helpdesk.case.raise`, `helpdesk.case.read`, `helpdesk.faq.read`, `confidential.case.raise`, `confidential.case.read`.

So an ordinary employee holds no `people.employment.manage` and no right over exit cases: for `people.job.*` they are refused as before, and for `offboarding.decide` and the withdraws they are let through only by being the case's raiser, its person or an approver its request is shown to, as before.

## 13. What is still weak, and what I could not check

- **The reading behind most rows is the passes' words.** The cited lines are verified by script and the outcome by the sweep; the sentences of each note are not all mine.
- **The sweep is as strong as the records it has.** With the demo company of the test database it saw 10 of the 43 known existence differences (section 10); a leak in a by-id read of a kind of record that database has no row of would be asked about only with a made-up id.
- **One line of the sweep's own report did not reach the run page** (the count of calls and the list of tables that changed); the test passed, so the tables that changed are within the allowed five, but which of them is not recorded.
- **Counts are recognised by field name**, and optional inputs are left out (section 10).
- **Not read:** the row-level-security policies and migrations; the worker's render path; what the 547 guarded procedures do for a login that does hold their permission; what the 28 candidate procedures return to a candidate.
- **`onboarding.formPreview`** is behind `onboarding.case.read`, not `onboarding.document.read`, and renders a form from what the candidate typed. Whether identity numbers appear unmasked in that preview was not checked. It does not reach Login A or B.
- **Whether a login with no role should see published vacancies** inside the staff site (`home.organisation`) is a product decision.
- **An HR user with a made-up person id** now gets not-found from `people.job.update` where it used to get "ok" (section 4.2). I judged that right; it is a change for a login that holds the right.
- **The colleague rule for delegations** (section 14) is in force only where the people module is loaded; nothing registered means core's old rule. Two tests now fail if the web router or the worker starts without it (section 15). Its own weak points are listed at the end of section 14.

## 14. After the audit: approvals are handed over between colleagues only

Decision 2 of section 11, built on this branch. No migration.

**The rule.** The person handing approvals over and the person receiving them must both be colleagues. A colleague is an active staff login whose person has a current employment; or, only when no person linked to it ever had an employment, one whose roles hold the colleague read (`people.celebrations.read`). So somebody who has left is not a colleague whatever roles their login still holds (corrected after the review of `cd93f183`, section 15; the first version said "a current employment or the read", which let a leaver with a staff role through). It is asked when a delegation is made, when an administrator moves an approval to a named person, and again every time a delegation is used.

**What was built.**

- **The rule about any login, as a database condition** (`colleagueCondition` in `packages/modules/people/src/joiners.ts`, beside `isColleague`): true when a login is an active staff login with a current employment, or holds, in a role assignment in force that day, a grant that covers the colleague read (`*`, `people.*`, `people.celebrations.*` or the key, which is how `permissionMatches` reads grants). `colleaguesAmong` runs it over a list of logins in one query (the picker uses that).
- **Core does not import the people module.** It had no such dependency and has none now. `packages/core/src/approvals/delegations.ts` holds a registered rule (`registerDelegationPartyRule`, type `DelegationPartyRule`: the organisation, a login and a date in, a condition out), the way `registerSubjectResolver` takes "who is in whose team" from the organisation module. `registerPeopleModule()` registers `colleagueCondition`, and it runs when the people module is imported, so the rule is in force wherever that module is loaded: the web application, and every module test that loads it. With nothing registered (core's own tests) core's rule stands as it was: both are active staff logins when the delegation is made.
- **Why a condition and not a function to call.** The first version passed in a function, and core called it after reading the delegations. That was one more query on every read of an inbox that has a delegation, and it put the HR home page one query over its budget (`home.int.test.ts`, "stays within a fixed budget", 200 where the limit is under 200) on the first run on GitHub. As a condition it is part of the query that already reads the delegations: using a delegation costs no further round trip. Making one costs two small queries more.
- **When a delegation is made** (`createDelegation`): a caller who is not a colleague is refused (access denied) before anything they sent is looked at; then both people must be colleagues today, and one who is not gets the answer a login that does not exist gets ("That person cannot receive approvals"). That closed the existence-by-answer entry for this procedure.
- **When a delegation is used** (`activeDelegationsTo`): the inbox, the decision and the right to see a request all read delegations through this one function, so the check is in one place. A delegation whose delegate or delegator is not a colleague on the day is left out. Nothing is moved or decided when that happens: an assignment always stays with its approver, so the work is theirs alone again, pending, on its own route (reminders and escalation as before). If the person is a colleague again within the delegation's dates, it counts again.
- **The picker** (`delegateCandidates`, `home.delegations.candidates`) offers colleagues only.

**How it fits company set-up** (merged from `main` after this was built). A company change is read through its approval request: `getCompanyChange` lets through whoever `getVisibleRequest` lets see the request, and gives that reader the whole before-and-after, bank rows included, so that a delegate can read what they are asked to approve. `getVisibleRequest` decides "is a delegate" through `activeDelegationsTo`, the one function the colleague rule sits in, on today's date. So the two fit without a change to either: a delegate who is a colleague reads and decides a company change as company set-up intends, and a delegation naming somebody who is not a colleague gives no sight of the change at all (not found or refused, like any stranger). Before the rule, an administrator could have handed their company approvals, with those bank rows, to an external committee member. Company set-up's own delegate tests are in core (`company-review.int.test.ts`), where no people module is loaded, and are between seeded staff with employments in any case.

**Tests.**

- New, `apps/web/src/server/routers/delegation-colleagues.int.test.ts`, through the application's router on the seeded company: two colleagues are found, chosen and the delegate decides, as before; a delegation stops when the delegate's employment ends (not in the inbox, not found by id, cannot be decided, not offered, cannot be chosen again) while the request waits with the manager, and counts again when the employment is restored; the same when the person who handed over stops being a colleague; an external committee member and a login with no role are not offered, not accepted (with the answer of a login that does not exist), cannot hand anything over, and get nothing through a delegation written straight into the table; a colleague by role alone is accepted until the role is ended.
- Changed, batch A's block of `role-less.int.test.ts`: a colleague searching by name no longer finds the external member (it asserted the opposite) nor the login with no role, and still finds another colleague (the control).
- Changed, the sweep in the same file: `approval_delegations` left the tables these two logins may change, `approvals.delegations.create` left the existence-by-answer list and is classed `checked` in `open-procedures.ts` (so succeeding would fail the sweep), and a delegation naming either login fails it.
- **Two existing tests had their set-up completed, with no assertion touched:** `packages/modules/loans/src/review.int.test.ts` and `packages/modules/travel/src/travel.int.test.ts` hand approvals to logins that have a role and no employment, on a database without the people module's reference data, so no role there held the colleague read and those logins were not colleagues. Each now applies that reference data (`seedPeopleRequests`) before its tests, as a real organisation has it. Core's own tests load no people module and run as before.

**On GitHub.** The first push (`e4da61c7`) failed one test of 3,874, the home page's query budget described above; lint, typecheck, build and the browser groups `home`, `off` and `people` were green on it. On `e8153dc6`, with the rule as a condition, "Check" is green (lint, typecheck, build; fresh database and all tests) and so are the same three browser groups. The sweep on these runs: 38 procedures answer a login with no role (39 before; `approvals.delegations.create` now refuses it) and 41 the external member; existence by answer was seen for 9 (the nine of offboarding's, no longer the delegation).

**What to know.**

- A delegation made before this to a login that is not a colleague simply stops counting; the row stays, and the delegations screen still shows it by its dates ("active"), because the screen does not ask the colleague question. The same is true the day a delegate leaves. Showing such a delegation as "not in force" is a small screen change, not made here.
- The person who handed over must also still be a colleague. So when a manager leaves, a delegation they made for the hand-over stops with their employment, and their pending approvals wait for escalation or for HR to reassign them, where before the delegate could still decide them.
- When a delegation is made, "today" is the real date; when it is used, it is the date of the action.
- The colleague rule now exists in two forms that must agree: `isColleague`, about the signed-in login, from the grants its session already holds; and `colleagueCondition`, about any login, in SQL. The new tests ask both about the same people (employment, role alone, role ended), but a change to how grants are matched (`permissionMatches`) would have to be made in both.
- `approvals.request.reassign` (an administrator moving a pending approval to a named login) now follows the same rule (section 15). The approvers a route itself names (by role, by name, or by a resolver such as "reporting manager") are not asked the colleague question: who approves by route is the organisation's own set-up, and a role given to somebody from outside is a decision made in access administration.

## 15. After the review of `cd93f183`, and the merge of batch B

Seven findings came back from the review. Six are fixed here; the seventh is listed (section 5.1, the offboarding item about `tiedTo`). Batch B (`main` at `aa64cb23`) is merged in the same push.

**1. A leaver is not a colleague (fixed).** `isColleague`, `colleagueCondition` and `listNewJoiners` (`packages/modules/people/src/joiners.ts`) now say the same thing: a login linked to a person who has, or had, an employment is a colleague only while one is current; the role branch is for a login with no person, or whose person never had an employment. `listNewJoiners` no longer has its own copy of the question and asks `isColleague`, at the same cost in queries as before. The delegation tests now run with the people module's reference data loaded, so the people who leave in them (the payroll officer as delegate, the manager as the one who handed over) still hold a staff role with the colleague read on the day they are refused; before, the test passed only because that data was left out.

**2. Reassignment follows the rule (fixed).** `reassignApproval` (`packages/core/src/approvals/engine.ts`) asks the registered rule about the person an approval is moved to, or added for on a step nobody could take (the same function does both): somebody who is not a colleague gets the answer a login that does not exist gets. Tested through the router for an external member, a login with no role and a leaver, with a colleague as the control. No other place in core picks an approver by an id a user typed. The route's own approvers are left as they are (see the end of section 14). One more existing test had its set-up completed, with no assertion touched: `packages/modules/settlements/src/settlements.int.test.ts` moves an approval to a login with a role and no employment, so it now applies the people reference data, like the loans and travel tests.

**3. Planted values (fixed).** Section 10, "Planted values".

**4. Paths the sweep did not reach (fixed, except what needs rows the database does not have).** "No input could be built" is reported for either login. A listed kind of record with no row fails the test; the kinds the database has no row of are a named list and are in the run's notes. The external member is offered every record wherever an input takes one, a confidential matter among them. A real-row call answered "bad input" is counted, asked again with a second row where the input takes two records, and the procedures are named in the run's notes (listed below once the run is read). Section 10 now says what the sweep proves and what it does not.

**5. The guard needs no database (fixed).** The test that fails on a procedure with no permission and no line in `open-procedures.ts` is in a block of its own that does not need Postgres.

**6. Start-up leaves the rule registered (fixed).** Core still applies no colleague rule until one is registered, which is what its own tests rely on. Two tests now fail if an entry point starts without it: beside the web router (`role-less.int.test.ts`, the block that needs no database) and in the worker (`apps/worker/src/colleague-rule.test.ts`, which loads the worker's jobs as `main.ts` does). The worker loads the people module through the modules its jobs use. No worker job was found to read a delegation, decide an approval or move one (the escalation sweep assigns by the route, not through delegations); the worker test is there so that stays safe if one ever does.

**7. `tiedTo` still tells some callers a case exists (listed, not fixed).** Section 5.1.

**Batch B: classes.** Go-live (11 procedures), backup (2) and incentives (25) all ask for a permission at the procedure, so none is open and `open-procedures.ts` needed no line. The sweep calls all 38 as both logins and each must refuse at its door; batch B's own test in the first block of `role-less.int.test.ts` asserts the same and that its tables do not change.

- **Go-live, "logins for imported people".** Not a procedure of its own: it is one step of `goLive.checklist`, behind `go_live.checklist.read`. The step's count of people who have a sign-in is filled only for a caller who holds `core.user.manage` or `core.role.manage` organisation-wide (`canSeeLogins`, `packages/modules/go-live/src/checklist.ts`), and `loginState` in core asks for the same again. The logins themselves are made in access administration, which batch A's procedures guard. Class: guarded, with a second check inside.
- **Incentives, "my statements".** `incentives.mine.list`, `.get` and `.link` ask for `incentives.statement.own` at the procedure, and each then reads only the lines or the statement of the person linked to the caller (`packages/modules/incentives/src/statements.ts`). A cycle that is not approved, and a cycle with no line of the caller's, are both answered not-found, so there is no existence by answer. Class: guarded, and own-only inside.

**Counts after the merge:** 1,025 procedures: 547 guarded, 444 open, 28 candidate-only, 6 public. The open ones: 373 (a), 70 (b), 1 (d), 0 (c). Existence by answer: 43 for Logins A and B, plus the three of item 7 for other logins.

