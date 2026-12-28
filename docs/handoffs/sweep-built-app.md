# Demo sweep on GitHub: it now opens a built app

First built on `claude/sweep-built-app` (cut from main `68ae84b8`, 25 Dec 2026, proving run `5be164f`), then carried onto main once the `demo` group's built app had landed ([e2e-built-app.md](e2e-built-app.md)): the build job, the `E2E_BUILT_APP` switch and the config lines below came in with that. `claude/sweep-built-app-on-main` (28 Dec 2026) adds the sweep's lanes, the pinned date and the slowest-screens print. The fixes for the lines the sweep found are the small-fixes session's five commits on `claude/sweep-findings`; they are not on this branch, because two of them now conflict with main in product code (`packages/modules/offers/src/views.ts`, where main has since added extension approvals, and `packages/modules/demo/src/story/chapters/joiners.ts`). Follows [sweep-compile-cache.md](sweep-compile-cache.md): neither setting of the dev server's compile cache stopped a screen missing its 60 seconds, because the cause was `next dev` compiling each screen when it is first opened. The sweep's lanes, its 60 s page limit, no retry and the allow-list are unchanged.

## What changed

- **`.github/workflows/e2e.yml`:** a `build` job runs `next build` once for the run, in demo mode and into `.next-demo`, as `Dockerfile.web` builds the hosted demo site. It packs the build with `tar` (40 MB) and every sweep lane unpacks it. Sweep lanes get `E2E_BUILT_APP=true`; no other lane does.
- **`apps/web/playwright.config.ts`:** with `E2E_BUILT_APP=true` the demo server is started with `next start` instead of `next dev`. Unset (the laptop, every other group), nothing changes.
- **`apps/web/e2e/pin-date/preload.mjs`:** the pinned date is let into a production server on three conditions (below), such a server prints the date it reads, and the storage signer is recognised by method name as well as by file name (a built app's stack names only its own bundles).
- **`apps/web/e2e/demo/sweep.spec.ts`:** each sign-in also prints its three slowest screens when it passes.
- **`apps/web/src/pin-date-preload.test.ts`:** new; runs the real helper under each condition.

## The pinned date in a production server

`preload.mjs` used to switch itself off whenever `NODE_ENV` was `production`. It now moves a production server's clock only when all three hold:

1. `E2E_BUILT_APP=true`, set only by the workflow.
2. `DEMO_MODE=true`: invented data only, and a demo server refuses a database not marked as a demo one.
3. `APP_URL` is on the machine itself (`localhost`, `127.0.0.1` or `[::1]`). A hosted site has its public address there, and sign-in is refused from any other, so no site people can reach meets this.

A deployment would also have to load the file on purpose through `NODE_OPTIONS` and set the two `E2E_PIN_*` values. How this was made sure: the new test starts Node with the real file and checks the year it reads with each condition missing in turn, a wrong switch value, a public address, an address that only starts with `localhost`, and no address. It is green in Check on GitHub.

## The settings a production server does not default

A production server stops at start-up, naming what is missing (`packages/core/src/config-check.ts`). The demo database is seeded by the release step as a development process, so the built server needs the very values that step used, or it could not read what the seed encrypted. The config reads them from `mergeEnvSource` in `packages/core/src/env.ts` (`developmentDefaults`) and repeats none:

| Setting | Comes from |
| --- | --- |
| `APP_URL`, `DATABASE_URL` | the config, per server (port 3101 and the `_demo` database) |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | the workflow's `env`, the committed development values |
| `S3_REGION`, `S3_FORCE_PATH_STYLE`, `AUTH_ORG_SLUG`, `SEED_PASSWORD` | `developmentDefaults` |
| `BETTER_AUTH_SECRET`, `FIELD_ENCRYPTION_KEYS`, `BLIND_INDEX_KEY` | `developmentDefaults`; development-only values, already in the repository |
| `DEMO_MODE`, `SITE_PASSWORD`, `NEXT_DIST_DIR` | the config's demo server, as before |

Nothing is needed from the owner on GitHub: no secret, no repository setting.

## The proving run (`5be164f`, all 18 lanes)

| Sign-ins | Normal date | Six weeks on | Slowest screen | Least free memory |
| --- | --- | --- | --- | --- |
| admin | failed, 15.5 min | failed, 18.4 min | 2.5 s | 11.5 GB |
| director | failed, 16.1 min | failed, 13.2 min | 2.6 s | 11.0 GB |
| hradmin | failed, 17.6 min | failed, 19.3 min | 2.6 s | 11.6 GB |
| hrexec | failed, 17.6 min | failed, 14.4 min | 2.8 s | 11.3 GB |
| interviewer itsupport | passed, 9.1 min | passed, 9.8 min | 2.4 s | 11.0 GB |
| manager employee | failed, 13.6 min | failed, 13.8 min | 2.6 s | 10.8 GB |
| officeadmin former candidate | passed, 10.7 min | passed, 11.6 min | 2.4 s | 10.8 GB |
| payroll | failed, 13.5 min | failed, 12.8 min | 2.3 s | 11.3 GB |
| payrollexec | failed, 14.3 min | failed, 13.5 min | 2.5 s | 11.3 GB |

- **No lane failed on time or memory.** Every failure is a line the allow-list does not name: [sweep-built-app-findings.md](sweep-built-app-findings.md). The allow-list was not touched in that run; the small-fixes session then settled each line on `claude/sweep-findings`, and a later run on that work (`be654e0`) left one line, a red "It cannot be computed yet" banner on Hetal Demo-Mehta's settlement page.
- **Longest page load in the run:** 2.8 s. Under the dev server a first visit took 15 to 29 s and one load in a run passed 60 s.
- **Memory:** no process went above 1.4 GB, and that was the unused dev server on port 3100. The built server was about 0.8 GB wherever a sample names it. Runners have 16 GB; under the dev server they fell to 0.3 GB free.
- **The later date held.** Each "six weeks on" server printed the date it read: 5 February 2027, 10:02 to 10:04 India time (`2027-02-05T04:32Z` to `04:34Z`), on a runner whose real clock read 25 December 2026. That is 42 days on.
- **The build:** the job took 10.7 and 14.3 minutes in two runs; the lanes start after it. When the sweep is chosen (nightly, `[e2e: all demo-sweep]`), the other lanes wait for it too.

## The 404 that was unexplained

In the cache-off run, `manager` (six weeks on) failed once on `approvals.request.get | 404`, booked to `/staff/hiring/analytics`. On the built app the same request fails every time, on `/staff/hiring/offers/[applicationId]`, for manager, payroll and payrollexec: the offer page asks for an approval request the sign-in may not open. The sweep books a failed request to the screen that is open when the answer arrives, so under the slow dev server it was booked to the next screen, once. It is in the findings file for the demo session; whether the page should stop asking or the sweep should expect it is not decided here.

## Why the dev sweep never saw these lines (two readings, neither confirmed)

**First reading, after the four-lane trial, no longer held:** under the dev server pages were often still loading when the sweep looked for links, so it met records in a different order and opened a different "first record of each kind". It fits the candidate page (the allow-list names Gaurav Demo-Bhatt, the built app opens Hema Demo-Iyengar) but not the five record screens the allow-list has no entry for at all, and the sweep's wait for a page (hydrated, no loading placeholder, no API request for half a second) is careful.

**Second reading, the one held now:** for a list without record links the sweep clicks the first row and then waits: 0.8 s, then until the page is quiet, about 4 s in all when nothing else is loading. If the address has not changed by then, it moves on. Under the dev server the record's route had to compile first, which took 15 to 29 s, so the address changed too late and the record page was never read. The built app answers in under a second, so the record page is read. Three things fit this: the allow-list has no entry at all for five of the six record screens in the findings; the one line that says where it was linked from says "first row of /staff/hiring/openings"; and the built app opened 2 to 12 more screens per sign-in than the dev run on `claude/landing-1` (which had fewer packages, so the counts alone prove nothing).

To show it from one dev-sweep log: have `openFirstRow` print, when a click neither changes the address nor opens a panel, the list it was on, and look at the address again ten seconds later. A line such as "first row of /staff/organisation/positions: nothing after 4 s; later at /staff/organisation/positions/…" in a dev log settles it. If it is so, the old sweep was blind to every record page reached by a row click on a cold server, and its green runs did not cover them.

## Follow-ups, not started

1. **The unnamed lines:** the sweep lands only when every lane is green, so the findings fixes must be brought onto main first (see the top), with whatever the latest run still lists.
2. **The unused dev server on port 3100** is still started in every sweep lane. It holds 1.0 to 1.4 GB; the time it costs was not measured (under a minute, by the ages of the processes in the memory samples). Nothing in the sweep calls it. Skipping it needs a condition in the Playwright config; the lane's "Fresh database, migrated and seeded twice" step serves only that server and could go with it.
3. **The `demo` and `demo-tour` groups** use the same build since `claude/e2e-built-app`; at a pinned date they still open a dev server, not having been run at one against a production server.
4. **The wait after a first-row click** would still miss a record page that takes over four seconds on any server. Waiting for the address to change, with a limit, would close that.
