CREATE TABLE "report_dashboard_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"dashboard_id" uuid NOT NULL,
	"role_id" uuid,
	"user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_dashboard_shares_role_uq" UNIQUE("dashboard_id","role_id"),
	CONSTRAINT "report_dashboard_shares_user_uq" UNIQUE("dashboard_id","user_id"),
	CONSTRAINT "report_dashboard_shares_one_ck" CHECK (num_nonnulls("report_dashboard_shares"."role_id", "report_dashboard_shares"."user_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "report_dashboard_shares" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "report_dashboards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"tiles" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "report_dashboards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "report_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"schedule_id" uuid,
	"report_id" uuid NOT NULL,
	"report_name" text NOT NULL,
	"status" text NOT NULL,
	"format" text NOT NULL,
	"row_count" integer,
	"truncated" boolean DEFAULT false NOT NULL,
	"error_code" text,
	"rights" text,
	"document_id" uuid,
	"ran_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_deliveries_status_ck" CHECK ("report_deliveries"."status" in ('ready', 'failed', 'expired'))
);
--> statement-breakpoint
ALTER TABLE "report_deliveries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "report_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"report_id" uuid,
	"frequency" text NOT NULL,
	"at_time" text NOT NULL,
	"week_day" integer,
	"month_day" integer,
	"format" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"paused_reason" text,
	"next_run_at" timestamp with time zone NOT NULL,
	"last_run_at" timestamp with time zone,
	"claimed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_schedules_frequency_ck" CHECK ("report_schedules"."frequency" in ('daily', 'weekly', 'monthly')),
	CONSTRAINT "report_schedules_format_ck" CHECK ("report_schedules"."format" in ('xlsx', 'csv')),
	CONSTRAINT "report_schedules_status_ck" CHECK ("report_schedules"."status" in ('active', 'paused')),
	CONSTRAINT "report_schedules_time_ck" CHECK ("report_schedules"."at_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	CONSTRAINT "report_schedules_day_ck" CHECK (("report_schedules"."frequency" <> 'weekly' or ("report_schedules"."week_day" is not null and "report_schedules"."week_day" between 1 and 7))
        and ("report_schedules"."frequency" <> 'monthly'
          or ("report_schedules"."month_day" is not null and "report_schedules"."month_day" between 1 and 31)))
);
--> statement-breakpoint
ALTER TABLE "report_schedules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "saved_report_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"role_id" uuid,
	"user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "saved_report_shares_role_uq" UNIQUE("report_id","role_id"),
	CONSTRAINT "saved_report_shares_user_uq" UNIQUE("report_id","user_id"),
	CONSTRAINT "saved_report_shares_one_ck" CHECK (num_nonnulls("saved_report_shares"."role_id", "saved_report_shares"."user_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "saved_report_shares" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "saved_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"dataset_id" text NOT NULL,
	"query" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "saved_reports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "report_dashboard_shares" ADD CONSTRAINT "report_dashboard_shares_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_dashboard_shares" ADD CONSTRAINT "report_dashboard_shares_dashboard_id_report_dashboards_id_fk" FOREIGN KEY ("dashboard_id") REFERENCES "public"."report_dashboards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_dashboard_shares" ADD CONSTRAINT "report_dashboard_shares_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_dashboard_shares" ADD CONSTRAINT "report_dashboard_shares_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_dashboards" ADD CONSTRAINT "report_dashboards_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_dashboards" ADD CONSTRAINT "report_dashboards_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_schedule_id_report_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."report_schedules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_report_id_saved_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."saved_reports"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_report_shares" ADD CONSTRAINT "saved_report_shares_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_report_shares" ADD CONSTRAINT "saved_report_shares_report_id_saved_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."saved_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_report_shares" ADD CONSTRAINT "saved_report_shares_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_report_shares" ADD CONSTRAINT "saved_report_shares_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_reports" ADD CONSTRAINT "saved_reports_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_reports" ADD CONSTRAINT "saved_reports_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "report_dashboards_owner_idx" ON "report_dashboards" USING btree ("org_id","owner_id");--> statement-breakpoint
CREATE INDEX "report_deliveries_owner_idx" ON "report_deliveries" USING btree ("org_id","owner_id","ran_at");--> statement-breakpoint
CREATE INDEX "report_deliveries_schedule_idx" ON "report_deliveries" USING btree ("schedule_id","ran_at");--> statement-breakpoint
CREATE INDEX "report_schedules_due_idx" ON "report_schedules" USING btree ("status","next_run_at");--> statement-breakpoint
CREATE INDEX "report_schedules_owner_idx" ON "report_schedules" USING btree ("org_id","owner_id");--> statement-breakpoint
CREATE INDEX "saved_reports_owner_idx" ON "saved_reports" USING btree ("org_id","owner_id");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "report_dashboard_shares" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("report_dashboard_shares"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("report_dashboard_shares"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "report_dashboards" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("report_dashboards"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("report_dashboards"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "report_deliveries" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("report_deliveries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("report_deliveries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "requester_only" ON "report_deliveries" AS RESTRICTIVE FOR ALL TO "solarhr_app" USING (nullif(current_setting('app.user_id', true), '')::uuid is null or "report_deliveries"."owner_id" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK (nullif(current_setting('app.user_id', true), '')::uuid is null or "report_deliveries"."owner_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "report_schedules" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("report_schedules"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("report_schedules"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "requester_only" ON "report_schedules" AS RESTRICTIVE FOR ALL TO "solarhr_app" USING (nullif(current_setting('app.user_id', true), '')::uuid is null or "report_schedules"."owner_id" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK (nullif(current_setting('app.user_id', true), '')::uuid is null or "report_schedules"."owner_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "saved_report_shares" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("saved_report_shares"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("saved_report_shares"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "saved_reports" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("saved_reports"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("saved_reports"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- WP-61a hand-written block: re-append after regenerating.
-- A delivery is a record of what was sent: the application never deletes one.
REVOKE DELETE, TRUNCATE ON report_deliveries FROM solarhr_app;
--> statement-breakpoint
-- A scheduled report's file is the company's own (documents/person-links.ts). A type the hold
-- function does not know counts as held by any person's legal hold, so the file could never be
-- removed while one stood. A migration that lands first and replaces this function must be merged
-- into the list here.
CREATE OR REPLACE FUNCTION document_owner_is_mapped(p_type text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT p_type IN (
     'assets.asset', 'assets.report', 'attendance.check_in', 'attendance.punch', 'benefits.card', 'benefits.proof',
     'core.legal_entity', 'expenses.bill', 'expenses.voucher', 'joining.person', 'joining.policy', 'learning.attempt',
     'learning.certification', 'learning.course_item', 'leave.request',
     'offboarding.exit_letter', 'offers.offer', 'onboarding.case', 'payroll.bank_file',
     'payroll.outputs', 'payroll.payslip', 'payroll.register', 'people.change_request',
     'people.employee', 'people.person', 'pettycash.draft', 'recruitment.assessment',
     'recruitment.background_check', 'recruitment.resume_upload', 'reports.delivery', 'reports.export',
     'settlements.bonus_run', 'settlements.settlement', 'statutory.filing', 'statutory.muster',
     'statutory.obligation', 'statutory.register', 'tax.declaration', 'vault.export')
$$;
