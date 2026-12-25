# Checks on GitHub Actions (not a feature package)

**State (15 Dec 2026):** Check is green. All 24 browser groups ran twice in nine parallel lanes; 22 are green. On the final workflow (head `037cb32`) Check is green, and `rules` (59 passed, 1 on retry, 4.4 min), `leave` (69, 5.5 min) and `payout` (31, 1 on retry, 24 skipped by design, 6.5 min) are green side by side: 7 minutes on the clock, 19 runner-minutes with the choosing job. `basics` and `hiring` are red for two product defects (next section), not for the runner. Nothing ran on the laptop. The repository is public since 15 Dec, so standard runners are free and unlimited for now; the budget below also says what changes if it goes private again.

## Two product defects the runners found (not fixed here: no product code in this task)

1. **Keyboard hint in menus fails contrast on Windows and Linux** (`basics`, 8 showcase tests). `packages/ui/src/components/menu.tsx` draws the shortcut at `opacity-80`; "Ctrl" then has contrast 3.17 in light (4.5 needed; dark fails too). On macOS the key is the single character "⌘". The checker most likely skips it as too short to be text (my reading, not tested), which would explain why the laptop never saw it.
2. **"Submit application" sticks out of its card on a 360 px phone** (`hiring`, `flow.spec.ts:184`; the six tests after it do not run). On the last step of the public application form "Back" and "Submit application" do not fit the footer of `WizardPage` (`packages/ui/src/patterns/layouts.tsx`): 258 px inside the padding, and 302 (Arial), 306 (Roboto, what Android shows) or 318 px (Inter) needed. The button ends about 23, 27 and 39 px beyond the card; with Inter that is 7 px beyond the screen, so the page scrolls sideways and the test fails. With the narrower fonts it only looks wrong, and the test passes. Measured on a runner, 15 Dec.

The runner keeps the Inter font on purpose: it is in the product's font list, and choosing a narrower one would only hide defect 2.

## What exists

- `.github/workflows/check.yml` ("Check"), replaces `ci.yml`. Every push to any branch (not a push that only changes `docs/`), or by hand. Jobs side by side, all with pinned pnpm and Node and `pnpm install --frozen-lockfile` from a cached store; every one must be green. A newer push to the same branch cancels the older run (never on `main`). A pull request from a branch of this repository does not run it a second time (the push already checked that commit).
  - **Lint, typecheck** (no database). A first step fails if the `check` script ever stops being typecheck + lint + test, or `test` stops being `vitest run`.
  - **Build** (no database): `pnpm build`, apart from the type check so neither waits for the other.
  - **Tests: web, core, payroll, people, home, demo-story, demo-dates, demo, rest** (since 25 Dec 2026; one job, "Fresh database and tests", before). One job per group of Vitest projects, and the demo package in three parts: its two files that run the whole story several times (`story.int.test.ts`, `story-dates.int.test.ts`) each have a job, because together they were 30 of the old job's 34 to 45 minutes. The table is in `.github/scripts/test-jobs.mjs`: a file named on its own runs in that job, any other file in the job that names its project, and whatever is left in `rest`, so a new package needs no line. Each job has its own Postgres 17, restore server and MinIO as service containers with the names, ports and credentials of `docker-compose.yml` / the committed `.env.example`; `pnpm db:migrate` from zero; then `vitest run` with its arguments and `TEST_REQUIRE_DB=true TEST_REQUIRE_STORAGE=true VITEST_MAX_WORKERS=3`. Before the slow steps each job asks Vitest what it would run with those arguments and fails unless that is exactly its files. Headless Chromium and the PostgreSQL 17 client are installed in every one, so no test meets a different machine than before. `pnpm db:generate` must leave the tree unchanged: checked once, in `core`. No retry, nothing skipped.
  - **Every test file in exactly one job**: Vitest lists every test file with its project (`vitest list --filesOnly --json`) and the script fails if a file's project is in no job or in two, if two projects include one file, or if git tracks a test file no project includes. Its table is on the run page.
  - **To rebalance:** each test job ends with a "Durations" notice (time by package, slowest files; readable without sign-in, like the other annotations). Move a project's name in the script's table; the completeness job proves the result.
- Both workflows switch off disk syncing on the throwaway Postgres (speed only).
- When a step fails, its last 45 lines are written as an annotation, and each browser group writes its result and seconds. Annotations of a public repository can be read without signing in (`https://api.github.com/repos/HarshvardhanIJB/IJB_-SolarHR/check-runs/<job id>/annotations`); full logs and artifacts need a sign-in.
- **How to read a run from a session:** every session on this machine shares 60 API reads an hour without a sign-in. Read once when the run should be finished (Check about 15 to 20 minutes, one lane 5 to 20), then at most every 10 minutes.
- `.github/workflows/e2e.yml` ("Browser tests"). A first small job chooses the groups; then one job per lane, side by side. Each lane has its own Postgres and MinIO, a fresh database migrated and seeded twice, and runs its groups one after another, each as its own Playwright run with its own "only" switch, `--workers=3` (2 on a 2-processor runner), CI retries (2) and `--ignore-snapshots`.
- Nothing outside `.github/` and `docs/handoffs/` changed. No secret, no deploy step, no repository or account setting touched.

## Groups and lanes

A group is what one "only" switch runs: its setup project, its lanes and its cleanup. Groups are never split. The org chart has no switch and continues from what the organisation flow leaves, so it is part of `org` (`--project='org*'`). `shell-phone` waits for `shell` (same group). `ast` includes the `movements` screens. `off` (offboarding) is selected as `off` and `off-*`, because `off*` is also every `offers` project.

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
| 9 | `home`, `off`, `shell`, `demo` | `E2E_HOME_ONLY`, `E2E_OFF_ONLY`, `E2E_SHELL_ONLY`, `E2E_DEMO` |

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
| `apps/web/src/app/(staff)/staff/<area>/` | `hiring` → hiring pipeline interviews offers onboarding · `payroll` → payroll payout fnf · `people` → people ast joining off · `me` → home ast exp payout off · `company` → home ast · `settings` → org rules · `account` → basics · otherwise by name |
| `apps/web/src/app/(auth)`, `(setup)`, `showcase`, `e2e/smoke.spec.ts`, `e2e/demo-off.spec.ts` | basics |
| `apps/web/src/app/careers` | hiring · `(candidate)/candidate/applications` → hiring pipeline, other candidate folders by name |
| `docs/`, `data/`, `.github/`, `apps/worker/`, `*.md`, `*.test.ts(x)`, `apps/web/e2e/__screenshots__/` | none (unit tests are the check workflow's; pictures are not compared here) |

Names → groups: `org`, `org-chart`, `org-structure`, `organisation` → org · `imports` → org people · `rules-admin`, `rules` → rules · `compensation` → comp · `recruitment`, `hiring` → hiring pipeline interviews · `careers` → hiring · `period-close`, `periodClose` → close · `payroll-run`, `payrollRun` → payroll · `payroll-outputs`, `payrollOutputs` → payout · `statutory`, `compliance` → stat · `expenses` → exp · `settlements` → fnf · `assets`, `movements` → ast · `offboarding` → off · `home` → home shell · `approvals`, `team` → home · `welcome` → joining · `auth`, `showcase` → basics. A name that is itself a group is that group. A new module must be added to this table and to the `case` list in `e2e.yml`; until then a change to it runs all groups.

Because most modules depend on `org` and `people`, a change there runs almost everything; a change in `settlements` runs `fnf home off shell`; a change in `payroll-run` runs `payroll payout stat exp fnf ast home off shell`.

## Pictures: decision (a), not compared on GitHub

The 1,411 baselines (`apps/web/e2e/__screenshots__/<project>/<name>.png`, no platform in the name, 128 MB) were made on macOS. Linux draws the same fonts with different hinting and metrics, so they cannot match there.

- **(a) Chosen.** `--ignore-snapshots` on the command line: `toHaveScreenshot` passes without comparing, and everything else in the same tests still runs (the flows, keyboard paths, axe checks, the day-first date check inside `expectScreen`). Cost: no runner-minutes (slightly fewer: no picture is taken), no repository size, no change to any test or baseline. What is lost on GitHub: a layout change nobody intended. That stays a laptop step: the picture-bearing projects of the groups a batch touched (`<group>` and `<group>-phone`, with `--update-snapshots=none`), once per batch, and the whole chain with pictures before a release.
- **(b) Not built.** A second set of Linux baselines needs: a change to `snapshotPathTemplate` (a platform folder) in `playwright.config.ts`; one whole-chain run with `--update-snapshots` to make them (about 124 runner-minutes, plus the time to take the pictures); `contents: write` for the workflow to commit them, or downloading 128 MB of artifacts by hand; then for every later screen change a regeneration run of the affected groups on GitHub (again that group's minutes) on top of the macOS regeneration. Repository: about +130 MB at once (the pack is 285 MB today, mostly pictures) and double the growth afterwards. The runner image changes its fonts from time to time, which would repaint many pictures at once unless the jobs moved into the pinned Playwright container (then Postgres and MinIO are no longer on `localhost`). Nobody would look at the Linux pictures by eye. Not cheap; not recommended.

## Budget

**Measured** on the runners a public repository gets (4 processors, 16 GB), 15 Dec 2026: two full browser runs and three green Check runs. Minutes are each job's time rounded up.

| What | On the clock | Runner-minutes |
| --- | --- | --- |
| Check: lint, typecheck, build | 12.8, 14.0 and 20.1 min | 13, 15 and 21 |
| Check: fresh database and tests | 13.3, 10.2 and 8.6 min | 14, 11 and 9 |
| **Check, whole** | **13 to 20 min** | **26 to 30** (target was under 20: **missed**) |
| Choose groups | under 20 s | 1 |
| `basics` (red, with retries) | 10.4 to 13.4 min | 11 to 14 |
| `org rules` | 13.4 to 13.5 min | 14 |
| `people comp` | 9.0 to 10.8 min | 9 to 11 |
| `hiring pipeline interviews` (red, with retries) | 19.6 to 19.9 min | 20 |
| `attendance leave close` (the 10.2 is all green) | 10.2 to 11.0 min | 11 |
| `offers onboarding joining` | 15.7 to 16.0 min | 16 |
| `payroll payout stat` | 9.2 to 10.3 min | 10 to 11 |
| `exp fnf ast` | 11.3 to 12.6 min | 12 to 13 |
| `home off shell demo` | 15.1 to 15.9 min | 16 |
| **Whole chain** | **20 min** | **123 to 124** |

The same work varies a lot from runner to runner (the third run's first job took 20 minutes, its second 8.6). Typecheck (428 s) and tests (735 s) in the first run are the cost of Check; caching the install cannot help (it takes 5 to 9 s). Set-up is 2 to 3 minutes of every browser lane, mostly migrating and seeding twice (65 to 113 s).

Seconds per group, tests only (run 1 / run 2): basics 483/614 (red) · org 443/442 · rules 194/194 · people 273/214 · comp 205/152 · hiring 551/555 (red) · pipeline 256/259 · interviews 220/217 · attendance 160/161 · leave 206 (red)/153 · close 153/152 · offers 166/165 · onboarding 334/351 · joining 294/296 · payroll 207/180 · payout 133/129 · stat 125/122 · exp 179/204 · fnf 124/140 · ast 255/270 · home 192/203 · off 312/326 · shell 88/92 · demo 145/152.

**While the repository is public:** standard runners are free without a limit, so every push, every package gate and the nightly run cost nothing.

**If it goes private again:** GitHub Free includes $12 of runner time a month, which is 2,000 minutes at the 2-processor Linux rate ($0.006), and the runner has half the processors (2, with 8 GB). **The private figures are estimates, not measured:** 1.5 to 2 times the minutes above.

| Private (estimate) | Runner-minutes each | How many in 2,000 |
| --- | --- | --- |
| Check | 40 to 60 | 33 to 50 a month |
| One lane (package gate, small change) | 15 to 40 | 50 to 130 |
| Whole chain | 185 to 250 | 8 to 10 |

So privately a nightly chain does not fit (22 nights would need over 4,000 minutes). Plan then: the chain once a week or per batch (about 4 = 1,000 minutes) and about 16 to 25 Check runs, which means pushing only finished work, or a runner on the owner's own machine. Remove the `schedule:` block before going private, and raise `timeout-minutes` (45 today): the slowest job could come close to it on half the processors.

**Artifact storage** (500 MB on the free plan): only failed groups keep their report and traces, for 3 days; the first full run kept 41 MB for three red lanes. Caches: 260 MB of packages and 114 MB of browser per lockfile, inside the separate 10 GB.

## Speed tests: judged on the laptop only, once per batch

`orgchart-perf` (two tests: no long task over 100 ms) and `pipeline-perf` (one test: 200 cards, p95 frame under 120 ms) do not run on GitHub. Shared runners missed both limits (long tasks of 100 to 280 ms; p95 of 133 to 150 ms) while the laptop holds them, and a failure there left the tests behind it unrun.

- The workflow sets `E2E_SKIP_PERF=true`; `playwright.config.ts` then ignores the two `perf.spec.ts` files. Nothing else sets it, so the laptop chain still runs them.
- The two projects stay in the chain, empty, so what waits for them still runs in the same order: `orgchart-flow` after `orgchart-perf`; `attendance-setup` and `interviews-setup` after `pipeline-perf` (on GitHub those two start on their own through their "only" switches anyway).
- Once per batch, in a slot, with nothing else running: `pnpm test:e2e --project=orgchart-perf` (runs the organisation and org chart projects before it) and `E2E_PIPELINE_ONLY=true pnpm test:e2e --project=pipeline-perf` (runs the pipeline projects before it).

## Tests that passed only on a retry (CI retries twice)

- `rules` "packs (light)": every run on the current settings and the first full one; the date-picker flake already described in the WP-54 notes.
- `payout` "bank-make (light)": once, in the last run; cause not looked into.
- Contrast checks on the org chart and showcase pages: a different one each run, with dozens of elements at once. Most likely measured while the page was still fading in (not proven).

## For the owner

- **Spending stays at zero** while the repository is public (standard runners are free). If it goes private: with no payment method on the account, GitHub blocks runs when the included amount is used and charges nothing. With a payment method, open github.com/settings/billing → Budgets and alerts → New budget → product budget for Actions, amount $0, and tick "Stop usage when budget limit is reached". I changed no setting.
- **The repository is public.** By file name, no commit on any branch holds anything from `data/`, an `.env` file, a key file or an Excel/Word file. I did not search the contents of files. Everything else (code, docs, test pictures, the development-only keys in `.env.example`) can be read by anyone; check that no hosted site uses those development keys.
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
+  hand from the Actions page. (Nightly only while the repository is public.)
+- **Still on the laptop, in a slot:** picture comparison and new baselines (`<group>` and
+  `<group>-phone` of the groups a batch touched, `--update-snapshots=none`; baselines are macOS
+  only), the performance limits (`orgchart-perf`, `pipeline-perf`), pinned-date runs of
+  the whole chain before a release, and anything exploratory. A run that spans a sleep still does not count.
+- A session does not rerun on the laptop what GitHub already ran green on the same commit.
```
