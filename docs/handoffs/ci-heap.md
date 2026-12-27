# The web type check and the build ran out of heap on GitHub

Branch `claude/ci-heap`, cut from main `17991196`, 27 Dec 2026. Workflow files, `Dockerfile.web` and notes; no product or test code, no check skipped, split or weakened.

## What happened

On the offer-letters branch (`6d216e1d`, which contains main) the web type check died after 787 s with "JavaScript heap out of memory" at about 4,076 MB, and both `next build` jobs ended "Failed" after 17 minutes. Main itself still passed. The app had reached Node's default heap limit on a 15 GB runner (about 4 GB), and one more feature tipped it over. That the two builds failed for the same reason is an inference: `next build` type checks the app in a process of its own, and the logs' last lines do not name the cause.

## What changed

| Where | Change |
| --- | --- |
| `.github/workflows/check.yml`, job "Lint, typecheck" | `NODE_OPTIONS: --max-old-space-size=8192` |
| `.github/workflows/check.yml`, job "Build" | the same |
| `.github/workflows/e2e.yml`, job "Build the app (demo mode)" | the same |
| `Dockerfile.web`, build stage | 4096 raised to 8192 |
| `docs/DEPLOY.md` | the build's memory needs, corrected |

**Why 8 GB.** It is twice what the type check needs today and about half of the runner's 15 GB. It is a ceiling, not a reservation: a process uses only what it needs. In the lint job, pnpm runs up to four packages' type checks side by side; only web's is large, and it runs near the end, so the rest of the machine is enough for its neighbours. In the build jobs, the compile step (Turbopack) keeps its memory outside this heap and needs the other half. A higher ceiling would let the type check and the compile step together pass what the runner has; a lower one would be reached again within a few features.

**No other job needs it.** The test jobs and the browser lanes do not type check or build; the browser lanes' development servers size their own heap.

## The hosted site

`Dockerfile.web` builds the hosted site, whether Railway builds it or the "Dev site images" workflow does. Its build stage capped the heap at 4096 MB, which is the limit the type check has now passed, so the next build of the site would have failed the same way. This branch raises it to 8192. The running server's own limit (320 MB, set in a later stage) is untouched.

**For the owner, nothing to change in Railway's settings.** But Railway's own builder may not have the memory: how much the free plan gives a build was never established. If the next deploy's build log ends with `JavaScript heap out of memory` or the build is killed, build the images on GitHub instead: Actions → "Dev site images" → Run workflow (leave "demo mode" ticked), as `docs/DEPLOY.md` says under "If the build fails on Railway". If the site is already deployed from those images, a redeploy needs that workflow run again in any case.

## Why the web type check costs 4 GB and 13 minutes (from reading, nothing measured)

- **One program holds almost everything.** `apps/web/tsconfig.json` includes every `.ts` and `.tsx` under the package: 1,261 source files (192,000 lines) and also the 336 browser-test files (46,000 lines, with a 2,877-line `playwright.config.ts`).
- **Every workspace package is read as source, again.** The 45 packages export `./src/index.ts`, not built declarations, and there are no project references. So web's program pulls in most of the 2,017 package files (442,000 lines) and checks them a second time; each was already checked in its own package's run. `skipLibCheck` does not help, because these are not declaration files.
- **A few very large inferred types.** The tRPC router is one type inferred over 60 routers and about 1,400 procedures with their Zod inputs, and every screen that calls it instantiates part of it. The Drizzle schema's inferred table and query types are of the same kind.
- **Nothing is kept between runs.** `incremental` is on, but the runner starts with no build information.
- **`next build` then does it all a second time** in each build job.

## The real fix (a note for the board; not started)

1. **Measure first**, in a machine slot: `tsc --extendedDiagnostics` and `--generateTrace` on web, to see how much is file count and how much is the router's and the schema's types.
2. **Take the browser tests out of web's program:** their own `tsconfig` and their own type-check step. Cheap, and it removes about a fifth of web's own files.
3. **Check each package once:** project references with built declarations, so web reads each package's declarations instead of its source. This is the structural fix and the largest piece of work: package `exports` point at source today, and the development servers rely on that.
4. **Tame the largest inferred types:** explicit output types on the router's heaviest procedures, or the client's view of the router split by area, guided by step 1.
5. **The build's second type check** could be skipped in the browser workflow's build job, since Check type checks the same commit; the orchestrator asked for a measurement before that, and it has not been made.

Until one of these lands, the ceiling will need raising again as the app grows, and 8 GB is close to what a 15 GB runner can give a build.
