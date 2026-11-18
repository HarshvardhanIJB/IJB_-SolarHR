# SolarHR

Monorepo for the SolarHR platform. Project rules are in `CLAUDE.md`.

## Prerequisites

- **pnpm 10 or newer** on your PATH (`brew install pnpm`, or `corepack enable`). The version pinned in `package.json` (`packageManager`) is fetched automatically.
- **Docker** (for PostgreSQL and MinIO in development).
- **No separate Node install is needed.** The project pins **Node 24.22.3** and pnpm downloads and uses it.

## Node

Node **24.22.3** (24 LTS) is managed by pnpm, set by `use-node-version` in `.npmrc` and mirrored in `.node-version` and `engines.node`. pnpm stores it under `~/Library/pnpm/nodejs/24.22.3` on macOS (`$PNPM_HOME/nodejs` elsewhere) and downloads it on the first `pnpm install`. Your machine's default `node` is not touched.

**Run every command through `pnpm`** (`pnpm test`, `pnpm exec <tool>`, `pnpm node <file>`). Running `node`, `npx` or a tool binary directly uses your default Node; the root, web and Playwright configs refuse to start with the wrong Node and say so. `pnpm install` also fails on the wrong Node (`engine-strict`). To change the version, update `.npmrc`, `.node-version` and `engines.node` together.

## Setup

```bash
pnpm install
cp .env.example .env   # optional: development defaults apply without it
pnpm e2e:install       # one-time: downloads the Chromium build used by Playwright
pnpm db:up             # PostgreSQL on :5433, MinIO on :9000 (console :9001)
pnpm db:migrate
pnpm dev               # web on http://localhost:3000, plus the worker
```

PostgreSQL uses host port **5433** because a local PostgreSQL often holds 5432.

## Commands

| Command                       | What it does                                           |
| ----------------------------- | ------------------------------------------------------ |
| `pnpm dev`                    | Next.js dev server and the pg-boss worker              |
| `pnpm build`                  | Production build                                       |
| `pnpm typecheck`              | TypeScript (strict) in every package                   |
| `pnpm lint`                   | ESLint and Prettier check                              |
| `pnpm format`                 | Prettier write                                         |
| `pnpm test`                   | Vitest, all packages                                   |
| `pnpm test:e2e`               | Playwright smoke test (starts its own server on :3100) |
| `pnpm check`                  | typecheck + lint + test                                |
| `pnpm db:up` / `pnpm db:down` | Start / stop PostgreSQL and MinIO                      |
| `pnpm db:generate`            | Generate a drizzle-kit migration from the schema       |
| `pnpm db:migrate`             | Apply migrations                                       |
