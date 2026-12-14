-- Payroll release races: a held row is released by one run at most. From now on cancelling a run
-- takes its releases off (inside the cancel, audited); rows of runs cancelled before this migration
-- still carry theirs, which pay nothing, so they are taken off here first (hand-written).
UPDATE "payroll_run_people" SET "releases_row_id" = NULL
 WHERE "releases_row_id" IS NOT NULL
   AND "run_id" IN (SELECT "id" FROM "payroll_runs" WHERE "status" = 'cancelled');--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_rp_release_once_uq" ON "payroll_run_people" USING btree ("releases_row_id") WHERE "payroll_run_people"."releases_row_id" is not null;
