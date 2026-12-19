CREATE TABLE "period_close_overtime_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"period_id" uuid NOT NULL,
	"ran_by" uuid,
	"ran_at" timestamp with time zone DEFAULT now() NOT NULL,
	"people_count" integer NOT NULL,
	"no_shift_people" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "period_close_overtime_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "period_close_overtime_runs" ADD CONSTRAINT "period_close_overtime_runs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_overtime_runs" ADD CONSTRAINT "period_close_overtime_runs_period_id_period_close_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."period_close_periods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "period_close_overtime_runs_period_idx" ON "period_close_overtime_runs" USING btree ("org_id","period_id","ran_at");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "period_close_overtime_runs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("period_close_overtime_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("period_close_overtime_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON period_close_overtime_runs FROM solarhr_app;
