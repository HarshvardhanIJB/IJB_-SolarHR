# Small product fixes 4 (not a feature package)

**Dates.** The compensation test and the demo opening (`recruitment/src/seed.ts`) work from today. No other fixed day found that a real clock will overtake in tests. For the owner and CA: demo statutory packs end 31 Mar 2027.
Seeded `REQ/DEMO/0001` still says joining 15 Jan 2027: nothing refuses it (approved; offers default to today + 30), it only reads as past.
**Joining test.** Six joiners are made at once; one sweep claimed another's letter and five sweeps found nothing to do. `joining/src/letter-wait.ts` waits on the letter's own state. With a second, slow sweep claiming the letter first, the old fixture fails with the same message and the new one passes.
**Payroll cost leak.** A range report read every legal entity's runs. All runs now come through `lockedRuns` (`payroll-outputs/src/cost.ts`), inside the run and cost scopes. Other reports: no leak a starter role can reach.
**Also fixed.** Pipeline hook registers once. Edge bundle warning: the Node half of start-up is `apps/web/src/instrumentation-node.ts`. The offer SMS defect did not exist (the `_sms` template is picked and filled in); a test says so.
**Lock after a reopened rule.** A real site never locked such a run (the replay differs); `lockRun` now asks the rules gate first and says why. `payrollCanLock` (dead: it asked for every pack) is removed. One existing test changed: `rules-admin/src/studio.int.test.ts` called it, and now makes the same two assertions from `payrollBlockers`.
Seen: the send check reads codes saved at compute, so a field reopened between compute and send passes send and is refused at lock; `payroll_policy` versions are in neither check.
**Sweep timeout (`holiday-work`, phone).** `page.goto` 60 s, 21.7 minutes in; the page is cheap by its queries; cause not proven. Search that job's full log for "approaching the used memory threshold" (dev server restart).
A screen that fails to open is now reported with the minute, this load's and the slowest earlier screens' times, API calls still waiting, how `/api/health` answers and the Next processes' memory.
**Dependency cycle** (not changed). Only test dependencies; production dependencies are acyclic. `compensation` → `joining` (`revisions.int.test.ts:18`, `simplePdf`) and → `payroll-run` (`revisions`, `increments`, `review` int tests);
back: `joining` → `offers`, `compensation` (`conversion.ts:33,35`); `offers` → `compensation` (`compute.ts:14`). Cut: use `pdf-lib` for the fake letter and move those three test files into `payroll-run`.
