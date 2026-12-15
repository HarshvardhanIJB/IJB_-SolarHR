# Release slip in a regular run (payroll-outputs)

- **Defect:** `selectRelease` puts `releases_row_id` on the person's own row when they are paid in the releasing run. `createSlips` only made a release slip for rows of mode `release`, so held pay released in a regular run (or on a one-off row of a supplementary run) reached the bank and the register but appeared on no payslip. Later slips' year-to-date figures left that pay out too. This dates from WP-33; the hardening work (one release per hold) did not touch it.
- **Now:** the release slip is due for every included row that pays a release (`releaseSlipDue`: `releasedFromPeriod` set), in any mode, when the run is paid. It is the same slip as on the supplementary path:
  - kind `supplementary`, for the held month's period;
  - the held month's lines and totals from that month's register row;
  - "This payslip releases pay that was held from …";
  - no tax summary (the run's tax summary belongs to its own period);
  - its year to date is the held month's own tax year (the start and end the held run's tax sheet stored): that year's slips locked earlier, plus this one;
  - its document title and file name say "held pay released", and the run's slip list marks it with its month.

  The slip for the run's own month is unchanged, made at lock. Statutory attribution stays with the held month: the held row's lines are counted in that month, and release rows carry none.
- **Schema:** `payroll_payslips.released_from_run_id` (nullable, references `payroll_runs`). The unique key is now `(run_id, person_id, released_from_run_id)`, NULLS NOT DISTINCT, so a run holds at most one slip of its own and one release slip per person. Release slips made before this have null there and are the only slip of a release-only row; `createSlips` treats them as made. Migration `0033_payroll_release_slips` drops the old key, adds the column and its foreign key, and adds the key as `UNIQUE NULLS NOT DISTINCT`. It was checked on a database that already held a payslip.
- **Missing held register row:** the release slip is not made. `createSlips` returns the person in `waiting` and still makes everyone else's slips. The sweep keeps `slips_pending` set and records `RELEASE_SLIP_WAITING` on `payroll_outputs`, and `WhenOutputsReady` (run-outputs-nav.tsx) shows a warning above every outputs page of the run. The next pass that finds the row makes the slip and clears both.
- **Notices:** they go to the login recorded on the slip, naming the slip's month (the held month). Core `notify` skips a login that is not `active`. A leaver keeps an active login (with `former_employee`, which includes `payroll.payslip.own`) until offboarding's access window ends; a release paid after that reaches no one, without a message.
- **Kit:** `lockAugust(st, { alsoHold })`, `lockSeptember(st, { releaseHeld, beforeRun })` (releases every hold), `lockOctober(st)` and `lockSupplementary(st, { releaseOnOneOff })` in `payroll-outputs/src/testing.ts`.
- **Tests:** `release-slips.int.test.ts`.
  - A: Dev is paid for September and August is released on the same row: two slips, August named. Fails on main.
  - B: Dev left on 31 August, so the release is a row of its own: one release slip. Passes on main, as a guard.
  - In both, each payable person's slips add up to register net and bank amount to the paisa.
  - Year to date:
    - October made after the release slip counts August exactly once.
    - October made before September is paid (story C) counts September and October only, which is right as of then: nothing had been paid for August. Its figures stay as made.
    - A slip's year to date is the sum of the person's slips locked earlier in the tax year, so the release slip, which has the releasing run's lock time, counts from the next run on.
    - Across a tax year (pure tests in `pure/payslip.test.ts`): March held, released in April and in a June supplementary run, counts March's year only. The demo rule packs cover August to October 2026, so there is no database test across a year.
  - Also tested:
    - the two documents of one person's two slips;
    - each person opening their own release slip (employed and left) and being told, the held month named;
    - a missing held register row (D);
    - a release on a supplementary one-off row (F);
    - an older release slip without the held run recorded, not made twice.
- **Seeds and demo:** nothing on main makes a hold released in a regular run. The payroll and payout browser setups release through a supplementary run, onto a release-only row, so no picture or count changes.

## Before any live use (decided, not yet done)

There is no live data now; the hosted demo is rebuilt from seeds. A database used before this fix may hold releases with no slip.
- **Find them:** included `payroll_run_people` rows with `releases_row_id` set and `mode` not `release`, in a paid run, with no `payroll_payslips` row for that run and person whose `released_from_run_id` is set.
- **Complete them:** an audited one-off action, run by someone with `payroll.payslip.regenerate`.
  - Set `slips_pending = true` on `payroll_outputs` for those runs. The worker's next sweep makes the missing release slips from the stored register rows (nothing is recomputed) and notifies the person as usual.
  - Audit each slip as `payroll.payslip.release_completed` (run, person, held run), plus one summary entry naming the runs.
  - The same pass may set `released_from_run_id` on older release-only slips; the code does not need it.
- **Not corrected by this:** later slips made before the completion keep a year to date without the held month, because reissuing re-renders stored figures. List them to HR; correcting them would be a separate decision.
