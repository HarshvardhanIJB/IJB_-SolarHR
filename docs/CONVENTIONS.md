# SolarHR — Working Conventions

Moved from the root `CLAUDE.md`, which holds commands, verification tiers and core invariants. These rules still apply in full. When to run each check (including Playwright) follows the verification tiers in `CLAUDE.md`.

## If you are a sub-chat

You have one work package. Read your brief, the handoff notes it names, and only the files it lists. Do not read `docs/MASTER_PLAN.md` or `docs/FEATURES.md` unless the brief says so. Stay inside the folders your brief assigns. If you need a change in shared contracts (`packages/db` shared tables, `packages/core`, `packages/rules` public API, `packages/ui`) or another module, stop and report it instead of editing.

Finish by writing `docs/handoffs/WP-<id>.md` (max 20 lines): what exists, exported functions/routes, tables added, deviations from the brief, anything left open.

## Tooling (this machine is shared with other projects)

- Run everything through `pnpm` (`pnpm check`, `pnpm test`, `pnpm exec <tool>`, `pnpm node ...`). pnpm supplies the pinned Node 24.22.3; the machine's default `node` is 23 and the project refuses to run on it.
- Commands: `dev`, `build`, `typecheck`, `lint`, `format`, `test`, `test:e2e`, `db:up`, `db:down`, `db:generate`, `db:migrate`, `check` (typecheck + lint + test).
- Never change anything machine-wide: no Homebrew, no `npm -g` / `pnpm add -g`, no `corepack enable`, no global config, no shell-profile edits. Add dependencies to the package that needs them, with exact versions.
- Docker: only the `solarhr` compose project (Postgres on 5433, MinIO on 9000/9001; e2e web on 3100). Never stop, remove or restart another project's containers, volumes or networks. If a port is taken, stop and report.
- If something seems to need a system-level change, stop and report instead.

## Layout

```
apps/web  apps/worker
packages/db  packages/core  packages/ui  packages/rules  packages/payroll
packages/modules/<module>   services, routers, tests for one module
data/private/               real company files — git-ignored, never copy into code, tests or docs
docs/handoffs/              one short note per finished package
```

## Rules that always apply

- Position, person and employment are separate records. A vacancy is a position with no current employment.
- Money is integer paise (`bigint`). Never floats. Rounding comes from a rule.
- No statutory or policy value in code. Rates, ceilings, slabs, limits and grade entitlements come from `packages/rules` by effective date.
- Every table has `org_id`. Every query goes through the scope helper; permission checks live on the server and have tests.
- Records that change over time are effective-dated rows, not overwrites.
- "Today" is the organisation's date in its own time zone, computed on the server and passed to screens as data. Never take a date from UTC (`toISOString()` of the current instant) or let a screen invent its own default date. Tests must pass at any hour, including just after local midnight.
- Any status or money change: write an audit entry; use the approval engine; the creator cannot approve their own record.
- Aadhaar, PAN, bank numbers and salary: encrypted with the core helper, masked in UI, reveals logged. Never log them. Seed and test data use invented people only.
- UI: build screens from `packages/ui` components and the page patterns in `docs/DESIGN.md` §5. No raw colours, ad-hoc spacing or custom animation durations in feature code; use tokens and motion presets. Light and dark both checked.
- All user-facing text goes through translation keys (English at launch).
- Business logic lives in services, not in components or route handlers. `packages/payroll` and `packages/rules` stay free of database and network code.
- Tests are part of the package: unit tests for logic, one Playwright test for the main flow.

## Definition of done

Typecheck, lint and tests pass · permissions tested · design-system components and motion presets only · keyboard usable · light and dark checked · audit and approval wired · handoff note written.

## The gate (where each check runs)

- **Every push (GitHub, "Check"):** fresh database migrated from zero, `pnpm db:generate` changes nothing, lint, typecheck, all tests with real Postgres and MinIO, build. A package is not offered for merge until this is green on its head.
- **Per package (GitHub, "Browser tests"):** the browser groups the change affects. Put `[e2e]` in the last commit message of the push (or `[e2e: <groups>]`, or `[e2e: all]`). Pictures are not compared there; flows, keyboard paths and accessibility checks are.
- **Per batch or nightly (GitHub):** all browser groups, 02:00 IST when `main` changed that day, or by hand from the Actions page. (Nightly only while the repository is public.)
- **Still on the laptop, in a slot:** picture comparison and new baselines (`<group>` and `<group>-phone` of the groups a batch touched, `--update-snapshots=none`; baselines are macOS only), the performance limits (`orgchart-perf`, `pipeline-perf`), pinned-date runs of the whole chain before a release, and anything exploratory. A run that spans a sleep still does not count.
- A session does not rerun on the laptop what GitHub already ran green on the same commit.
