# SolarHR

HR platform for the salaried staff of an Indian solar EPC company. pnpm modular monolith.

**Before editing code, installing anything or using Docker, read [docs/CONVENTIONS.md](docs/CONVENTIONS.md)** (shared-machine limits, sub-chat rules, coding rules, definition of done).

## Commands

Run everything through `pnpm` (it supplies the pinned Node).

```bash
pnpm --filter <pkg> exec vitest run <path/to/test> --reporter=dot   # targeted test, path relative to the package
pnpm --filter <pkg> exec tsc --noEmit                                # type check one package
pnpm check          # typecheck + lint (ESLint, Prettier check) + test
pnpm typecheck
pnpm lint
pnpm format         # rewrites files
pnpm test           # Vitest, all projects
pnpm build          # next build
pnpm test:e2e       # Playwright; see Checks (slots only)
pnpm dev            # web + worker
pnpm db:up          # Postgres and MinIO (solarhr compose project only)
pnpm db:down
pnpm db:generate
pnpm db:migrate
pnpm db:seed
```

`<pkg>` is the `name` in that package's `package.json`, for example `@solarhr/payroll` or `@solarhr/module-leave`.

## Checks

- Run the tests for what you changed, once: `pnpm --filter <pkg> exec vitest run <path/to/test> --reporter=dot` and `pnpm --filter <pkg> exec tsc --noEmit`.
- Run the full suite, `pnpm check`, once at the end. GitHub "Check" runs the same plus `pnpm build` on every push, so do not rerun here what it ran green on the same commit.
- Don't benchmark, compare old and new, or re-run passing tests unless I ask.
- Browser tests run on GitHub, not on the laptop: put `[e2e]`, `[e2e: <groups>]` or `[e2e: all]` in the last commit message of a push. Run `pnpm test:e2e` here only in a machine slot, for screenshot comparison, speed limits (`orgchart-perf`, `pipeline-perf`) and pinned-date runs; never Lighthouse scripts. Run `pnpm build` locally only when asked. Details: "The gate" in [docs/CONVENTIONS.md](docs/CONVENTIONS.md).

## Core Domain Invariants

- Money is strictly integer paise (never floats).
- `packages/payroll` and `packages/rules` must remain 100% pure (zero database or network imports).
- Position, person, and employment are separate effective-dated records; statutory values live in rule packs, never hardcoded.
- Aadhaar, PAN, bank, and salary fields must stay encrypted/masked; status/money changes require audit logs and separate-user approval.

## Workspace map

| Path | Holds |
| --- | --- |
| `apps/web` | Next.js UI and tRPC API |
| `apps/worker` | pg-boss background jobs |
| `packages/core` | auth, scope, audit, approvals, encryption, documents |
| `packages/db` | Drizzle schema and migrations |
| `packages/ui` | design tokens, components, patterns |
| `packages/rules` | effective-dated rule packs (pure) |
| `packages/payroll` | calculation engine (pure) |
| `packages/modules/*` | one folder per module: services and tests |

## Read only when the task needs it

- Architecture, module map and phases: [docs/MASTER_PLAN.md](docs/MASTER_PLAN.md) (sub-chats: only if the brief says so)
- UI tokens and page patterns: [docs/DESIGN.md](docs/DESIGN.md)
- Hosting and release: [docs/DEPLOY.md](docs/DEPLOY.md)

## Planning and model handoff

- Keep planning sessions brief. Write the execution checklist to `PROGRESS.md` (git-ignored) so the user can `/clear` and switch models for execution.
- When starting execution, read `PROGRESS.md` first and tick items as they finish.

## Delegation

- Do small searches and single checks yourself. Use `scout` for searches across many files (migrations are in `packages/db/migrations/`) and `verifier` for long runs such as `pnpm check`.
- Before `reviewer`, write the change to `.claude/review.diff` and name any new files; it cannot run commands.

## Scope

- Do what I asked. If you notice other work worth doing, list it at the end and leave it alone.
