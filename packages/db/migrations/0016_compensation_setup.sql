CREATE TYPE "public"."comp_status" AS ENUM('draft', 'pending', 'active', 'superseded', 'rejected', 'withdrawn');--> statement-breakpoint
CREATE TABLE "allowance_exceptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"allowance_key" text NOT NULL,
	"amount_enc" text NOT NULL,
	"reason" text NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"status" "comp_status" DEFAULT 'pending' NOT NULL,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "allowance_exceptions_dates_ck" CHECK ("allowance_exceptions"."to_date" >= "allowance_exceptions"."from_date")
);
--> statement-breakpoint
ALTER TABLE "allowance_exceptions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "contribution_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"pf_member" boolean DEFAULT true NOT NULL,
	"pf_restrict_to_ceiling" boolean DEFAULT true NOT NULL,
	"pf_eps_member" boolean DEFAULT true NOT NULL,
	"pf_voluntary_kind" text DEFAULT 'none' NOT NULL,
	"pf_voluntary_amount" bigint,
	"pf_voluntary_percent" text,
	"esi_is_disabled" boolean DEFAULT false NOT NULL,
	"esi_within_disability_waiver" boolean DEFAULT false NOT NULL,
	"state_code" text NOT NULL,
	"pt_is_woman" boolean DEFAULT false NOT NULL,
	"pt_exempt" boolean DEFAULT false NOT NULL,
	"lwf_applicable" boolean DEFAULT true NOT NULL,
	"min_wage_zone" text,
	"min_wage_skill" text,
	"status" "comp_status" DEFAULT 'pending' NOT NULL,
	"note" text,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contribution_settings_dates_ck" CHECK ("contribution_settings"."effective_to" is null or "contribution_settings"."effective_to" >= "contribution_settings"."effective_from"),
	CONSTRAINT "contribution_settings_vpf_ck" CHECK (("contribution_settings"."pf_voluntary_kind" = 'none' and "contribution_settings"."pf_voluntary_amount" is null and "contribution_settings"."pf_voluntary_percent" is null)
        or ("contribution_settings"."pf_voluntary_kind" = 'amount' and "contribution_settings"."pf_voluntary_amount" is not null and "contribution_settings"."pf_voluntary_amount" >= 0)
        or ("contribution_settings"."pf_voluntary_kind" = 'percent' and "contribution_settings"."pf_voluntary_percent" is not null))
);
--> statement-breakpoint
ALTER TABLE "contribution_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "grade_structure_maps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"grade_id" uuid NOT NULL,
	"structure_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"status" "comp_status" DEFAULT 'pending' NOT NULL,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "grade_structure_maps_dates_ck" CHECK ("grade_structure_maps"."effective_to" is null or "grade_structure_maps"."effective_to" >= "grade_structure_maps"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "grade_structure_maps" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pay_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"structure_version_id" uuid NOT NULL,
	"annual_pay_enc" text NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"reason" text NOT NULL,
	"note" text,
	"status" "comp_status" DEFAULT 'pending' NOT NULL,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_assignments_dates_ck" CHECK ("pay_assignments"."effective_to" is null or "pay_assignments"."effective_to" >= "pay_assignments"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "pay_assignments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "salary_components" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"label" text NOT NULL,
	"category" text NOT NULL,
	"formula" text NOT NULL,
	"eligibility" text,
	"paid" boolean DEFAULT true NOT NULL,
	"taxable" boolean DEFAULT true NOT NULL,
	"prorate" boolean DEFAULT true NOT NULL,
	"description" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "salary_components" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "salary_structure_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"structure_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"status" "comp_status" DEFAULT 'draft' NOT NULL,
	"components" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"change_note" text DEFAULT '' NOT NULL,
	"validation" jsonb,
	"submitted_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "salary_structure_versions_dates_ck" CHECK ("salary_structure_versions"."effective_to" is null or "salary_structure_versions"."effective_to" >= "salary_structure_versions"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "salary_structure_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "salary_structures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "salary_structures" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "allowance_exceptions" ADD CONSTRAINT "allowance_exceptions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allowance_exceptions" ADD CONSTRAINT "allowance_exceptions_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contribution_settings" ADD CONSTRAINT "contribution_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contribution_settings" ADD CONSTRAINT "contribution_settings_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grade_structure_maps" ADD CONSTRAINT "grade_structure_maps_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grade_structure_maps" ADD CONSTRAINT "grade_structure_maps_grade_id_grades_id_fk" FOREIGN KEY ("grade_id") REFERENCES "public"."grades"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grade_structure_maps" ADD CONSTRAINT "grade_structure_maps_structure_id_salary_structures_id_fk" FOREIGN KEY ("structure_id") REFERENCES "public"."salary_structures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_assignments" ADD CONSTRAINT "pay_assignments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_assignments" ADD CONSTRAINT "pay_assignments_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_assignments" ADD CONSTRAINT "pay_assignments_structure_version_id_salary_structure_versions_id_fk" FOREIGN KEY ("structure_version_id") REFERENCES "public"."salary_structure_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_components" ADD CONSTRAINT "salary_components_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_structure_versions" ADD CONSTRAINT "salary_structure_versions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_structure_versions" ADD CONSTRAINT "salary_structure_versions_structure_id_salary_structures_id_fk" FOREIGN KEY ("structure_id") REFERENCES "public"."salary_structures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_structures" ADD CONSTRAINT "salary_structures_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "allowance_exceptions_employment_idx" ON "allowance_exceptions" USING btree ("employment_id","from_date");--> statement-breakpoint
CREATE INDEX "contribution_settings_employment_idx" ON "contribution_settings" USING btree ("employment_id","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "contribution_settings_pending_uq" ON "contribution_settings" USING btree ("employment_id") WHERE "contribution_settings"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "grade_structure_maps_grade_idx" ON "grade_structure_maps" USING btree ("grade_id","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "grade_structure_maps_pending_uq" ON "grade_structure_maps" USING btree ("grade_id") WHERE "grade_structure_maps"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "pay_assignments_employment_idx" ON "pay_assignments" USING btree ("employment_id","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "pay_assignments_pending_uq" ON "pay_assignments" USING btree ("employment_id") WHERE "pay_assignments"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "salary_components_code_rev_uq" ON "salary_components" USING btree ("org_id","code","revision");--> statement-breakpoint
CREATE INDEX "salary_components_code_idx" ON "salary_components" USING btree ("org_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "salary_structure_versions_no_uq" ON "salary_structure_versions" USING btree ("structure_id","version_no");--> statement-breakpoint
CREATE INDEX "salary_structure_versions_structure_idx" ON "salary_structure_versions" USING btree ("structure_id","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "salary_structures_code_uq" ON "salary_structures" USING btree ("org_id","code");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "allowance_exceptions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("allowance_exceptions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("allowance_exceptions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "contribution_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("contribution_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("contribution_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "grade_structure_maps" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("grade_structure_maps"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("grade_structure_maps"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "pay_assignments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("pay_assignments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("pay_assignments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "salary_components" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("salary_components"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("salary_components"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "salary_structure_versions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("salary_structure_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("salary_structure_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "salary_structures" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("salary_structures"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("salary_structures"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- Guards (WP-30). Nothing below can be bypassed by application code.
-- 1. Two rows of the same key never cover the same day while both are approved.
CREATE FUNCTION comp_no_overlap() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  clash uuid;
BEGIN
  IF NEW.status NOT IN ('active', 'superseded') THEN
    RETURN NEW;
  END IF;
  EXECUTE format(
    'SELECT t.id FROM %I t WHERE t.%I = $1 AND t.id <> $2 AND t.status IN (''active'', ''superseded'') '
    || 'AND daterange(t.effective_from, t.effective_to, ''[]'') && daterange($3, $4, ''[]'') LIMIT 1',
    TG_TABLE_NAME, TG_ARGV[0])
  INTO clash
  USING (to_jsonb(NEW) ->> TG_ARGV[0])::uuid, NEW.id, NEW.effective_from, NEW.effective_to;
  IF clash IS NOT NULL THEN
    RAISE EXCEPTION '% already has an approved row covering these dates', TG_TABLE_NAME
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER salary_structure_versions_no_overlap
  BEFORE INSERT OR UPDATE ON salary_structure_versions
  FOR EACH ROW EXECUTE FUNCTION comp_no_overlap('structure_id');
--> statement-breakpoint
CREATE TRIGGER grade_structure_maps_no_overlap
  BEFORE INSERT OR UPDATE ON grade_structure_maps
  FOR EACH ROW EXECUTE FUNCTION comp_no_overlap('grade_id');
--> statement-breakpoint
CREATE TRIGGER pay_assignments_no_overlap
  BEFORE INSERT OR UPDATE ON pay_assignments
  FOR EACH ROW EXECUTE FUNCTION comp_no_overlap('employment_id');
--> statement-breakpoint
CREATE TRIGGER contribution_settings_no_overlap
  BEFORE INSERT OR UPDATE ON contribution_settings
  FOR EACH ROW EXECUTE FUNCTION comp_no_overlap('employment_id');
--> statement-breakpoint
-- 2. Content is frozen once submitted, status moves only along the approval path, and a sealed
--    amount is never overwritten: a different amount is a new row.
CREATE FUNCTION comp_guard_update() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  movable text[] := ARRAY['status', 'effective_to', 'decided_at', 'updated_at', 'updated_by'];
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT (
      (OLD.status = 'draft' AND NEW.status IN ('pending', 'withdrawn'))
      OR (OLD.status = 'pending' AND NEW.status IN ('active', 'rejected', 'withdrawn', 'draft'))
      OR (OLD.status = 'active' AND NEW.status = 'superseded')
    ) THEN
      RAISE EXCEPTION '% cannot move from % to %', TG_TABLE_NAME, OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'salary_structure_versions' THEN
    movable := movable || ARRAY['submitted_at', 'validation'];
    IF OLD.status = 'draft' THEN
      movable := movable || ARRAY['components', 'effective_from', 'change_note'];
    END IF;
  END IF;
  IF (to_jsonb(NEW) - movable) IS DISTINCT FROM (to_jsonb(OLD) - movable) THEN
    RAISE EXCEPTION 'a submitted % row is never edited: propose a new one', TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER salary_structure_versions_guard BEFORE UPDATE ON salary_structure_versions
  FOR EACH ROW EXECUTE FUNCTION comp_guard_update();
--> statement-breakpoint
CREATE TRIGGER grade_structure_maps_guard BEFORE UPDATE ON grade_structure_maps
  FOR EACH ROW EXECUTE FUNCTION comp_guard_update();
--> statement-breakpoint
CREATE TRIGGER pay_assignments_guard BEFORE UPDATE ON pay_assignments
  FOR EACH ROW EXECUTE FUNCTION comp_guard_update();
--> statement-breakpoint
CREATE TRIGGER contribution_settings_guard BEFORE UPDATE ON contribution_settings
  FOR EACH ROW EXECUTE FUNCTION comp_guard_update();
--> statement-breakpoint
CREATE TRIGGER allowance_exceptions_guard BEFORE UPDATE ON allowance_exceptions
  FOR EACH ROW EXECUTE FUNCTION comp_guard_update();
--> statement-breakpoint
-- 3. Components are append-only (a revision is a new row); nothing here is hard-deleted.
REVOKE UPDATE, DELETE, TRUNCATE ON salary_components FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON salary_structures, salary_structure_versions, grade_structure_maps, pay_assignments, contribution_settings, allowance_exceptions FROM solarhr_app;
