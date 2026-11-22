CREATE TABLE "period_close_adjustments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"period_id" uuid NOT NULL,
	"work_date" date NOT NULL,
	"milli_days" integer NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"effective_on" date,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "period_close_adjustments_status_ck" CHECK ("period_close_adjustments"."status" in ('pending', 'approved', 'rejected', 'withdrawn', 'sent_back')),
	CONSTRAINT "period_close_adjustments_days_ck" CHECK ("period_close_adjustments"."milli_days" > 0 and "period_close_adjustments"."milli_days" <= 1000)
);
--> statement-breakpoint
ALTER TABLE "period_close_adjustments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "period_close_confirmations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"signoff_id" uuid NOT NULL,
	"period_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "period_close_confirmations_signoff_person_uq" UNIQUE("signoff_id","person_id")
);
--> statement-breakpoint
ALTER TABLE "period_close_confirmations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "period_close_overtime" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"period_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"status" text NOT NULL,
	"requires_approval" boolean NOT NULL,
	"raw_minutes" integer NOT NULL,
	"counted_minutes" integer NOT NULL,
	"days" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"statutory" jsonb DEFAULT null,
	"policy_version_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"input_hash" text NOT NULL,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "period_close_overtime_period_person_uq" UNIQUE("period_id","person_id"),
	CONSTRAINT "period_close_overtime_status_ck" CHECK ("period_close_overtime"."status" in ('pending', 'approved', 'rejected', 'withdrawn')),
	CONSTRAINT "period_close_overtime_minutes_ck" CHECK ("period_close_overtime"."raw_minutes" >= 0 and "period_close_overtime"."counted_minutes" >= 0)
);
--> statement-breakpoint
ALTER TABLE "period_close_overtime" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "period_close_periods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"settings_id" uuid NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"cut_off_date" date NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"current_version" integer DEFAULT 0 NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"reopened_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "period_close_periods_entity_from_uq" UNIQUE("org_id","legal_entity_id","from_date"),
	CONSTRAINT "period_close_periods_status_ck" CHECK ("period_close_periods"."status" in ('open', 'verification', 'ready', 'closed', 'reopened')),
	CONSTRAINT "period_close_periods_dates_ck" CHECK ("period_close_periods"."to_date" >= "period_close_periods"."from_date")
);
--> statement-breakpoint
ALTER TABLE "period_close_periods" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "period_close_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"period_id" uuid NOT NULL,
	"group_key" text NOT NULL,
	"offset_days" integer NOT NULL,
	"recipient_user_id" uuid,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "period_close_reminders_uq" UNIQUE("period_id","group_key","offset_days")
);
--> statement-breakpoint
ALTER TABLE "period_close_reminders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "period_close_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"period_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"checks" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"legal_entity_id" uuid,
	"decided_at" timestamp with time zone,
	"result_version" integer,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "period_close_requests_kind_ck" CHECK ("period_close_requests"."kind" in ('close', 'reopen')),
	CONSTRAINT "period_close_requests_status_ck" CHECK ("period_close_requests"."status" in ('pending', 'approved', 'rejected', 'withdrawn', 'sent_back'))
);
--> statement-breakpoint
ALTER TABLE "period_close_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "period_close_send_backs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"period_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"work_date" date,
	"note" text NOT NULL,
	"sent_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "period_close_send_backs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "period_close_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"start_day" integer NOT NULL,
	"cut_off_days" integer NOT NULL,
	"reminder_days" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "period_close_settings_start_day_ck" CHECK ("period_close_settings"."start_day" between 1 and 28),
	CONSTRAINT "period_close_settings_cut_off_ck" CHECK ("period_close_settings"."cut_off_days" between 0 and 60),
	CONSTRAINT "period_close_settings_dates_ck" CHECK ("period_close_settings"."effective_to" is null or "period_close_settings"."effective_to" >= "period_close_settings"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "period_close_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "period_close_signoffs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"period_id" uuid NOT NULL,
	"group_key" text NOT NULL,
	"kind" text NOT NULL,
	"signed_by" uuid NOT NULL,
	"reason" text,
	"signed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "period_close_signoffs_kind_ck" CHECK ("period_close_signoffs"."kind" in ('manager', 'hr', 'hr_on_behalf')),
	CONSTRAINT "period_close_signoffs_reason_ck" CHECK ("period_close_signoffs"."kind" <> 'hr_on_behalf' or ("period_close_signoffs"."reason" is not null and length(btrim("period_close_signoffs"."reason")) >= 5))
);
--> statement-breakpoint
ALTER TABLE "period_close_signoffs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "period_close_snapshot_people" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"period_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"employed_from" date NOT NULL,
	"employed_to" date NOT NULL,
	"days_in_period_milli" integer NOT NULL,
	"days_employed_milli" integer NOT NULL,
	"working_days_in_period_milli" integer NOT NULL,
	"working_days_employed_milli" integer NOT NULL,
	"paid_days_milli" integer NOT NULL,
	"lop_milli" integer NOT NULL,
	"late_lop" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reversals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"netted_reversal_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"overtime_minutes" integer DEFAULT 0 NOT NULL,
	"holiday_work" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"rule_version_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"fingerprint" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "period_close_snapshot_people_uq" UNIQUE("snapshot_id","person_id"),
	CONSTRAINT "period_close_snapshot_people_days_ck" CHECK ("period_close_snapshot_people"."days_in_period_milli" >= 0 and "period_close_snapshot_people"."days_employed_milli" >= 0 and "period_close_snapshot_people"."paid_days_milli" >= 0 and "period_close_snapshot_people"."lop_milli" >= 0 and "period_close_snapshot_people"."days_employed_milli" <= "period_close_snapshot_people"."days_in_period_milli")
);
--> statement-breakpoint
ALTER TABLE "period_close_snapshot_people" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "period_close_snapshot_uses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"period_id" uuid NOT NULL,
	"used_by" uuid,
	"reference" text NOT NULL,
	"used_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "period_close_snapshot_uses_uq" UNIQUE("snapshot_id","reference")
);
--> statement-breakpoint
ALTER TABLE "period_close_snapshot_uses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "period_close_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"period_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"request_id" uuid,
	"prepared_by" uuid,
	"closed_by" uuid,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"person_count" integer NOT NULL,
	"rule_version_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "period_close_snapshots_period_version_uq" UNIQUE("period_id","version")
);
--> statement-breakpoint
ALTER TABLE "period_close_snapshots" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "period_close_adjustments" ADD CONSTRAINT "period_close_adjustments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_adjustments" ADD CONSTRAINT "period_close_adjustments_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_adjustments" ADD CONSTRAINT "period_close_adjustments_period_id_period_close_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."period_close_periods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_confirmations" ADD CONSTRAINT "period_close_confirmations_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_confirmations" ADD CONSTRAINT "period_close_confirmations_signoff_id_period_close_signoffs_id_fk" FOREIGN KEY ("signoff_id") REFERENCES "public"."period_close_signoffs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_confirmations" ADD CONSTRAINT "period_close_confirmations_period_id_period_close_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."period_close_periods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_confirmations" ADD CONSTRAINT "period_close_confirmations_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_overtime" ADD CONSTRAINT "period_close_overtime_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_overtime" ADD CONSTRAINT "period_close_overtime_period_id_period_close_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."period_close_periods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_overtime" ADD CONSTRAINT "period_close_overtime_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_periods" ADD CONSTRAINT "period_close_periods_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_periods" ADD CONSTRAINT "period_close_periods_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_periods" ADD CONSTRAINT "period_close_periods_settings_id_period_close_settings_id_fk" FOREIGN KEY ("settings_id") REFERENCES "public"."period_close_settings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_reminders" ADD CONSTRAINT "period_close_reminders_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_reminders" ADD CONSTRAINT "period_close_reminders_period_id_period_close_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."period_close_periods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_requests" ADD CONSTRAINT "period_close_requests_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_requests" ADD CONSTRAINT "period_close_requests_period_id_period_close_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."period_close_periods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_send_backs" ADD CONSTRAINT "period_close_send_backs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_send_backs" ADD CONSTRAINT "period_close_send_backs_period_id_period_close_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."period_close_periods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_send_backs" ADD CONSTRAINT "period_close_send_backs_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_settings" ADD CONSTRAINT "period_close_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_settings" ADD CONSTRAINT "period_close_settings_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_signoffs" ADD CONSTRAINT "period_close_signoffs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_signoffs" ADD CONSTRAINT "period_close_signoffs_period_id_period_close_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."period_close_periods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_snapshot_people" ADD CONSTRAINT "period_close_snapshot_people_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_snapshot_people" ADD CONSTRAINT "period_close_snapshot_people_snapshot_id_period_close_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."period_close_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_snapshot_people" ADD CONSTRAINT "period_close_snapshot_people_period_id_period_close_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."period_close_periods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_snapshot_people" ADD CONSTRAINT "period_close_snapshot_people_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_snapshot_uses" ADD CONSTRAINT "period_close_snapshot_uses_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_snapshot_uses" ADD CONSTRAINT "period_close_snapshot_uses_snapshot_id_period_close_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."period_close_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_snapshot_uses" ADD CONSTRAINT "period_close_snapshot_uses_period_id_period_close_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."period_close_periods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_snapshots" ADD CONSTRAINT "period_close_snapshots_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_snapshots" ADD CONSTRAINT "period_close_snapshots_period_id_period_close_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."period_close_periods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_snapshots" ADD CONSTRAINT "period_close_snapshots_request_id_period_close_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."period_close_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_snapshots" ADD CONSTRAINT "period_close_snapshots_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "period_close_adjustments_person_idx" ON "period_close_adjustments" USING btree ("org_id","person_id","effective_on");--> statement-breakpoint
CREATE INDEX "period_close_adjustments_effective_idx" ON "period_close_adjustments" USING btree ("org_id","effective_on");--> statement-breakpoint
CREATE UNIQUE INDEX "period_close_adjustments_open_uq" ON "period_close_adjustments" USING btree ("org_id","person_id","work_date") WHERE "period_close_adjustments"."status" in ('pending', 'approved');--> statement-breakpoint
CREATE INDEX "period_close_confirmations_person_idx" ON "period_close_confirmations" USING btree ("org_id","period_id","person_id","created_at");--> statement-breakpoint
CREATE INDEX "period_close_overtime_person_idx" ON "period_close_overtime" USING btree ("org_id","person_id");--> statement-breakpoint
CREATE INDEX "period_close_periods_range_idx" ON "period_close_periods" USING btree ("org_id","legal_entity_id","from_date","to_date");--> statement-breakpoint
CREATE INDEX "period_close_requests_period_idx" ON "period_close_requests" USING btree ("org_id","period_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "period_close_requests_open_uq" ON "period_close_requests" USING btree ("period_id") WHERE "period_close_requests"."status" in ('pending', 'sent_back');--> statement-breakpoint
CREATE INDEX "period_close_send_backs_period_idx" ON "period_close_send_backs" USING btree ("org_id","period_id","person_id");--> statement-breakpoint
CREATE INDEX "period_close_settings_entity_idx" ON "period_close_settings" USING btree ("org_id","legal_entity_id","effective_from");--> statement-breakpoint
CREATE INDEX "period_close_signoffs_period_idx" ON "period_close_signoffs" USING btree ("org_id","period_id","group_key");--> statement-breakpoint
CREATE INDEX "period_close_snapshot_people_person_idx" ON "period_close_snapshot_people" USING btree ("org_id","person_id","employed_from");--> statement-breakpoint
CREATE INDEX "period_close_snapshot_people_period_idx" ON "period_close_snapshot_people" USING btree ("org_id","period_id");--> statement-breakpoint
CREATE INDEX "period_close_snapshot_uses_period_idx" ON "period_close_snapshot_uses" USING btree ("org_id","period_id");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "period_close_adjustments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("period_close_adjustments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("period_close_adjustments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "period_close_confirmations" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("period_close_confirmations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("period_close_confirmations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "period_close_overtime" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("period_close_overtime"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("period_close_overtime"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "period_close_periods" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("period_close_periods"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("period_close_periods"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "period_close_reminders" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("period_close_reminders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("period_close_reminders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "period_close_requests" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("period_close_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("period_close_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "period_close_send_backs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("period_close_send_backs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("period_close_send_backs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "period_close_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("period_close_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("period_close_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "period_close_signoffs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("period_close_signoffs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("period_close_signoffs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "period_close_snapshot_people" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("period_close_snapshot_people"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("period_close_snapshot_people"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "period_close_snapshot_uses" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("period_close_snapshot_uses"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("period_close_snapshot_uses"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "period_close_snapshots" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("period_close_snapshots"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("period_close_snapshots"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- Sign-offs, confirmations, snapshots and snapshot uses are never changed: a later fact is a new row.
CREATE FUNCTION period_close_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER period_close_signoffs_no_update_delete
  BEFORE UPDATE OR DELETE ON period_close_signoffs
  FOR EACH ROW EXECUTE FUNCTION period_close_append_only();
--> statement-breakpoint
CREATE TRIGGER period_close_confirmations_no_update_delete
  BEFORE UPDATE OR DELETE ON period_close_confirmations
  FOR EACH ROW EXECUTE FUNCTION period_close_append_only();
--> statement-breakpoint
CREATE TRIGGER period_close_snapshots_no_update_delete
  BEFORE UPDATE OR DELETE ON period_close_snapshots
  FOR EACH ROW EXECUTE FUNCTION period_close_append_only();
--> statement-breakpoint
CREATE TRIGGER period_close_snapshot_people_no_update_delete
  BEFORE UPDATE OR DELETE ON period_close_snapshot_people
  FOR EACH ROW EXECUTE FUNCTION period_close_append_only();
--> statement-breakpoint
CREATE TRIGGER period_close_snapshot_uses_no_update_delete
  BEFORE UPDATE OR DELETE ON period_close_snapshot_uses
  FOR EACH ROW EXECUTE FUNCTION period_close_append_only();
--> statement-breakpoint
CREATE TRIGGER period_close_signoffs_no_truncate
  BEFORE TRUNCATE ON period_close_signoffs
  FOR EACH STATEMENT EXECUTE FUNCTION period_close_append_only();
--> statement-breakpoint
CREATE TRIGGER period_close_confirmations_no_truncate
  BEFORE TRUNCATE ON period_close_confirmations
  FOR EACH STATEMENT EXECUTE FUNCTION period_close_append_only();
--> statement-breakpoint
CREATE TRIGGER period_close_snapshots_no_truncate
  BEFORE TRUNCATE ON period_close_snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION period_close_append_only();
--> statement-breakpoint
CREATE TRIGGER period_close_snapshot_people_no_truncate
  BEFORE TRUNCATE ON period_close_snapshot_people
  FOR EACH STATEMENT EXECUTE FUNCTION period_close_append_only();
--> statement-breakpoint
CREATE TRIGGER period_close_snapshot_uses_no_truncate
  BEFORE TRUNCATE ON period_close_snapshot_uses
  FOR EACH STATEMENT EXECUTE FUNCTION period_close_append_only();
--> statement-breakpoint
-- An entity's cycle never has two settings versions covering the same day.
CREATE FUNCTION period_close_settings_no_overlap() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM period_close_settings v
     WHERE v.legal_entity_id = NEW.legal_entity_id
       AND v.id <> NEW.id
       AND daterange(v.effective_from, v.effective_to, '[]') && daterange(NEW.effective_from, NEW.effective_to, '[]')
  ) THEN
    RAISE EXCEPTION 'legal entity % already has cycle settings covering these dates', NEW.legal_entity_id
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER period_close_settings_no_overlap_ck
  BEFORE INSERT OR UPDATE ON period_close_settings
  FOR EACH ROW EXECUTE FUNCTION period_close_settings_no_overlap();
--> statement-breakpoint
-- An entity's periods never overlap.
CREATE FUNCTION period_close_periods_no_overlap() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM period_close_periods v
     WHERE v.legal_entity_id = NEW.legal_entity_id
       AND v.id <> NEW.id
       AND daterange(v.from_date, v.to_date, '[]') && daterange(NEW.from_date, NEW.to_date, '[]')
  ) THEN
    RAISE EXCEPTION 'legal entity % already has a period covering these dates', NEW.legal_entity_id
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER period_close_periods_no_overlap_ck
  BEFORE INSERT OR UPDATE ON period_close_periods
  FOR EACH ROW EXECUTE FUNCTION period_close_periods_no_overlap();
--> statement-breakpoint
-- The dates of a period never change once it exists (its status and snapshot version do).
CREATE FUNCTION period_close_periods_dates_fixed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.from_date <> OLD.from_date OR NEW.to_date <> OLD.to_date OR NEW.legal_entity_id <> OLD.legal_entity_id THEN
    RAISE EXCEPTION 'the dates of a period cannot be changed'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER period_close_periods_dates_fixed_ck
  BEFORE UPDATE ON period_close_periods
  FOR EACH ROW EXECUTE FUNCTION period_close_periods_dates_fixed();
--> statement-breakpoint
-- Verification history is never hard-deleted by the application.
REVOKE UPDATE, DELETE, TRUNCATE ON period_close_signoffs, period_close_confirmations, period_close_snapshots, period_close_snapshot_people, period_close_snapshot_uses FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON period_close_settings, period_close_periods, period_close_send_backs, period_close_overtime, period_close_adjustments, period_close_requests FROM solarhr_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON period_close_reminders FROM solarhr_app;
