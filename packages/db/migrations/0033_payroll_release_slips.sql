ALTER TABLE "payroll_payslips" DROP CONSTRAINT "payroll_payslips_uq";--> statement-breakpoint
ALTER TABLE "payroll_payslips" ADD COLUMN "released_from_run_id" uuid;--> statement-breakpoint
ALTER TABLE "payroll_payslips" ADD CONSTRAINT "payroll_payslips_released_from_run_id_payroll_runs_id_fk" FOREIGN KEY ("released_from_run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payslips" ADD CONSTRAINT "payroll_payslips_uq" UNIQUE NULLS NOT DISTINCT("run_id","person_id","released_from_run_id");