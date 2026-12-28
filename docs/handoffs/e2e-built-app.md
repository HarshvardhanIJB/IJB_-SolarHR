# Browser tests on GitHub: the `demo` group opens a built app

Branch `claude/e2e-built-app`, cut from `claude/landing-8` (`a8c58ea9`), 25 Dec 2026. Workflow and Playwright config only; no product or test code.

- **Why:** `e2e/demo/demo.spec.ts` "every listed role gets in" timed out on landing-8 and on two heads of the opening-pay branch. A dev server compiles each screen when it is first opened; on a loaded runner the first sign-in page passed the 15 seconds the tests wait. The same cause made the demo sweep miss its 60 seconds ([sweep-compile-cache.md](sweep-compile-cache.md)).
- **What changed in `.github/workflows/e2e.yml`:** a `build` job runs `next build` once, in demo mode and into `.next-demo`, as `Dockerfile.web` builds the hosted demo site, only when `demo` is chosen. The lane that holds `demo` unpacks it and runs that group with `E2E_BUILT_APP=true`. No other group gets the switch, and a run at a pinned date does not either.
- **What changed in `apps/web/playwright.config.ts`:** with `E2E_BUILT_APP=true` the demo server is started with `next start`, and the development settings the seed used are read from `mergeEnvSource` in `packages/core/src/env.ts`, because a production server has no defaults. Unset, nothing changes. These lines are the ones proven on `claude/sweep-built-app`.
- **Cost:** the lane that holds `demo` waits for the build, 8 to 14 minutes in the measurements so far. Lanes without `demo` in a run that chose it wait too.
- **Not here, on purpose:** the sweep's lanes (they move with `claude/sweep-built-app-on-main`, which also lets the pinned date into a production server: [sweep-built-app.md](sweep-built-app.md)), the plain build for the ordinary groups, and the seventeen groups that read the candidate code file or set a module test clock. Those hooks are switched off in production by design; opening them is the owner's decision.
- **Still started and unused by `demo`'s own server:** the dev server on port 3100.

## Next, a few groups at a time

A plain build (demo mode off) beside the demo-mode one, then the groups that use neither hook, each seen green on the built app before its dev-server run goes. The sweep is carried onto this as `claude/sweep-built-app-on-main`: the build job, the switch and the config lines are shared.
