CREATE TABLE "timesheet_breaks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"work_date" date NOT NULL,
	"minutes" integer NOT NULL,
	CONSTRAINT "timesheet_breaks_day_uq" UNIQUE("version_id","work_date"),
	CONSTRAINT "timesheet_breaks_minutes_ck" CHECK ("timesheet_breaks"."minutes" between 0 and 720)
);
--> statement-breakpoint
ALTER TABLE "timesheet_breaks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "timesheet_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"work_date" date NOT NULL,
	"project_code" text NOT NULL,
	"task_id" uuid,
	"minutes" integer NOT NULL,
	"note" text,
	"left_out" boolean DEFAULT false NOT NULL,
	CONSTRAINT "timesheet_entries_line_uq" UNIQUE NULLS NOT DISTINCT("version_id","work_date","project_code","task_id"),
	CONSTRAINT "timesheet_entries_minutes_ck" CHECK ("timesheet_entries"."minutes" between 1 and 1440)
);
--> statement-breakpoint
ALTER TABLE "timesheet_entries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "timesheet_fillers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "timesheet_fillers_uq" UNIQUE("org_id","kind","target_id"),
	CONSTRAINT "timesheet_fillers_kind_ck" CHECK ("timesheet_fillers"."kind" in ('department', 'grade', 'position'))
);
--> statement-breakpoint
ALTER TABLE "timesheet_fillers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "timesheet_project_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_code" text NOT NULL,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "timesheet_project_tasks_uq" UNIQUE("org_id","project_code","name")
);
--> statement-breakpoint
ALTER TABLE "timesheet_project_tasks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "timesheet_projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_code" text NOT NULL,
	"legal_entity_id" uuid,
	"client_name" text,
	"site_name" text,
	"access" text DEFAULT 'everyone' NOT NULL,
	"team_position_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "timesheet_projects_code_uq" UNIQUE("org_id","project_code"),
	CONSTRAINT "timesheet_projects_access_ck" CHECK ("timesheet_projects"."access" in ('everyone', 'teams', 'closed'))
);
--> statement-breakpoint
ALTER TABLE "timesheet_projects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "timesheet_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"person_id" uuid NOT NULL,
	"week_start" date NOT NULL,
	"recipient_user_id" uuid NOT NULL,
	"ref" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "timesheet_reminders_uq" UNIQUE("org_id","kind","person_id","week_start","recipient_user_id","ref"),
	CONSTRAINT "timesheet_reminders_kind_ck" CHECK ("timesheet_reminders"."kind" in ('not_submitted', 'waiting', 'closed'))
);
--> statement-breakpoint
ALTER TABLE "timesheet_reminders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "timesheet_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"week_start_day" integer NOT NULL,
	"max_day_minutes" integer NOT NULL,
	"tolerance_minutes" integer NOT NULL,
	"remind_after_days" integer NOT NULL,
	"remind_approver_after_days" integer NOT NULL,
	"closed_swept_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "timesheet_settings_org_uq" UNIQUE("org_id"),
	CONSTRAINT "timesheet_settings_day_ck" CHECK ("timesheet_settings"."week_start_day" between 1 and 7),
	CONSTRAINT "timesheet_settings_max_ck" CHECK ("timesheet_settings"."max_day_minutes" between 60 and 1440),
	CONSTRAINT "timesheet_settings_tolerance_ck" CHECK ("timesheet_settings"."tolerance_minutes" between 0 and 1440),
	CONSTRAINT "timesheet_settings_remind_ck" CHECK ("timesheet_settings"."remind_after_days" between 0 and 30 and "timesheet_settings"."remind_approver_after_days" between 0 and 30)
);
--> statement-breakpoint
ALTER TABLE "timesheet_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "timesheet_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"week_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"correction_reason" text,
	"approval_request_id" uuid,
	"submitted_at" timestamp with time zone,
	"submitted_on" date,
	"decided_at" timestamp with time zone,
	"decision_comment" text,
	"total_minutes" integer DEFAULT 0 NOT NULL,
	"sent" jsonb,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "timesheet_versions_uq" UNIQUE("week_id","version"),
	CONSTRAINT "timesheet_versions_status_ck" CHECK ("timesheet_versions"."status" in ('draft', 'submitted', 'sent_back', 'rejected', 'approved', 'superseded'))
);
--> statement-breakpoint
ALTER TABLE "timesheet_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "timesheet_weeks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"week_start" date NOT NULL,
	"week_end" date NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"status" text DEFAULT 'draft' NOT NULL,
	"current_version" integer DEFAULT 1 NOT NULL,
	"approved_version" integer,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "timesheet_weeks_person_week_uq" UNIQUE("org_id","person_id","week_start"),
	CONSTRAINT "timesheet_weeks_status_ck" CHECK ("timesheet_weeks"."status" in ('draft', 'submitted', 'sent_back', 'rejected', 'approved')),
	CONSTRAINT "timesheet_weeks_dates_ck" CHECK ("timesheet_weeks"."week_end" >= "timesheet_weeks"."week_start")
);
--> statement-breakpoint
ALTER TABLE "timesheet_weeks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "timesheet_breaks" ADD CONSTRAINT "timesheet_breaks_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_breaks" ADD CONSTRAINT "timesheet_breaks_version_id_timesheet_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."timesheet_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_breaks" ADD CONSTRAINT "timesheet_breaks_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_entries" ADD CONSTRAINT "timesheet_entries_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_entries" ADD CONSTRAINT "timesheet_entries_version_id_timesheet_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."timesheet_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_entries" ADD CONSTRAINT "timesheet_entries_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_entries" ADD CONSTRAINT "timesheet_entries_task_id_timesheet_project_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."timesheet_project_tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_fillers" ADD CONSTRAINT "timesheet_fillers_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_project_tasks" ADD CONSTRAINT "timesheet_project_tasks_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_projects" ADD CONSTRAINT "timesheet_projects_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_projects" ADD CONSTRAINT "timesheet_projects_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_reminders" ADD CONSTRAINT "timesheet_reminders_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_reminders" ADD CONSTRAINT "timesheet_reminders_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_settings" ADD CONSTRAINT "timesheet_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_versions" ADD CONSTRAINT "timesheet_versions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_versions" ADD CONSTRAINT "timesheet_versions_week_id_timesheet_weeks_id_fk" FOREIGN KEY ("week_id") REFERENCES "public"."timesheet_weeks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_versions" ADD CONSTRAINT "timesheet_versions_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_versions" ADD CONSTRAINT "timesheet_versions_approval_request_id_approval_requests_id_fk" FOREIGN KEY ("approval_request_id") REFERENCES "public"."approval_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_weeks" ADD CONSTRAINT "timesheet_weeks_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_weeks" ADD CONSTRAINT "timesheet_weeks_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "timesheet_entries_person_date_idx" ON "timesheet_entries" USING btree ("org_id","person_id","work_date");--> statement-breakpoint
CREATE UNIQUE INDEX "timesheet_versions_open_uq" ON "timesheet_versions" USING btree ("week_id") WHERE status in ('draft', 'submitted', 'sent_back');--> statement-breakpoint
CREATE INDEX "timesheet_weeks_start_idx" ON "timesheet_weeks" USING btree ("org_id","week_start");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "timesheet_breaks" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("timesheet_breaks"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("timesheet_breaks"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "timesheet_entries" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("timesheet_entries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("timesheet_entries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "timesheet_fillers" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("timesheet_fillers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("timesheet_fillers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "timesheet_project_tasks" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("timesheet_project_tasks"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("timesheet_project_tasks"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "timesheet_projects" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("timesheet_projects"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("timesheet_projects"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "timesheet_reminders" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("timesheet_reminders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("timesheet_reminders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "timesheet_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("timesheet_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("timesheet_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "timesheet_versions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("timesheet_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("timesheet_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "timesheet_weeks" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("timesheet_weeks"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("timesheet_weeks"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- ===== Hand-written guards (WP-23). Keep this block when the migration is renumbered. =====
-- The app never deletes a week, a version or a project's settings, and a reminder is only added.
REVOKE DELETE, TRUNCATE ON timesheet_weeks, timesheet_versions, timesheet_settings, timesheet_projects, timesheet_project_tasks FROM solarhr_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON timesheet_reminders FROM solarhr_app;
--> statement-breakpoint
-- A decided version is history: nothing of an approved, superseded or rejected one changes, save
-- that the next approval marks an approved one superseded. A version is born a draft.
CREATE FUNCTION timesheet_versions_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'solarhr_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'a timesheet version starts as a draft' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD.status IN ('approved', 'superseded', 'rejected') THEN
    IF NOT (OLD.status = 'approved' AND NEW.status = 'superseded'
            AND (to_jsonb(NEW) - 'status' - 'updated_at') = (to_jsonb(OLD) - 'status' - 'updated_at')) THEN
      RAISE EXCEPTION 'a decided timesheet version is never changed' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER timesheet_versions_guard_ck BEFORE INSERT OR UPDATE ON timesheet_versions FOR EACH ROW EXECUTE FUNCTION timesheet_versions_guard();
--> statement-breakpoint
-- A week's approved version is always one of its own approved versions and is never taken away, and
-- a week reads approved only while that version is the current one.
CREATE FUNCTION timesheet_weeks_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'solarhr_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.approved_version IS NOT NULL OR NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'a timesheet week starts as a draft' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.approved_version IS DISTINCT FROM OLD.approved_version AND NOT EXISTS (
    SELECT 1 FROM timesheet_versions v
     WHERE v.week_id = NEW.id AND v.version = NEW.approved_version AND v.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'the approved version of a week is one that was approved' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'approved' AND NEW.current_version IS DISTINCT FROM NEW.approved_version THEN
    RAISE EXCEPTION 'a week is approved only on its approved version' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER timesheet_weeks_guard_ck BEFORE INSERT OR UPDATE ON timesheet_weeks FOR EACH ROW EXECUTE FUNCTION timesheet_weeks_guard();
--> statement-breakpoint
-- Hours and breaks can be written only while their version is still being prepared.
CREATE FUNCTION timesheet_lines_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  touched uuid[];
BEGIN
  IF current_user = 'solarhr_app' THEN
    -- An update is judged on both ends, so a line cannot be moved out of a decided version.
    touched := CASE TG_OP
      WHEN 'INSERT' THEN ARRAY[NEW.version_id]
      WHEN 'DELETE' THEN ARRAY[OLD.version_id]
      ELSE ARRAY[OLD.version_id, NEW.version_id]
    END;
    IF EXISTS (
      SELECT 1 FROM unnest(touched) AS t(version_id)
      LEFT JOIN timesheet_versions v ON v.id = t.version_id
      WHERE v.status IS NULL OR v.status NOT IN ('draft', 'sent_back')
    ) THEN
      RAISE EXCEPTION 'a submitted timesheet cannot be edited' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER timesheet_entries_guard_ck BEFORE INSERT OR UPDATE OR DELETE ON timesheet_entries FOR EACH ROW EXECUTE FUNCTION timesheet_lines_guard();
--> statement-breakpoint
CREATE TRIGGER timesheet_breaks_guard_ck BEFORE INSERT OR UPDATE OR DELETE ON timesheet_breaks FOR EACH ROW EXECUTE FUNCTION timesheet_lines_guard();
