CREATE TABLE "attendance_device_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"file_name" text,
	"file_sha256" text,
	"read_with" jsonb NOT NULL,
	"counts" jsonb NOT NULL,
	"first_date" date,
	"last_date" date,
	"imported_by" uuid NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_device_imports_kind_ck" CHECK ("attendance_device_imports"."kind" in ('file', 'rerun'))
);
--> statement-breakpoint
ALTER TABLE "attendance_device_imports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_device_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"import_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"device_user_id" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"written_as" text NOT NULL,
	"state" text,
	"columns" text NOT NULL,
	"direction" text,
	"status" text NOT NULL,
	"punch_id" uuid,
	"work_date" date,
	"waiting_reason" text,
	"confirmation_id" uuid,
	"rejected_by" uuid,
	"rejected_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_device_lines_read_uq" UNIQUE("org_id","device_id","device_user_id","written_as"),
	CONSTRAINT "attendance_device_lines_punch_uq" UNIQUE("punch_id"),
	CONSTRAINT "attendance_device_lines_status_ck" CHECK ("attendance_device_lines"."status" in ('waiting', 'imported', 'repeat', 'discarded')),
	CONSTRAINT "attendance_device_lines_punch_ck" CHECK (("attendance_device_lines"."status" = 'imported') = ("attendance_device_lines"."punch_id" is not null)),
	CONSTRAINT "attendance_device_lines_direction_ck" CHECK ("attendance_device_lines"."direction" is null or "attendance_device_lines"."direction" in ('in', 'out'))
);
--> statement-breakpoint
ALTER TABLE "attendance_device_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_device_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"confirm_older_than_days" integer DEFAULT 45 NOT NULL,
	"confirm_punched_days" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_device_settings_org_uq" UNIQUE("org_id"),
	CONSTRAINT "attendance_device_settings_days_ck" CHECK ("attendance_device_settings"."confirm_older_than_days" between 1 and 3650)
);
--> statement-breakpoint
ALTER TABLE "attendance_device_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_device_users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"device_user_id" text NOT NULL,
	"person_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_device_users_from_uq" UNIQUE("org_id","device_id","device_user_id","effective_from"),
	CONSTRAINT "attendance_device_users_dates_ck" CHECK ("attendance_device_users"."effective_to" is null or "attendance_device_users"."effective_to" >= "attendance_device_users"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "attendance_device_users" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"name" text NOT NULL,
	"time_zone" text NOT NULL,
	"format" text NOT NULL,
	"definition" jsonb NOT NULL,
	"direction_rule" text DEFAULT 'alternate' NOT NULL,
	"repeat_seconds" integer DEFAULT 60 NOT NULL,
	"other_punch_seconds" integer DEFAULT 300 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_devices_org_name_uq" UNIQUE("org_id","name"),
	CONSTRAINT "attendance_devices_rule_ck" CHECK ("attendance_devices"."direction_rule" in ('file', 'alternate', 'first_last')),
	CONSTRAINT "attendance_devices_repeat_ck" CHECK ("attendance_devices"."repeat_seconds" between 0 and 3600),
	CONSTRAINT "attendance_devices_other_ck" CHECK ("attendance_devices"."other_punch_seconds" between 0 and 3600)
);
--> statement-breakpoint
ALTER TABLE "attendance_devices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance_punches" DROP CONSTRAINT "attendance_punches_source_ck";--> statement-breakpoint
ALTER TABLE "payroll_output_files" DROP CONSTRAINT "payroll_output_files_kind_ck";--> statement-breakpoint
ALTER TABLE "payroll_output_settings" ADD COLUMN "tally_companies" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "payroll_output_settings" ADD COLUMN "journal_cost_basis" text DEFAULT 'as_mapped' NOT NULL;--> statement-breakpoint
ALTER TABLE "payroll_output_settings" ADD COLUMN "settlement_posting" text DEFAULT 'with_run' NOT NULL;--> statement-breakpoint
ALTER TABLE "attendance_device_imports" ADD CONSTRAINT "attendance_device_imports_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_device_imports" ADD CONSTRAINT "attendance_device_imports_device_id_attendance_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."attendance_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_device_lines" ADD CONSTRAINT "attendance_device_lines_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_device_lines" ADD CONSTRAINT "attendance_device_lines_device_id_attendance_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."attendance_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_device_lines" ADD CONSTRAINT "attendance_device_lines_import_id_attendance_device_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."attendance_device_imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_device_lines" ADD CONSTRAINT "attendance_device_lines_punch_id_attendance_punches_id_fk" FOREIGN KEY ("punch_id") REFERENCES "public"."attendance_punches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_device_settings" ADD CONSTRAINT "attendance_device_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_device_users" ADD CONSTRAINT "attendance_device_users_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_device_users" ADD CONSTRAINT "attendance_device_users_device_id_attendance_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."attendance_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_device_users" ADD CONSTRAINT "attendance_device_users_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_devices" ADD CONSTRAINT "attendance_devices_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_devices" ADD CONSTRAINT "attendance_devices_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_devices" ADD CONSTRAINT "attendance_devices_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_device_imports_device_idx" ON "attendance_device_imports" USING btree ("org_id","device_id","imported_at");--> statement-breakpoint
CREATE INDEX "attendance_device_lines_time_idx" ON "attendance_device_lines" USING btree ("org_id","device_id","occurred_at");--> statement-breakpoint
CREATE INDEX "attendance_device_lines_waiting_idx" ON "attendance_device_lines" USING btree ("org_id","device_id","status");--> statement-breakpoint
ALTER TABLE "attendance_punches" ADD CONSTRAINT "attendance_punches_source_ck" CHECK ("attendance_punches"."source" in ('web', 'phone', 'regularisation', 'system', 'device'));--> statement-breakpoint
ALTER TABLE "payroll_output_files" ADD CONSTRAINT "payroll_output_files_kind_ck" CHECK ("payroll_output_files"."kind" in ('register_xlsx', 'register_pdf', 'journal_xlsx', 'journal_tally', 'journal_csv', 'payment_tally', 'payment_csv', 'settlement_tally', 'settlement_csv'));--> statement-breakpoint
ALTER TABLE "payroll_output_settings" ADD CONSTRAINT "payroll_output_settings_cost_basis_ck" CHECK ("payroll_output_settings"."journal_cost_basis" in ('as_mapped', 'department', 'site'));--> statement-breakpoint
ALTER TABLE "payroll_output_settings" ADD CONSTRAINT "payroll_output_settings_settlement_ck" CHECK ("payroll_output_settings"."settlement_posting" in ('with_run', 'separate'));--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_device_imports" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_device_imports"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_device_imports"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_device_lines" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_device_lines"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_device_lines"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_device_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_device_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_device_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_device_users" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_device_users"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_device_users"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_devices" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_devices"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_devices"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- Guards (WP-63a), hand written: keep word for word when the migration is regenerated.
-- An import is a record of what happened: it is never changed or removed.
CREATE TRIGGER attendance_device_imports_no_change
  BEFORE UPDATE OR DELETE ON attendance_device_imports
  FOR EACH ROW EXECUTE FUNCTION attendance_append_only();
--> statement-breakpoint
CREATE TRIGGER attendance_device_imports_no_truncate
  BEFORE TRUNCATE ON attendance_device_imports
  FOR EACH STATEMENT EXECUTE FUNCTION attendance_append_only();
--> statement-breakpoint
-- What a read from a log said is kept as first carried. While it waits, the instant and direction
-- made of it may be worked out again (a corrected setting); once used, nothing about it changes.
CREATE FUNCTION attendance_device_lines_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'device log lines are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- A discarded read was never used: a file that carries it again takes it up.
  IF OLD.status NOT IN ('waiting', 'discarded') THEN
    RAISE EXCEPTION 'a device log line that was used cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.org_id, NEW.device_id, NEW.import_id, NEW.line_no, NEW.device_user_id, NEW.written_as)
     IS DISTINCT FROM
     (OLD.org_id, OLD.device_id, OLD.import_id, OLD.line_no, OLD.device_user_id, OLD.written_as) THEN
    RAISE EXCEPTION 'what a device log line said cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER attendance_device_lines_guard_ck
  BEFORE UPDATE OR DELETE ON attendance_device_lines
  FOR EACH ROW EXECUTE FUNCTION attendance_device_lines_guard();
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON attendance_device_imports FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON attendance_devices, attendance_device_users, attendance_device_lines, attendance_device_settings FROM solarhr_app;
