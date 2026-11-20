CREATE TABLE "attendance_daily_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"work_date" date NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"grade_code" text,
	"status" text NOT NULL,
	"day_type" text NOT NULL,
	"holiday_label" text,
	"shift_code" text,
	"shift_version_id" uuid,
	"expected_minutes" integer DEFAULT 0 NOT NULL,
	"worked_minutes" integer DEFAULT 0 NOT NULL,
	"late_minutes" integer DEFAULT 0 NOT NULL,
	"early_minutes" integer DEFAULT 0 NOT NULL,
	"first_in_at" timestamp with time zone,
	"last_out_at" timestamp with time zone,
	"auto_checkout_at" timestamp with time zone,
	"flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"explanation" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"version_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"input_hash" text NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_daily_records_person_day_uq" UNIQUE("org_id","person_id","work_date"),
	CONSTRAINT "attendance_daily_records_status_ck" CHECK ("attendance_daily_records"."status" in ('present', 'half_day', 'absent', 'weekly_off', 'holiday', 'on_leave', 'work_from_home', 'on_duty')),
	CONSTRAINT "attendance_daily_records_day_type_ck" CHECK ("attendance_daily_records"."day_type" in ('working', 'weekly_off', 'holiday'))
);
--> statement-breakpoint
ALTER TABLE "attendance_daily_records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_day_markers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"work_date" date NOT NULL,
	"kind" text NOT NULL,
	"source" text DEFAULT 'regularisation' NOT NULL,
	"regularisation_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_day_markers_person_day_uq" UNIQUE("org_id","person_id","work_date"),
	CONSTRAINT "attendance_day_markers_kind_ck" CHECK ("attendance_day_markers"."kind" in ('wfh', 'on_duty'))
);
--> statement-breakpoint
ALTER TABLE "attendance_day_markers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_holiday_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"work_date" date NOT NULL,
	"day_kind" text NOT NULL,
	"holiday_label" text,
	"worked_minutes" integer NOT NULL,
	"outcome" text NOT NULL,
	"policy_version_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"grade_code" text,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_holiday_claims_person_day_uq" UNIQUE("org_id","person_id","work_date"),
	CONSTRAINT "attendance_holiday_claims_kind_ck" CHECK ("attendance_holiday_claims"."day_kind" in ('holiday', 'weekly_off')),
	CONSTRAINT "attendance_holiday_claims_outcome_ck" CHECK ("attendance_holiday_claims"."outcome" in ('comp_off', 'extra_pay')),
	CONSTRAINT "attendance_holiday_claims_status_ck" CHECK ("attendance_holiday_claims"."status" in ('pending', 'approved', 'rejected', 'withdrawn', 'sent_back'))
);
--> statement-breakpoint
ALTER TABLE "attendance_holiday_claims" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"centre_lat" double precision NOT NULL,
	"centre_lng" double precision NOT NULL,
	"radius_m" integer NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_locations_org_location_uq" UNIQUE("org_id","location_id"),
	CONSTRAINT "attendance_locations_lat_ck" CHECK ("attendance_locations"."centre_lat" between -90 and 90),
	CONSTRAINT "attendance_locations_lng_ck" CHECK ("attendance_locations"."centre_lng" between -180 and 180),
	CONSTRAINT "attendance_locations_radius_ck" CHECK ("attendance_locations"."radius_m" > 0)
);
--> statement-breakpoint
ALTER TABLE "attendance_locations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_punches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"punched_at" timestamp with time zone NOT NULL,
	"client_time" timestamp with time zone,
	"direction" text NOT NULL,
	"kind" text DEFAULT 'office' NOT NULL,
	"source" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"regularisation_id" uuid,
	"selfie_document_id" uuid,
	"location_status" text DEFAULT 'not_checked' NOT NULL,
	"location_distance_m" integer,
	"location_accuracy_m" integer,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_punches_idem_uq" UNIQUE("org_id","person_id","idempotency_key"),
	CONSTRAINT "attendance_punches_direction_ck" CHECK ("attendance_punches"."direction" in ('in', 'out')),
	CONSTRAINT "attendance_punches_kind_ck" CHECK ("attendance_punches"."kind" in ('office', 'wfh', 'on_duty')),
	CONSTRAINT "attendance_punches_source_ck" CHECK ("attendance_punches"."source" in ('web', 'phone', 'regularisation', 'system')),
	CONSTRAINT "attendance_punches_location_ck" CHECK ("attendance_punches"."location_status" in ('not_checked', 'inside', 'outside', 'no_boundary', 'unavailable'))
);
--> statement-breakpoint
ALTER TABLE "attendance_punches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_regularisations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"work_date" date NOT NULL,
	"kind" text NOT NULL,
	"requested_in" timestamp with time zone,
	"requested_out" timestamp with time zone,
	"reason" text NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_regularisations_kind_ck" CHECK ("attendance_regularisations"."kind" in ('missed_punch', 'wrong_time', 'wfh', 'on_duty')),
	CONSTRAINT "attendance_regularisations_status_ck" CHECK ("attendance_regularisations"."status" in ('pending', 'approved', 'rejected', 'withdrawn', 'sent_back'))
);
--> statement-breakpoint
ALTER TABLE "attendance_regularisations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_roster_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"target_type" text NOT NULL,
	"target_id" uuid,
	"shift_id" uuid NOT NULL,
	"week_pattern_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"note" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_roster_target_ck" CHECK ("attendance_roster_assignments"."target_type" in ('person', 'team', 'location', 'grade', 'default') and (("attendance_roster_assignments"."target_type" = 'default') = ("attendance_roster_assignments"."target_id" is null))),
	CONSTRAINT "attendance_roster_dates_ck" CHECK ("attendance_roster_assignments"."effective_to" is null or "attendance_roster_assignments"."effective_to" >= "attendance_roster_assignments"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "attendance_roster_assignments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_shift_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"start_time" text NOT NULL,
	"end_time" text NOT NULL,
	"breaks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_shift_versions_start_ck" CHECK ("attendance_shift_versions"."start_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	CONSTRAINT "attendance_shift_versions_end_ck" CHECK ("attendance_shift_versions"."end_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	CONSTRAINT "attendance_shift_versions_dates_ck" CHECK ("attendance_shift_versions"."effective_to" is null or "attendance_shift_versions"."effective_to" >= "attendance_shift_versions"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "attendance_shift_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_shifts_org_code_uq" UNIQUE("org_id","code")
);
--> statement-breakpoint
ALTER TABLE "attendance_shifts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_week_pattern_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"pattern_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"off_days" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_week_pattern_versions_dates_ck" CHECK ("attendance_week_pattern_versions"."effective_to" is null or "attendance_week_pattern_versions"."effective_to" >= "attendance_week_pattern_versions"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "attendance_week_pattern_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_week_patterns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_week_patterns_org_code_uq" UNIQUE("org_id","code")
);
--> statement-breakpoint
ALTER TABLE "attendance_week_patterns" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance_daily_records" ADD CONSTRAINT "attendance_daily_records_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_daily_records" ADD CONSTRAINT "attendance_daily_records_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_day_markers" ADD CONSTRAINT "attendance_day_markers_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_day_markers" ADD CONSTRAINT "attendance_day_markers_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_holiday_claims" ADD CONSTRAINT "attendance_holiday_claims_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_holiday_claims" ADD CONSTRAINT "attendance_holiday_claims_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_locations" ADD CONSTRAINT "attendance_locations_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_locations" ADD CONSTRAINT "attendance_locations_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_punches" ADD CONSTRAINT "attendance_punches_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_punches" ADD CONSTRAINT "attendance_punches_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_regularisations" ADD CONSTRAINT "attendance_regularisations_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_regularisations" ADD CONSTRAINT "attendance_regularisations_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_roster_assignments" ADD CONSTRAINT "attendance_roster_assignments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_roster_assignments" ADD CONSTRAINT "attendance_roster_assignments_shift_id_attendance_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."attendance_shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_roster_assignments" ADD CONSTRAINT "attendance_roster_assignments_week_pattern_id_attendance_week_patterns_id_fk" FOREIGN KEY ("week_pattern_id") REFERENCES "public"."attendance_week_patterns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_shift_versions" ADD CONSTRAINT "attendance_shift_versions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_shift_versions" ADD CONSTRAINT "attendance_shift_versions_shift_id_attendance_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."attendance_shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_shifts" ADD CONSTRAINT "attendance_shifts_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_week_pattern_versions" ADD CONSTRAINT "attendance_week_pattern_versions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_week_pattern_versions" ADD CONSTRAINT "attendance_week_pattern_versions_pattern_id_attendance_week_patterns_id_fk" FOREIGN KEY ("pattern_id") REFERENCES "public"."attendance_week_patterns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_week_patterns" ADD CONSTRAINT "attendance_week_patterns_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_daily_records_date_idx" ON "attendance_daily_records" USING btree ("org_id","work_date");--> statement-breakpoint
CREATE INDEX "attendance_daily_records_auto_idx" ON "attendance_daily_records" USING btree ("org_id","auto_checkout_at") WHERE "attendance_daily_records"."auto_checkout_at" is not null;--> statement-breakpoint
CREATE INDEX "attendance_holiday_claims_status_idx" ON "attendance_holiday_claims" USING btree ("org_id","status","work_date");--> statement-breakpoint
CREATE INDEX "attendance_punches_person_time_idx" ON "attendance_punches" USING btree ("org_id","person_id","punched_at");--> statement-breakpoint
CREATE INDEX "attendance_regularisations_person_idx" ON "attendance_regularisations" USING btree ("org_id","person_id","work_date");--> statement-breakpoint
CREATE INDEX "attendance_regularisations_status_idx" ON "attendance_regularisations" USING btree ("org_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_regularisations_open_uq" ON "attendance_regularisations" USING btree ("org_id","person_id","work_date") WHERE "attendance_regularisations"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "attendance_roster_target_idx" ON "attendance_roster_assignments" USING btree ("org_id","target_type","target_id","effective_from");--> statement-breakpoint
CREATE INDEX "attendance_shift_versions_shift_idx" ON "attendance_shift_versions" USING btree ("org_id","shift_id","effective_from");--> statement-breakpoint
CREATE INDEX "attendance_week_pattern_versions_idx" ON "attendance_week_pattern_versions" USING btree ("org_id","pattern_id","effective_from");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_daily_records" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_daily_records"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_daily_records"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_day_markers" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_day_markers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_day_markers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_holiday_claims" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_holiday_claims"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_holiday_claims"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_locations" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_locations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_locations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_punches" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_punches"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_punches"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_regularisations" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_regularisations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_regularisations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_roster_assignments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_roster_assignments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_roster_assignments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_shift_versions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_shift_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_shift_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_shifts" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_shifts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_shifts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_week_pattern_versions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_week_pattern_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_week_pattern_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_week_patterns" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_week_patterns"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_week_patterns"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- Punches and day markers are append-only: a correction is a new row, never an edit.
CREATE FUNCTION attendance_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER attendance_punches_no_update_delete
  BEFORE UPDATE OR DELETE ON attendance_punches
  FOR EACH ROW EXECUTE FUNCTION attendance_append_only();
--> statement-breakpoint
CREATE TRIGGER attendance_punches_no_truncate
  BEFORE TRUNCATE ON attendance_punches
  FOR EACH STATEMENT EXECUTE FUNCTION attendance_append_only();
--> statement-breakpoint
CREATE TRIGGER attendance_day_markers_no_update_delete
  BEFORE UPDATE OR DELETE ON attendance_day_markers
  FOR EACH ROW EXECUTE FUNCTION attendance_append_only();
--> statement-breakpoint
CREATE TRIGGER attendance_day_markers_no_truncate
  BEFORE TRUNCATE ON attendance_day_markers
  FOR EACH STATEMENT EXECUTE FUNCTION attendance_append_only();
--> statement-breakpoint
-- A shift (or weekly-off pattern) never has two versions covering the same day.
CREATE FUNCTION attendance_shift_versions_no_overlap() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM attendance_shift_versions v
     WHERE v.shift_id = NEW.shift_id
       AND v.id <> NEW.id
       AND daterange(v.effective_from, v.effective_to, '[]') && daterange(NEW.effective_from, NEW.effective_to, '[]')
  ) THEN
    RAISE EXCEPTION 'shift % already has a version covering these dates', NEW.shift_id
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER attendance_shift_versions_no_overlap_ck
  BEFORE INSERT OR UPDATE ON attendance_shift_versions
  FOR EACH ROW EXECUTE FUNCTION attendance_shift_versions_no_overlap();
--> statement-breakpoint
CREATE FUNCTION attendance_week_pattern_versions_no_overlap() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM attendance_week_pattern_versions v
     WHERE v.pattern_id = NEW.pattern_id
       AND v.id <> NEW.id
       AND daterange(v.effective_from, v.effective_to, '[]') && daterange(NEW.effective_from, NEW.effective_to, '[]')
  ) THEN
    RAISE EXCEPTION 'pattern % already has a version covering these dates', NEW.pattern_id
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER attendance_week_pattern_versions_no_overlap_ck
  BEFORE INSERT OR UPDATE ON attendance_week_pattern_versions
  FOR EACH ROW EXECUTE FUNCTION attendance_week_pattern_versions_no_overlap();
--> statement-breakpoint
-- One target (a person, a team seat, a location, a grade, or the default) has one roster entry per day.
CREATE FUNCTION attendance_roster_no_overlap() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM attendance_roster_assignments r
     WHERE r.org_id = NEW.org_id
       AND r.target_type = NEW.target_type
       AND r.target_id IS NOT DISTINCT FROM NEW.target_id
       AND r.id <> NEW.id
       AND daterange(r.effective_from, r.effective_to, '[]') && daterange(NEW.effective_from, NEW.effective_to, '[]')
  ) THEN
    RAISE EXCEPTION 'this roster target already has an assignment covering these dates'
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER attendance_roster_no_overlap_ck
  BEFORE INSERT OR UPDATE ON attendance_roster_assignments
  FOR EACH ROW EXECUTE FUNCTION attendance_roster_no_overlap();
--> statement-breakpoint
-- Attendance history is never hard-deleted by the application.
REVOKE UPDATE, DELETE, TRUNCATE ON attendance_punches, attendance_day_markers FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON attendance_shifts, attendance_shift_versions, attendance_week_patterns, attendance_week_pattern_versions, attendance_roster_assignments, attendance_locations, attendance_daily_records, attendance_regularisations, attendance_holiday_claims FROM solarhr_app;
