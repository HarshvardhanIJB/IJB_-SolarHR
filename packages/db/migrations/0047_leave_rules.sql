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
CREATE TABLE "leave_base_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_base_locations_dates_ck" CHECK ("leave_base_locations"."effective_to" is null or "leave_base_locations"."effective_to" >= "leave_base_locations"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "leave_base_locations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_encashments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"leave_type_id" uuid NOT NULL,
	"milli_days" integer NOT NULL,
	"amount_enc" text,
	"wage_category" text,
	"rule_version_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"source" text NOT NULL,
	"year_from" date NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"pay_run_id" uuid,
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
CREATE TABLE "leave_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"year_start_month" integer DEFAULT 1 NOT NULL,
	"absence_alert_days" integer,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_settings_org_uq" UNIQUE("org_id"),
	CONSTRAINT "leave_settings_month_ck" CHECK ("leave_settings"."year_start_month" between 1 and 12)
);
--> statement-breakpoint
ALTER TABLE "leave_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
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
ALTER TABLE "leave_ledger_entries" DROP CONSTRAINT "leave_ledger_entries_source_ck";--> statement-breakpoint
ALTER TABLE "leave_types" DROP CONSTRAINT "leave_types_category_ck";--> statement-breakpoint
ALTER TABLE "leave_requests" ADD COLUMN "details" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "leave_type_versions" ADD COLUMN "rules" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "leave_absence_alerts" ADD CONSTRAINT "leave_absence_alerts_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_absence_alerts" ADD CONSTRAINT "leave_absence_alerts_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_base_locations" ADD CONSTRAINT "leave_base_locations_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_base_locations" ADD CONSTRAINT "leave_base_locations_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_base_locations" ADD CONSTRAINT "leave_base_locations_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_encashments" ADD CONSTRAINT "leave_encashments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_encashments" ADD CONSTRAINT "leave_encashments_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_encashments" ADD CONSTRAINT "leave_encashments_leave_type_id_leave_types_id_fk" FOREIGN KEY ("leave_type_id") REFERENCES "public"."leave_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_settings" ADD CONSTRAINT "leave_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_year_end_lines" ADD CONSTRAINT "leave_year_end_lines_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_year_end_lines" ADD CONSTRAINT "leave_year_end_lines_run_id_leave_year_end_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."leave_year_end_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_year_end_lines" ADD CONSTRAINT "leave_year_end_lines_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_year_end_lines" ADD CONSTRAINT "leave_year_end_lines_leave_type_id_leave_types_id_fk" FOREIGN KEY ("leave_type_id") REFERENCES "public"."leave_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_year_end_runs" ADD CONSTRAINT "leave_year_end_runs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "leave_base_locations_person_idx" ON "leave_base_locations" USING btree ("org_id","person_id","effective_from");--> statement-breakpoint
CREATE INDEX "leave_encashments_person_idx" ON "leave_encashments" USING btree ("org_id","person_id");--> statement-breakpoint
CREATE INDEX "leave_encashments_run_idx" ON "leave_encashments" USING btree ("org_id","pay_run_id");--> statement-breakpoint
CREATE INDEX "leave_year_end_lines_person_idx" ON "leave_year_end_lines" USING btree ("org_id","person_id","leave_type_id");--> statement-breakpoint
CREATE UNIQUE INDEX "leave_year_end_runs_open_uq" ON "leave_year_end_runs" USING btree ("org_id","year_from") WHERE "leave_year_end_runs"."status" in ('draft', 'pending');--> statement-breakpoint
ALTER TABLE "leave_ledger_entries" ADD CONSTRAINT "leave_ledger_entries_source_ck" CHECK ("leave_ledger_entries"."source_type" in ('accrual', 'comp_off', 'request', 'request_release', 'adjustment', 'expiry', 'opening', 'year_end', 'encashment', 'rotation'));--> statement-breakpoint
ALTER TABLE "leave_types" ADD CONSTRAINT "leave_types_category_ck" CHECK ("leave_types"."category" in ('earned', 'casual', 'sick', 'comp_off', 'unpaid', 'maternity', 'paternity', 'bereavement', 'optional_holiday', 'rotation', 'custom'));--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_absence_alerts" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_absence_alerts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_absence_alerts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_base_locations" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_base_locations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_base_locations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_encashments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_encashments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_encashments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_year_end_lines" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_year_end_lines"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_year_end_lines"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_year_end_runs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_year_end_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_year_end_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- >>> hand-written: leave rules guards (keep this block when the migration is renumbered)
-- What was asked for cannot be edited, and a status only moves the legal way.
CREATE FUNCTION leave_encashment_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.person_id <> OLD.person_id OR NEW.leave_type_id <> OLD.leave_type_id
     OR NEW.milli_days <> OLD.milli_days OR NEW.source <> OLD.source
     OR NEW.amount_enc IS DISTINCT FROM OLD.amount_enc THEN
    RAISE EXCEPTION 'an encashment cannot be edited' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected', 'withdrawn', 'sent_back'))
    OR (OLD.status = 'sent_back' AND NEW.status IN ('pending', 'withdrawn'))
    OR (OLD.status = 'approved' AND NEW.status = 'paid')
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
REVOKE DELETE, TRUNCATE ON leave_settings, leave_base_locations, leave_year_end_runs, leave_encashments, leave_absence_alerts FROM solarhr_app;
-- <<< hand-written
