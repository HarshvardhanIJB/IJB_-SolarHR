# SolarHR

HR platform for the salaried staff of an Indian solar EPC company: position-led hiring, candidate portal, onboarding, attendance, leave, payroll and statutory compliance, expenses, performance. Fixed-term employees on the company's own payroll are in scope. Site labour, contractors and contractor-supplied workers are out of scope.

## If you are a sub-chat

You have one work package. Read your brief, the handoff notes it names, and only the files it lists. Do not read `docs/MASTER_PLAN.md` or `docs/FEATURES.md` unless the brief says so. Stay inside the folders your brief assigns. If you need a change in shared contracts (`packages/db` shared tables, `packages/core`, `packages/rules` public API, `packages/ui`) or another module, stop and report it instead of editing.

Finish by writing `docs/handoffs/WP-<id>.md` (max 20 lines): what exists, exported functions/routes, tables added, deviations from the brief, anything left open.

## Stack

TypeScript · Next.js App Router + tRPC + zod · Tailwind CSS + Radix + Motion (in `packages/ui`) · PostgreSQL + Drizzle · pg-boss jobs · S3-compatible files · Better Auth · Vitest + Playwright. Exact versions are pinned in the `package.json` files; details in `docs/handoffs/WP-00.md`.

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
