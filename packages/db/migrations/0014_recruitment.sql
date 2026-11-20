CREATE TYPE "public"."opening_employment_type" AS ENUM('full_time', 'part_time', 'contract', 'internship');--> statement-breakpoint
CREATE TYPE "public"."opening_status" AS ENUM('draft', 'published', 'unpublished', 'closed');--> statement-breakpoint
CREATE TYPE "public"."referral_reward_state" AS ENUM('eligible', 'due', 'paid', 'not_applicable');--> statement-breakpoint
CREATE TYPE "public"."requisition_reason" AS ENUM('new_seat', 'replacement');--> statement-breakpoint
CREATE TYPE "public"."requisition_state" AS ENUM('draft', 'submitted', 'approved', 'rejected', 'on_hold', 'cancelled', 'filled', 'closed');--> statement-breakpoint
CREATE TABLE "recruitment_agencies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"contact_name" text,
	"contact_email" text,
	"contact_phone" text,
	"fee_terms" text,
	"fee_percent" numeric(5, 2),
	"fee_fixed_paise" bigint,
	"agreement_from" date,
	"agreement_to" date,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recruitment_agencies_name_uq" UNIQUE("org_id","name"),
	CONSTRAINT "recruitment_agencies_fee_ck" CHECK (("recruitment_agencies"."fee_percent" is null or "recruitment_agencies"."fee_percent" between 0 and 100) and ("recruitment_agencies"."fee_fixed_paise" is null or "recruitment_agencies"."fee_fixed_paise" >= 0))
);
--> statement-breakpoint
ALTER TABLE "recruitment_agencies" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "application_referrals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"referrer_person_id" uuid NOT NULL,
	"reward_state" "referral_reward_state" DEFAULT 'eligible' NOT NULL,
	"eligible_on" date,
	"due_on" date,
	"paid_on" date,
	"note" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_referrals_application_uq" UNIQUE("application_id")
);
--> statement-breakpoint
ALTER TABLE "application_referrals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"number" text NOT NULL,
	"opening_id" uuid NOT NULL,
	"requisition_id" uuid NOT NULL,
	"department_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"candidate_user_id" uuid,
	"full_name" text NOT NULL,
	"phone" text NOT NULL,
	"email" text,
	"total_experience_years" numeric(4, 1),
	"current_location" text,
	"notice_period_days" integer,
	"solar_experience" boolean,
	"solar_experience_years" numeric(4, 1),
	"experience_summary" text,
	"extra_answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"resume_document_id" uuid,
	"source_type_id" uuid NOT NULL,
	"tracking_link_id" uuid,
	"tracking_ref" text,
	"agency_id" uuid,
	"entered_by_user_id" uuid,
	"consent_purpose" text NOT NULL,
	"consent_text" text NOT NULL,
	"consent_version" text NOT NULL,
	"consent_method" text NOT NULL,
	"consented_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "applications_org_number_uq" UNIQUE("org_id","number"),
	CONSTRAINT "applications_phone_opening_uq" UNIQUE("opening_id","phone")
);
--> statement-breakpoint
ALTER TABLE "applications" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "jd_template_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"summary" text NOT NULL,
	"responsibilities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"requirements" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jd_template_versions_uq" UNIQUE("template_id","version")
);
--> statement-breakpoint
ALTER TABLE "jd_template_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "jd_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"designation_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jd_templates_org_name_uq" UNIQUE("org_id","name")
);
--> statement-breakpoint
ALTER TABLE "jd_templates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "job_openings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"requisition_id" uuid NOT NULL,
	"position_id" uuid NOT NULL,
	"department_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"slug" text,
	"status" "opening_status" DEFAULT 'draft' NOT NULL,
	"public_title" text NOT NULL,
	"summary" text NOT NULL,
	"jd_source" text,
	"jd_template_version_id" uuid,
	"jd_summary" text DEFAULT '' NOT NULL,
	"jd_responsibilities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"jd_requirements" text,
	"key_requirements" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"location_id" uuid,
	"location_label" text NOT NULL,
	"employment_type" "opening_employment_type" DEFAULT 'full_time' NOT NULL,
	"experience_min_years" integer,
	"experience_max_years" integer,
	"closes_on" date,
	"show_pay" boolean DEFAULT false NOT NULL,
	"pay_text" text,
	"published_at" timestamp with time zone,
	"published_by" uuid,
	"closed_at" timestamp with time zone,
	"close_reason" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_openings_requisition_uq" UNIQUE("requisition_id"),
	CONSTRAINT "job_openings_experience_ck" CHECK ("job_openings"."experience_min_years" is null or "job_openings"."experience_max_years" is null or "job_openings"."experience_max_years" >= "job_openings"."experience_min_years")
);
--> statement-breakpoint
ALTER TABLE "job_openings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "requisitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"number" text NOT NULL,
	"position_id" uuid,
	"position_change_request_id" uuid,
	"proposed_seat" jsonb,
	"state" "requisition_state" DEFAULT 'draft' NOT NULL,
	"reason" "requisition_reason" NOT NULL,
	"replaces_person_id" uuid,
	"replaced_left_on" date,
	"title" text NOT NULL,
	"designation_id" uuid,
	"department_id" uuid NOT NULL,
	"grade_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"location_id" uuid,
	"cost_centre_id" uuid,
	"budget_min_paise" bigint NOT NULL,
	"budget_max_paise" bigint NOT NULL,
	"target_join_date" date NOT NULL,
	"justification" text NOT NULL,
	"hiring_manager_user_id" uuid,
	"recruiter_user_id" uuid,
	"returned_comment" text,
	"close_reason" text,
	"submitted_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "requisitions_org_number_uq" UNIQUE("org_id","number"),
	CONSTRAINT "requisitions_budget_ck" CHECK ("requisitions"."budget_min_paise" >= 0 and "requisitions"."budget_max_paise" >= "requisitions"."budget_min_paise"),
	CONSTRAINT "requisitions_seat_ck" CHECK ("requisitions"."position_id" is not null or "requisitions"."position_change_request_id" is not null or "requisitions"."proposed_seat" is not null)
);
--> statement-breakpoint
ALTER TABLE "requisitions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "recruitment_source_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recruitment_source_types_uq" UNIQUE("org_id","key")
);
--> statement-breakpoint
ALTER TABLE "recruitment_source_types" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "opening_tracking_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"opening_id" uuid NOT NULL,
	"source_type_id" uuid NOT NULL,
	"label" text NOT NULL,
	"ref" text NOT NULL,
	"referrer_person_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opening_tracking_links_ref_uq" UNIQUE("org_id","ref"),
	CONSTRAINT "opening_tracking_links_label_uq" UNIQUE("opening_id","label")
);
--> statement-breakpoint
ALTER TABLE "opening_tracking_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "recruitment_agencies" ADD CONSTRAINT "recruitment_agencies_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_referrals" ADD CONSTRAINT "application_referrals_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_referrals" ADD CONSTRAINT "application_referrals_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_referrals" ADD CONSTRAINT "application_referrals_referrer_person_id_people_id_fk" FOREIGN KEY ("referrer_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_opening_id_job_openings_id_fk" FOREIGN KEY ("opening_id") REFERENCES "public"."job_openings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_requisition_id_requisitions_id_fk" FOREIGN KEY ("requisition_id") REFERENCES "public"."requisitions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_candidate_user_id_users_id_fk" FOREIGN KEY ("candidate_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_resume_document_id_documents_id_fk" FOREIGN KEY ("resume_document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_source_type_id_recruitment_source_types_id_fk" FOREIGN KEY ("source_type_id") REFERENCES "public"."recruitment_source_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_tracking_link_id_opening_tracking_links_id_fk" FOREIGN KEY ("tracking_link_id") REFERENCES "public"."opening_tracking_links"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_agency_id_recruitment_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."recruitment_agencies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_entered_by_user_id_users_id_fk" FOREIGN KEY ("entered_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jd_template_versions" ADD CONSTRAINT "jd_template_versions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jd_template_versions" ADD CONSTRAINT "jd_template_versions_template_id_jd_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."jd_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jd_templates" ADD CONSTRAINT "jd_templates_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jd_templates" ADD CONSTRAINT "jd_templates_designation_id_designations_id_fk" FOREIGN KEY ("designation_id") REFERENCES "public"."designations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_openings" ADD CONSTRAINT "job_openings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_openings" ADD CONSTRAINT "job_openings_requisition_id_requisitions_id_fk" FOREIGN KEY ("requisition_id") REFERENCES "public"."requisitions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_openings" ADD CONSTRAINT "job_openings_position_id_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_openings" ADD CONSTRAINT "job_openings_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_openings" ADD CONSTRAINT "job_openings_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_openings" ADD CONSTRAINT "job_openings_jd_template_version_id_jd_template_versions_id_fk" FOREIGN KEY ("jd_template_version_id") REFERENCES "public"."jd_template_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_openings" ADD CONSTRAINT "job_openings_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requisitions" ADD CONSTRAINT "requisitions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requisitions" ADD CONSTRAINT "requisitions_position_id_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requisitions" ADD CONSTRAINT "requisitions_position_change_request_id_position_change_requests_id_fk" FOREIGN KEY ("position_change_request_id") REFERENCES "public"."position_change_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requisitions" ADD CONSTRAINT "requisitions_replaces_person_id_people_id_fk" FOREIGN KEY ("replaces_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requisitions" ADD CONSTRAINT "requisitions_designation_id_designations_id_fk" FOREIGN KEY ("designation_id") REFERENCES "public"."designations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requisitions" ADD CONSTRAINT "requisitions_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requisitions" ADD CONSTRAINT "requisitions_grade_id_grades_id_fk" FOREIGN KEY ("grade_id") REFERENCES "public"."grades"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requisitions" ADD CONSTRAINT "requisitions_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requisitions" ADD CONSTRAINT "requisitions_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requisitions" ADD CONSTRAINT "requisitions_cost_centre_id_cost_centres_id_fk" FOREIGN KEY ("cost_centre_id") REFERENCES "public"."cost_centres"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requisitions" ADD CONSTRAINT "requisitions_hiring_manager_user_id_users_id_fk" FOREIGN KEY ("hiring_manager_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requisitions" ADD CONSTRAINT "requisitions_recruiter_user_id_users_id_fk" FOREIGN KEY ("recruiter_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recruitment_source_types" ADD CONSTRAINT "recruitment_source_types_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_tracking_links" ADD CONSTRAINT "opening_tracking_links_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_tracking_links" ADD CONSTRAINT "opening_tracking_links_opening_id_job_openings_id_fk" FOREIGN KEY ("opening_id") REFERENCES "public"."job_openings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_tracking_links" ADD CONSTRAINT "opening_tracking_links_source_type_id_recruitment_source_types_id_fk" FOREIGN KEY ("source_type_id") REFERENCES "public"."recruitment_source_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_tracking_links" ADD CONSTRAINT "opening_tracking_links_referrer_person_id_people_id_fk" FOREIGN KEY ("referrer_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "applications_candidate_opening_uq" ON "applications" USING btree ("opening_id","candidate_user_id") WHERE "applications"."candidate_user_id" is not null;--> statement-breakpoint
CREATE INDEX "applications_opening_idx" ON "applications" USING btree ("org_id","opening_id","submitted_at");--> statement-breakpoint
CREATE INDEX "applications_candidate_idx" ON "applications" USING btree ("org_id","candidate_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "job_openings_slug_uq" ON "job_openings" USING btree ("org_id","slug") WHERE "job_openings"."slug" is not null;--> statement-breakpoint
CREATE INDEX "job_openings_status_idx" ON "job_openings" USING btree ("org_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "requisitions_one_open_per_seat_uq" ON "requisitions" USING btree ("org_id","position_id") WHERE "requisitions"."position_id" is not null and "requisitions"."state" in ('draft','submitted','approved','on_hold');--> statement-breakpoint
CREATE INDEX "requisitions_state_idx" ON "requisitions" USING btree ("org_id","state");--> statement-breakpoint
CREATE INDEX "requisitions_department_idx" ON "requisitions" USING btree ("org_id","department_id");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "recruitment_agencies" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("recruitment_agencies"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("recruitment_agencies"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "application_referrals" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("application_referrals"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("application_referrals"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "applications" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("applications"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("applications"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "jd_template_versions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("jd_template_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("jd_template_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "jd_templates" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("jd_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("jd_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "job_openings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("job_openings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("job_openings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "requisitions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("requisitions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("requisitions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "recruitment_source_types" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("recruitment_source_types"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("recruitment_source_types"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "opening_tracking_links" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("opening_tracking_links"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("opening_tracking_links"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- Guards (WP-13). The library keeps every version: a change is a new version.
CREATE FUNCTION jd_template_versions_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'jd_template_versions are append-only (% rejected)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER jd_template_versions_no_update_delete
  BEFORE UPDATE OR DELETE ON jd_template_versions
  FOR EACH ROW EXECUTE FUNCTION jd_template_versions_reject_change();
--> statement-breakpoint
CREATE TRIGGER jd_template_versions_no_truncate
  BEFORE TRUNCATE ON jd_template_versions
  FOR EACH STATEMENT EXECUTE FUNCTION jd_template_versions_reject_change();
--> statement-breakpoint
-- An opening exists only for an approved requisition, and its URL part never changes.
CREATE FUNCTION job_openings_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  req_state requisition_state;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT state INTO req_state FROM requisitions WHERE id = NEW.requisition_id;
    IF req_state IS DISTINCT FROM 'approved' THEN
      RAISE EXCEPTION 'an opening needs an approved requisition (requisition % is %)', NEW.requisition_id, req_state
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD.slug IS NOT NULL AND NEW.slug IS DISTINCT FROM OLD.slug THEN
    RAISE EXCEPTION 'the URL part of an opening never changes'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER job_openings_guard_ck
  BEFORE INSERT OR UPDATE ON job_openings
  FOR EACH ROW EXECUTE FUNCTION job_openings_guard();
--> statement-breakpoint
-- Requisitions, openings and applications are closed or cancelled, never hard-deleted by the application.
REVOKE DELETE, TRUNCATE ON requisitions, job_openings, applications, application_referrals, jd_template_versions FROM solarhr_app;
