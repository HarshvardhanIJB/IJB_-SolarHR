# Demo sweep on GitHub: the compile cache, tried and taken back out

Branch `claude/sweep-compile-cache`, cut from `claude/landing-1`, 25 Dec 2026. One change stays; one was tried on a proving run and removed.

- **Stays:** the failure annotation in `.github/workflows/e2e.yml` drops the repeated "Reduced Motion" line before it takes the last 45 lines.
- **Tried and removed:** `E2E_NO_DEV_CACHE=true` in the workflow, read in `apps/web/next.config.ts` to set `experimental.turbopackFileSystemCacheForDev: false`. It is in commit `bdfffde` if wanted again.
- **What the cache-off run showed:** no cache write or compaction in any lane that reported. Longest page load 13.6 s (`/staff/sign-in`); no page over 15 s. Most lanes that passed were a few minutes shorter.
- **Why it was removed:** the demo server now kept everything in memory. It reached 12.3 to 12.9 GB in every long lane and left 0.3 to 0.9 GB free of 16. Only 9 of 18 lanes passed: 6 ran into the 60-minute limit and 2 were killed (exit 143), all among admin, hradmin, hrexec, director and payroll, the sign-ins that open the most screens. Those 8 left no figures at all.
- **With the cache on** (the run before, on `2904272`): the server peaked at 8.8 to 10.4 GB with 5.8 GB or more free, and 17 of 18 lanes passed; one load waited behind a compaction.
- **So neither setting is the fix.** The cause is `next dev` compiling each screen when it is first opened.
- **Also seen, not a timeout:** `manager` (six weeks on) failed on `request failed | /staff/hiring/analytics | approvals.request.get | 404`, with 0.9 GB free. Not looked into.

## Follow-ups, not started

1. **Sweep a built app** (`next build`, then `next start`). Settle first: the pinned date (`apps/web/e2e/pin-date/preload.mjs`) switches itself off when `NODE_ENV` is `production`, so "six weeks on" needs another way in; a production server has no default settings, so the workflow must supply every variable; whether demo sign-in and its cookies work over `http://localhost` in production mode; and whether to build once and share it (a build is about 4.5 minutes) or build in every lane.
2. **The unused server on port 3100.** `apps/web/playwright.config.ts` always starts the main server; the sweep only uses the demo one on 3101. It holds about 1 GB. Settle first: the switch goes in the Playwright config, and that nothing in the sweep or its preparation calls port 3100.
3. **If the dev server stays:** split the five big sign-ins across two jobs each. Settle first: the sweep opens one person's screens in one test, so the spec must be able to take a share of the list.
