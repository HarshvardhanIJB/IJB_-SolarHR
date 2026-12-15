-- WP-39: a payroll run person paid after their employment ended (one-off items only, computed in the
-- engine's after-exit mode). Set only when a former employee is added to a supplementary run.
ALTER TABLE "payroll_run_people" ADD COLUMN "after_exit" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "payroll_run_people" ADD CONSTRAINT "payroll_rp_after_exit_ck" CHECK (not "payroll_run_people"."after_exit" or "payroll_run_people"."mode" = 'one_off');