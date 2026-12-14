# Checks on GitHub Actions (not a feature package)

**Status: DRAFT. The numbers marked "pending" are not measured yet; nothing here is verified until the runs on the branch have been read.**

## What exists

- `.github/workflows/check.yml` ("Check"), replaces `ci.yml`. Every push to any branch (not a push that only changes `docs/`): Postgres 17 and MinIO as service containers with the names, ports and credentials of `docker-compose.yml` / the committed `.env.example`; pinned pnpm and Node; `pnpm install --frozen-lockfile` with the pnpm store cached; `pnpm db:migrate` on a fresh database; `pnpm db:generate` must leave the tree unchanged; then lint, typecheck and tests (the three parts of `pnpm check`, as three steps so each shows its time; a first step fails if the `check` script ever stops being those three) with `TEST_REQUIRE_DB=true TEST_REQUIRE_STORAGE=true VITEST_MAX_WORKERS=3`; then `pnpm build`. A newer push to the same branch cancels the older run. A pull request from a branch of this repository does not run it a second time (the push already checked that commit).
- `.github/workflows/e2e.yml` ("Browser tests"). A first small job chooses the groups; then one job per lane, side by side. Each lane has its own Postgres and MinIO, a fresh database migrated and seeded twice, and runs its groups one after another, each as its own Playwright run with its own "only" switch, `--workers=2`, CI retries (2) and `--ignore-snapshots`.
- Nothing outside `.github/` and `docs/handoffs/` changed. No secret, no deploy step, no repository or account setting touched.

## Groups and lanes

A group is what one "only" switch runs: its setup project, its lanes and its cleanup. Groups are never split. The org chart has no switch and continues from what the organisation flow leaves, so it is part of `org` (`--project='org*'`). `shell-phone` waits for `shell` (same group). `ast` includes the `movements` screens.

| Lane (one runner) | Groups, in chain order | Switch |
| --- | --- | --- |
| 1 | `basics` = `chromium desktop phone auth auth-phone` | none |
| 2 | `org` (with org chart), `rules` | none |
| 3 | `people`, `comp` | none |
| 4 | `hiring`, `pipeline`, `interviews` | `E2E_HIRING_ONLY`, `E2E_PIPELINE_ONLY`, `E2E_INTERVIEWS_ONLY` |
| 5 | `attendance`, `leave`, `close` | `E2E_ATTENDANCE_ONLY`, `E2E_LEAVE_ONLY`, `E2E_CLOSE_ONLY` |
| 6 | `offers`, `onboarding`, `joining` | `E2E_OFFERS_ONLY`, `E2E_ONBOARDING_ONLY`, `E2E_JOINING_ONLY` |
| 7 | `payroll`, `payout`, `stat` | `E2E_PAYROLL_ONLY`, `E2E_PAYOUT_ONLY`, `E2E_STAT_ONLY` |
| 8 | `exp`, `fnf`, `ast` | `E2E_EXP_ONLY`, `E2E_FNF_ONLY`, `E2E_AST_ONLY` |
| 9 | `home`, `shell`, `demo` | `E2E_HOME_ONLY`, `E2E_SHELL_ONLY`, `E2E_DEMO` |

The server clock files (attendance, leave, period close, payroll, expenses) live in the runner's temp folder, and every lane is a separate machine with a separate database, so no two lanes can meet through a clock file or a row. Inside a lane the groups run one after another in the order of the whole chain, as they do on the laptop. A run that selects only some groups starts only the lanes that hold them, and each lane runs only the selected groups.

## What starts the browser tests

- By hand: Actions → Browser tests → Run workflow; `groups` = `all` (default), `auto`, or names; `pin_now` optional (`E2E_PIN_NOW`).
- Nightly 02:00 IST on `main`, all groups, only if `main` changed in the last 25 hours (otherwise the small job ends in under a minute).
- A pull request given the label `e2e` (groups its files affect) or `e2e-all`. One run per labelling; remove and add the label to run again.
- A push whose last commit message contains `[e2e]` (groups the branch's changes against `main` affect), `[e2e: people comp]` or `[e2e: all]`. **Addition to the brief**, because no session has `gh` or a signed-in browser: it lets a session run its browser gate from git alone, and it was the only way to run the workflow before it is on `main` (run-by-hand and nightly only work from the default branch). Delete the `push:` trigger to remove it.

## Path → groups (proposal; the table is the `ALIAS` / `STAFF_AREA` block in `e2e.yml`)

| Changed path | Groups |
| --- | --- |
| `packages/core`, `packages/db`, `packages/ui`, `packages/rules`, `packages/payroll`, root files, anything in `apps/web` not listed below | all |
| `packages/modules/<m>/` | the module's own groups and the groups of every module that depends on it, directly or through another (read from the modules' `package.json` at run time) |
| `apps/web/e2e/<dir>/`, `apps/web/src/components/<dir>/`, `apps/web/messages/en/<name>.json`, `apps/web/src/server/routers/<name>.ts` | the group of that name (table below); an unknown name runs all |
| `apps/web/src/app/(staff)/staff/<area>/` | `hiring` → hiring pipeline interviews offers onboarding · `payroll` → payroll payout fnf · `people` → people ast joining · `me` → home ast exp payout · `company` → home ast · `settings` → org rules · `account` → basics · otherwise by name |
| `apps/web/src/app/(auth)`, `(setup)`, `showcase`, `e2e/smoke.spec.ts`, `e2e/demo-off.spec.ts` | basics |
| `apps/web/src/app/careers` | hiring · `(candidate)/candidate/applications` → hiring pipeline, other candidate folders by name |
| `docs/`, `data/`, `.github/`, `apps/worker/`, `*.md`, `*.test.ts(x)`, `apps/web/e2e/__screenshots__/` | none (unit tests are the check workflow's; pictures are not compared here) |

Names → groups: `org`, `org-chart`, `org-structure`, `organisation` → org · `imports` → org people · `rules-admin`, `rules` → rules · `compensation` → comp · `recruitment`, `hiring` → hiring pipeline interviews · `careers` → hiring · `period-close`, `periodClose` → close · `payroll-run`, `payrollRun` → payroll · `payroll-outputs`, `payrollOutputs` → payout · `statutory`, `compliance` → stat · `expenses` → exp · `settlements` → fnf · `assets`, `movements` → ast · `home` → home shell · `approvals`, `team` → home · `welcome` → joining · `auth`, `showcase` → basics. A name that is itself a group is that group. A new module must be added to this table and to the `case` list in `e2e.yml`; until then a change to it runs all groups.

Because most modules depend on `org` and `people`, a change there runs almost everything; a change in `settlements` runs `fnf home shell`; a change in `payroll-run` runs `payroll payout stat exp fnf ast home shell`.

## Pictures: decision (a), not compared on GitHub

The 1,411 baselines (`apps/web/e2e/__screenshots__/<project>/<name>.png`, no platform in the name, 128 MB) were made on macOS. Linux draws the same fonts with different hinting and metrics, so they cannot match there.

- **(a) Chosen.** `--ignore-snapshots` on the command line: `toHaveScreenshot` passes without comparing, and everything else in the same tests still runs (the flows, keyboard paths, axe checks, the day-first date check inside `expectScreen`). Cost: no runner-minutes (slightly fewer: no picture is taken), no repository size, no change to any test or baseline. What is lost on GitHub: a layout change nobody intended. That stays a laptop step: the picture-bearing projects of the groups a batch touched (`<group>` and `<group>-phone`, with `--update-snapshots=none`), once per batch, and the whole chain with pictures before a release.
- **(b) Not built.** A second set of Linux baselines needs: a change to `snapshotPathTemplate` (a platform folder) in `playwright.config.ts`; one whole-chain run with `--update-snapshots` to make them (pending: about one whole chain of minutes); `contents: write` for the workflow to commit them, or downloading 128 MB of artifacts by hand; then for every later screen change a regeneration run of the affected groups on GitHub (again that group's minutes) on top of the macOS regeneration. Repository: about +130 MB at once (the pack is 285 MB today, mostly pictures) and double the growth afterwards. The runner image changes its fonts from time to time, which would repaint many pictures at once unless the jobs moved into the pinned Playwright container (then Postgres and MinIO are no longer on `localhost`). Nobody would look at the Linux pictures by eye. Not cheap; not recommended.

## Budget (GitHub Free, private repository: 2,000 Linux minutes and 500 MB of artifact storage a month; every job is rounded up to a whole minute)

Pending: measured numbers.

## For the owner

- **Spending stays at zero** as long as the account has no payment method, or its Actions budget is $0 with "stop usage when the budget is reached" on: github.com → your picture → Settings → Billing and licensing → Budgets and alerts (older name: Spending limits). When the 2,000 minutes are used, runs fail to start until the month turns; nothing is charged. I changed no setting. Usage so far: same page → Usage.
- Labels `e2e` and `e2e-all` do not exist yet; typing the name in a pull request's label box offers to create it.
- Run-by-hand and the nightly run start working only once `e2e.yml` is on `main`.

## Proposed section for `docs/CONVENTIONS.md` (not applied: the file is uncommitted in the owner's checkout)

```diff
+## The gate (where each check runs)
+
+- **Every push (GitHub, "Check"):** fresh database migrated from zero, `pnpm db:generate` changes nothing,
+  lint, typecheck, all tests with real Postgres and MinIO, build. A package is not offered for merge
+  until this is green on its head.
+- **Per package (GitHub, "Browser tests"):** the browser groups the change affects. Put `[e2e]` in the
+  last commit message of the push (or `[e2e: <groups>]`, or `[e2e: all]`). Pictures are not compared
+  there; flows, keyboard paths and accessibility checks are.
+- **Per batch or nightly (GitHub):** all browser groups, 02:00 IST when `main` changed that day, or by
+  hand from the Actions page.
+- **Still on the laptop, in a slot:** picture comparison and new baselines (`<group>` and
+  `<group>-phone` of the groups a batch touched, `--update-snapshots=none`; baselines are macOS
+  only), the performance projects if they prove too slow for the runners, pinned-date runs of
+  the whole chain before a release, and anything exploratory. A run that spans a sleep still does not count.
+- A session does not rerun on the laptop what GitHub already ran green on the same commit.
```
