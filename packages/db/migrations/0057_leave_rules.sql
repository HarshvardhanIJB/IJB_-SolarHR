CREATE TABLE "leave_absence_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"working_days" integer NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_absence_alerts_uq" UNIQUE("org_id","person_id","from_date")
);
--> statement-breakpoint
ALTER TABLE "leave_absence_alerts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_encashments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"leave_type_id" uuid NOT NULL,
	"milli_days" integer NOT NULL,
	"amount_enc" text,
	"component_key" text NOT NULL,
	"rule_version_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"source" text NOT NULL,
	"year_from" date NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"pay_run_id" uuid,
	"debited_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_encashments_days_ck" CHECK ("leave_encashments"."milli_days" > 0),
	CONSTRAINT "leave_encashments_source_ck" CHECK ("leave_encashments"."source" in ('request', 'year_end')),
	CONSTRAINT "leave_encashments_status_ck" CHECK ("leave_encashments"."status" in ('pending', 'approved', 'rejected', 'withdrawn', 'sent_back', 'paid'))
);
--> statement-breakpoint
ALTER TABLE "leave_encashments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_rotation_postings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"site_location_id" uuid NOT NULL,
	"base_location_id" uuid NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"decided_at" timestamp with time zone,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_rotation_postings_dates_ck" CHECK ("leave_rotation_postings"."to_date" is null or "leave_rotation_postings"."to_date" >= "leave_rotation_postings"."from_date"),
	CONSTRAINT "leave_rotation_postings_places_ck" CHECK ("leave_rotation_postings"."site_location_id" <> "leave_rotation_postings"."base_location_id"),
	CONSTRAINT "leave_rotation_postings_status_ck" CHECK ("leave_rotation_postings"."status" in ('pending', 'approved', 'rejected', 'withdrawn', 'sent_back'))
);
--> statement-breakpoint
ALTER TABLE "leave_rotation_postings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"absence_alert_days" integer,
	"posting_backdate_days" integer,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_settings_org_uq" UNIQUE("org_id")
);
--> statement-breakpoint
ALTER TABLE "leave_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_type_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"leave_type_id" uuid,
	"type_code" text NOT NULL,
	"change" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_type_changes_status_ck" CHECK ("leave_type_changes"."status" in ('pending', 'approved', 'rejected', 'withdrawn', 'sent_back'))
);
--> statement-breakpoint
ALTER TABLE "leave_type_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_year_end_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"leave_type_id" uuid NOT NULL,
	"closing_milli" integer NOT NULL,
	"carry_milli" integer NOT NULL,
	"lapse_milli" integer NOT NULL,
	"encash_milli" integer NOT NULL,
	"posted" boolean DEFAULT false NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_year_end_lines_uq" UNIQUE("run_id","person_id","leave_type_id")
);
--> statement-breakpoint
ALTER TABLE "leave_year_end_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_year_end_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"year_from" date NOT NULL,
	"year_to" date NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_year_end_runs_status_ck" CHECK ("leave_year_end_runs"."status" in ('draft', 'pending', 'approved', 'rejected', 'withdrawn', 'sent_back'))
);
--> statement-breakpoint
ALTER TABLE "leave_year_end_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_year_starts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"start_month" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_year_starts_month_ck" CHECK ("leave_year_starts"."start_month" between 1 and 12),
	CONSTRAINT "leave_year_starts_status_ck" CHECK ("leave_year_starts"."status" in ('pending', 'approved', 'rejected', 'withdrawn', 'sent_back'))
);
--> statement-breakpoint
ALTER TABLE "leave_year_starts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "leave_ledger_entries" DROP CONSTRAINT "leave_ledger_entries_source_ck";--> statement-breakpoint
ALTER TABLE "leave_loss_of_pay" DROP CONSTRAINT "leave_loss_of_pay_source_ck";--> statement-breakpoint
ALTER TABLE "leave_types" DROP CONSTRAINT "leave_types_category_ck";--> statement-breakpoint
DROP INDEX "leave_loss_of_pay_request_day_uq";--> statement-breakpoint
ALTER TABLE "leave_adjustments" ADD COLUMN "leave_year_from" date;--> statement-breakpoint
ALTER TABLE "leave_loss_of_pay" ADD COLUMN "ref" text;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD COLUMN "details" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "leave_type_versions" ADD COLUMN "rules" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "leave_absence_alerts" ADD CONSTRAINT "leave_absence_alerts_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_absence_alerts" ADD CONSTRAINT "leave_absence_alerts_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_encashments" ADD CONSTRAINT "leave_encashments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_encashments" ADD CONSTRAINT "leave_encashments_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_encashments" ADD CONSTRAINT "leave_encashments_leave_type_id_leave_types_id_fk" FOREIGN KEY ("leave_type_id") REFERENCES "public"."leave_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_rotation_postings" ADD CONSTRAINT "leave_rotation_postings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_rotation_postings" ADD CONSTRAINT "leave_rotation_postings_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_rotation_postings" ADD CONSTRAINT "leave_rotation_postings_site_location_id_locations_id_fk" FOREIGN KEY ("site_location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_rotation_postings" ADD CONSTRAINT "leave_rotation_postings_base_location_id_locations_id_fk" FOREIGN KEY ("base_location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_settings" ADD CONSTRAINT "leave_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_type_changes" ADD CONSTRAINT "leave_type_changes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_type_changes" ADD CONSTRAINT "leave_type_changes_leave_type_id_leave_types_id_fk" FOREIGN KEY ("leave_type_id") REFERENCES "public"."leave_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_year_end_lines" ADD CONSTRAINT "leave_year_end_lines_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_year_end_lines" ADD CONSTRAINT "leave_year_end_lines_run_id_leave_year_end_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."leave_year_end_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_year_end_lines" ADD CONSTRAINT "leave_year_end_lines_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_year_end_lines" ADD CONSTRAINT "leave_year_end_lines_leave_type_id_leave_types_id_fk" FOREIGN KEY ("leave_type_id") REFERENCES "public"."leave_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_year_end_runs" ADD CONSTRAINT "leave_year_end_runs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_year_starts" ADD CONSTRAINT "leave_year_starts_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "leave_encashments_person_idx" ON "leave_encashments" USING btree ("org_id","person_id");--> statement-breakpoint
CREATE INDEX "leave_encashments_run_idx" ON "leave_encashments" USING btree ("org_id","pay_run_id");--> statement-breakpoint
CREATE INDEX "leave_rotation_postings_person_idx" ON "leave_rotation_postings" USING btree ("org_id","person_id","from_date");--> statement-breakpoint
CREATE UNIQUE INDEX "leave_type_changes_open_uq" ON "leave_type_changes" USING btree ("org_id","type_code") WHERE "leave_type_changes"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "leave_year_end_lines_person_idx" ON "leave_year_end_lines" USING btree ("org_id","person_id","leave_type_id");--> statement-breakpoint
CREATE UNIQUE INDEX "leave_year_end_runs_open_uq" ON "leave_year_end_runs" USING btree ("org_id","year_from") WHERE "leave_year_end_runs"."status" in ('draft', 'pending');--> statement-breakpoint
CREATE UNIQUE INDEX "leave_year_starts_uq" ON "leave_year_starts" USING btree ("org_id","effective_from") WHERE "leave_year_starts"."status" in ('pending', 'approved');--> statement-breakpoint
CREATE UNIQUE INDEX "leave_loss_of_pay_ref_uq" ON "leave_loss_of_pay" USING btree ("org_id","ref") WHERE "leave_loss_of_pay"."ref" is not null and "leave_loss_of_pay"."kind" = 'entry';--> statement-breakpoint
CREATE UNIQUE INDEX "leave_loss_of_pay_request_day_uq" ON "leave_loss_of_pay" USING btree ("request_id","work_date") WHERE "leave_loss_of_pay"."kind" = 'entry' and "leave_loss_of_pay"."request_id" is not null and "leave_loss_of_pay"."ref" is null;--> statement-breakpoint
ALTER TABLE "leave_ledger_entries" ADD CONSTRAINT "leave_ledger_entries_source_ck" CHECK ("leave_ledger_entries"."source_type" in ('accrual', 'comp_off', 'request', 'request_release', 'adjustment', 'expiry', 'opening', 'year_end', 'encashment', 'rotation'));--> statement-breakpoint
ALTER TABLE "leave_loss_of_pay" ADD CONSTRAINT "leave_loss_of_pay_source_ck" CHECK ("leave_loss_of_pay"."source" in ('unpaid_leave', 'absence', 'penalty'));--> statement-breakpoint
ALTER TABLE "leave_types" ADD CONSTRAINT "leave_types_category_ck" CHECK ("leave_types"."category" in ('earned', 'casual', 'sick', 'comp_off', 'unpaid', 'maternity', 'paternity', 'bereavement', 'optional_holiday', 'rotation', 'custom'));--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_absence_alerts" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_absence_alerts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_absence_alerts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_encashments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_encashments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_encashments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_rotation_postings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_rotation_postings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_rotation_postings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_type_changes" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_type_changes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_type_changes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_year_end_lines" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_year_end_lines"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_year_end_lines"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_year_end_runs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_year_end_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_year_end_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_year_starts" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_year_starts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_year_starts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- >>> hand-written: leave rules guards (keep this block when the migration is renumbered)
-- What was asked for cannot be edited, and a status only moves the legal way.
CREATE FUNCTION leave_encashment_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.person_id <> OLD.person_id OR NEW.leave_type_id <> OLD.leave_type_id
     OR NEW.milli_days <> OLD.milli_days OR NEW.source <> OLD.source
     OR NEW.amount_enc IS DISTINCT FROM OLD.amount_enc
     OR NEW.component_key <> OLD.component_key
     OR (OLD.debited_at IS NOT NULL AND NEW.debited_at IS DISTINCT FROM OLD.debited_at) THEN
    RAISE EXCEPTION 'an encashment cannot be edited' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected', 'withdrawn', 'sent_back'))
    OR (OLD.status = 'sent_back' AND NEW.status IN ('pending', 'withdrawn'))
    OR (OLD.status = 'approved' AND NEW.status = 'paid')
    OR (OLD.status = 'approved' AND NEW.status = 'withdrawn' AND OLD.debited_at IS NULL)
  ) THEN
    RAISE EXCEPTION 'encashment cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'paid' AND NEW.pay_run_id IS DISTINCT FROM OLD.pay_run_id THEN
    RAISE EXCEPTION 'a paid encashment keeps its pay run' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER leave_encashments_guard_ck
  BEFORE UPDATE ON leave_encashments
  FOR EACH ROW EXECUTE FUNCTION leave_encashment_guard();
--> statement-breakpoint
CREATE FUNCTION leave_year_end_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.year_from <> OLD.year_from OR NEW.year_to <> OLD.year_to THEN
    RAISE EXCEPTION 'a year-end proposal keeps its year' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status IN ('pending', 'withdrawn'))
    OR (OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected', 'withdrawn', 'sent_back'))
    OR (OLD.status = 'sent_back' AND NEW.status IN ('pending', 'withdrawn'))
  ) THEN
    RAISE EXCEPTION 'a year-end proposal cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER leave_year_end_runs_guard_ck
  BEFORE UPDATE ON leave_year_end_runs
  FOR EACH ROW EXECUTE FUNCTION leave_year_end_guard();
--> statement-breakpoint
-- Lines are rebuilt only while their proposal is still a draft.
CREATE FUNCTION leave_year_end_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  state text;
BEGIN
  SELECT status INTO state FROM leave_year_end_runs WHERE id = OLD.run_id;
  IF TG_OP = 'DELETE' THEN
    IF state <> 'draft' THEN
      RAISE EXCEPTION 'the lines of a submitted year-end proposal are kept' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.person_id <> OLD.person_id OR NEW.leave_type_id <> OLD.leave_type_id
     OR NEW.carry_milli <> OLD.carry_milli OR NEW.lapse_milli <> OLD.lapse_milli
     OR NEW.encash_milli <> OLD.encash_milli THEN
    RAISE EXCEPTION 'a year-end line cannot be edited' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER leave_year_end_lines_guard_ck
  BEFORE UPDATE OR DELETE ON leave_year_end_lines
  FOR EACH ROW EXECUTE FUNCTION leave_year_end_line_guard();
--> statement-breakpoint
-- A decided leave-year change or rules change stays as decided, and what was asked cannot be edited.
CREATE FUNCTION leave_change_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected', 'withdrawn', 'sent_back'))
    OR (OLD.status = 'sent_back' AND NEW.status IN ('pending', 'withdrawn'))
  ) THEN
    RAISE EXCEPTION 'a leave change cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE FUNCTION leave_year_start_fixed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.effective_from <> OLD.effective_from OR NEW.start_month <> OLD.start_month THEN
    RAISE EXCEPTION 'a leave-year change cannot be edited' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE FUNCTION leave_type_change_fixed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.change IS DISTINCT FROM OLD.change OR NEW.type_code <> OLD.type_code THEN
    RAISE EXCEPTION 'a rules change cannot be edited' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER leave_year_starts_guard_ck
  BEFORE UPDATE ON leave_year_starts
  FOR EACH ROW EXECUTE FUNCTION leave_change_guard();
--> statement-breakpoint
CREATE TRIGGER leave_year_starts_fixed_ck
  BEFORE UPDATE ON leave_year_starts
  FOR EACH ROW EXECUTE FUNCTION leave_year_start_fixed();
--> statement-breakpoint
CREATE TRIGGER leave_type_changes_guard_ck
  BEFORE UPDATE ON leave_type_changes
  FOR EACH ROW EXECUTE FUNCTION leave_change_guard();
--> statement-breakpoint
CREATE TRIGGER leave_type_changes_fixed_ck
  BEFORE UPDATE ON leave_type_changes
  FOR EACH ROW EXECUTE FUNCTION leave_type_change_fixed();
--> statement-breakpoint
-- A posting keeps who, where and from when; only its end and its decision change.
CREATE FUNCTION leave_posting_fixed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.person_id <> OLD.person_id OR NEW.site_location_id <> OLD.site_location_id
     OR NEW.base_location_id <> OLD.base_location_id OR NEW.from_date <> OLD.from_date THEN
    RAISE EXCEPTION 'a posting cannot be edited' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER leave_rotation_postings_guard_ck
  BEFORE UPDATE ON leave_rotation_postings
  FOR EACH ROW EXECUTE FUNCTION leave_change_guard();
--> statement-breakpoint
CREATE TRIGGER leave_rotation_postings_fixed_ck
  BEFORE UPDATE ON leave_rotation_postings
  FOR EACH ROW EXECUTE FUNCTION leave_posting_fixed();
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON leave_settings, leave_year_starts, leave_type_changes, leave_rotation_postings, leave_year_end_runs, leave_encashments, leave_absence_alerts FROM solarhr_app;
-- <<< hand-written
