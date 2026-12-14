# Release slip in a regular run (payroll-outputs)

- **Defect:** `selectRelease` puts `releases_row_id` on the person's own row when they are paid in the releasing run. `createSlips` only made a release slip for rows of mode `release`, so held pay released in a regular run (or on a one-off row of a supplementary run) reached the bank and the register but appeared on no payslip. Later slips' year-to-date figures left that pay out too. This dates from WP-33; the hardening work (one release per hold) did not touch it.
- **Now:** the release slip is due for every included row that pays a release (`releaseSlipDue`: `releasedFromPeriod` set), in any mode, when the run is paid. It is the same slip as on the supplementary path:
  - kind `supplementary`, for the held month's period;
  - the held month's lines and totals from that month's register row;
  - "This payslip releases pay that was held from …";
  - no tax summary (the run's tax summary belongs to its own period).

  The slip for the run's own month is unchanged, made at lock. Statutory attribution stays with the held month: the held row's lines are counted in that month, and release rows carry none.
- **Schema:** `payroll_payslips.released_from_run_id` (nullable, references `payroll_runs`). The unique key is now `(run_id, person_id, released_from_run_id)`, NULLS NOT DISTINCT, so a run holds at most one slip of its own and one release slip per person. Release slips made before this have null there and are the only slip of a release-only row; `createSlips` treats them as made. **Migration 0032 is still to be generated** (`pnpm db:generate`) at the start of the next machine slot.
- **Kit:** `lockSeptember(st, { releaseHeld, beforeRun })` in `payroll-outputs/src/testing.ts`.
- **Tests:** `release-slips.int.test.ts`.
  - A: Dev is paid for September and August is released on the same row: two slips, August named. Fails on main.
  - B: Dev left on 31 August, so the release is a row of its own: one release slip. Passes on main, as a guard.
  - In both, each payable person's slips add up to register net and bank amount to the paisa.
- **Existing data:** a paid run with a release on a `full` or `one_off` row has no release slip for that person. The data can complete it without recomputation, but it needs an agreed, audited action (see the report). No data fix is written.
