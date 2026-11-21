CREATE TABLE "appointment_letters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"offer_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"document_id" uuid,
	"issue_date" date NOT NULL,
	"issued_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "appointment_letters_status_ck" CHECK ("appointment_letters"."status" in ('queued', 'rendering', 'ready', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "appointment_letters" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "offer_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"offer_id" uuid NOT NULL,
	"version_id" uuid,
	"kind" text NOT NULL,
	"actor_id" uuid,
	"actor_kind" text DEFAULT 'staff' NOT NULL,
	"note" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "offer_events_actor_ck" CHECK ("offer_events"."actor_kind" in ('staff', 'candidate', 'system'))
);
--> statement-breakpoint
ALTER TABLE "offer_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "offer_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"offer_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"lead_days" integer NOT NULL,
	"sent" boolean DEFAULT true NOT NULL,
	"handled_on" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "offer_reminders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "offer_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"validity_days" integer NOT NULL,
	"reminder_days" smallint[] NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "offer_settings_validity_ck" CHECK ("offer_settings"."validity_days" between 1 and 90)
);
--> statement-breakpoint
ALTER TABLE "offer_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "offer_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"offer_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"structure_version_id" uuid NOT NULL,
	"annual_pay_enc" text NOT NULL,
	"current_pay_enc" text,
	"breakdown_enc" text NOT NULL,
	"joining_date" date NOT NULL,
	"valid_until" date NOT NULL,
	"location_id" uuid,
	"work_state" text,
	"probation_months" integer,
	"notice_days" integer,
	"band_state" text DEFAULT 'none' NOT NULL,
	"budget_state" text DEFAULT 'none' NOT NULL,
	"band_exception" boolean DEFAULT false NOT NULL,
	"budget_exception" boolean DEFAULT false NOT NULL,
	"exception_reason" text,
	"wage_ok" boolean DEFAULT false NOT NULL,
	"change_summary" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"returned_comment" text,
	"submitted_at" timestamp with time zone,
	"approved_at" timestamp with time zone,
	"letter_state" text DEFAULT 'none' NOT NULL,
	"letter_attempts" integer DEFAULT 0 NOT NULL,
	"letter_document_id" uuid,
	"signing_request_id" uuid,
	"sent_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "offer_versions_status_ck" CHECK ("status" in ('draft', 'pending', 'approved', 'returned', 'rejected', 'superseded')),
	CONSTRAINT "offer_versions_letter_ck" CHECK ("offer_versions"."letter_state" in ('none', 'queued', 'rendering', 'ready', 'failed')),
	CONSTRAINT "offer_versions_band_ck" CHECK ("offer_versions"."band_state" in ('none', 'below', 'within', 'above')),
	CONSTRAINT "offer_versions_budget_ck" CHECK ("offer_versions"."budget_state" in ('none', 'below', 'within', 'above')),
	CONSTRAINT "offer_versions_probation_ck" CHECK ("offer_versions"."probation_months" is null or "offer_versions"."probation_months" between 0 and 36),
	CONSTRAINT "offer_versions_notice_ck" CHECK ("offer_versions"."notice_days" is null or "offer_versions"."notice_days" >= 0)
);
--> statement-breakpoint
ALTER TABLE "offer_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"candidate_user_id" uuid,
	"opening_id" uuid NOT NULL,
	"requisition_id" uuid NOT NULL,
	"position_id" uuid NOT NULL,
	"grade_id" uuid NOT NULL,
	"department_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"state" text DEFAULT 'draft' NOT NULL,
	"state_before_withdrawal" text,
	"current_version_no" integer DEFAULT 1 NOT NULL,
	"sent_at" timestamp with time zone,
	"first_viewed_at" timestamp with time zone,
	"responded_at" timestamp with time zone,
	"accepted_version_id" uuid,
	"withdraw_reason" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "offers_state_ck" CHECK ("state" in ('draft', 'pending_approval', 'rejected', 'approved', 'sent', 'revision_requested', 'accepted', 'declined', 'expired', 'withdrawal_pending', 'withdrawn'))
);
--> statement-breakpoint
ALTER TABLE "offers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "appointment_letters" ADD CONSTRAINT "appointment_letters_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment_letters" ADD CONSTRAINT "appointment_letters_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment_letters" ADD CONSTRAINT "appointment_letters_version_id_offer_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."offer_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment_letters" ADD CONSTRAINT "appointment_letters_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_events" ADD CONSTRAINT "offer_events_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_events" ADD CONSTRAINT "offer_events_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_events" ADD CONSTRAINT "offer_events_version_id_offer_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."offer_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_reminders" ADD CONSTRAINT "offer_reminders_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_reminders" ADD CONSTRAINT "offer_reminders_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_reminders" ADD CONSTRAINT "offer_reminders_version_id_offer_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."offer_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_settings" ADD CONSTRAINT "offer_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_versions" ADD CONSTRAINT "offer_versions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_versions" ADD CONSTRAINT "offer_versions_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_versions" ADD CONSTRAINT "offer_versions_structure_version_id_salary_structure_versions_id_fk" FOREIGN KEY ("structure_version_id") REFERENCES "public"."salary_structure_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_versions" ADD CONSTRAINT "offer_versions_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_versions" ADD CONSTRAINT "offer_versions_letter_document_id_documents_id_fk" FOREIGN KEY ("letter_document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_versions" ADD CONSTRAINT "offer_versions_signing_request_id_signing_requests_id_fk" FOREIGN KEY ("signing_request_id") REFERENCES "public"."signing_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_candidate_user_id_users_id_fk" FOREIGN KEY ("candidate_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_opening_id_job_openings_id_fk" FOREIGN KEY ("opening_id") REFERENCES "public"."job_openings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_requisition_id_requisitions_id_fk" FOREIGN KEY ("requisition_id") REFERENCES "public"."requisitions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_position_id_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_grade_id_grades_id_fk" FOREIGN KEY ("grade_id") REFERENCES "public"."grades"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "appointment_letters_offer_idx" ON "appointment_letters" USING btree ("org_id","offer_id");--> statement-breakpoint
CREATE INDEX "appointment_letters_status_idx" ON "appointment_letters" USING btree ("status");--> statement-breakpoint
CREATE INDEX "offer_events_offer_idx" ON "offer_events" USING btree ("org_id","offer_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "offer_reminders_uq" ON "offer_reminders" USING btree ("version_id","lead_days");--> statement-breakpoint
CREATE UNIQUE INDEX "offer_settings_org_uq" ON "offer_settings" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "offer_versions_no_uq" ON "offer_versions" USING btree ("offer_id","version_no");--> statement-breakpoint
CREATE INDEX "offer_versions_offer_idx" ON "offer_versions" USING btree ("org_id","offer_id");--> statement-breakpoint
CREATE INDEX "offer_versions_letter_idx" ON "offer_versions" USING btree ("letter_state");--> statement-breakpoint
CREATE UNIQUE INDEX "offers_application_uq" ON "offers" USING btree ("application_id");--> statement-breakpoint
CREATE INDEX "offers_state_idx" ON "offers" USING btree ("org_id","state");--> statement-breakpoint
CREATE INDEX "offers_candidate_user_idx" ON "offers" USING btree ("org_id","candidate_user_id");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "appointment_letters" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("appointment_letters"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("appointment_letters"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "offer_events" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("offer_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("offer_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "offer_reminders" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("offer_reminders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("offer_reminders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "offer_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("offer_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("offer_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "offer_versions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("offer_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("offer_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "offers" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("offers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("offers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- Guards (WP-16). A proposal's content is frozen once it leaves draft: a changed proposal is a new
-- version. A version only moves along the allowed lines (draft, pending, then approved, returned or
-- rejected; an approved one may be superseded). An offer never changes whose it is. History rows are
-- written once; nothing is deleted by the application role.
CREATE OR REPLACE FUNCTION offer_versions_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.offer_id IS DISTINCT FROM OLD.offer_id
    OR NEW.org_id IS DISTINCT FROM OLD.org_id
    OR NEW.version_no IS DISTINCT FROM OLD.version_no THEN
    RAISE EXCEPTION 'an offer version cannot move to another offer or number' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'draft' AND (
    NEW.structure_version_id IS DISTINCT FROM OLD.structure_version_id
    OR NEW.annual_pay_enc IS DISTINCT FROM OLD.annual_pay_enc
    OR NEW.current_pay_enc IS DISTINCT FROM OLD.current_pay_enc
    OR NEW.breakdown_enc IS DISTINCT FROM OLD.breakdown_enc
    OR NEW.joining_date IS DISTINCT FROM OLD.joining_date
    OR NEW.valid_until IS DISTINCT FROM OLD.valid_until
    OR NEW.location_id IS DISTINCT FROM OLD.location_id
    OR NEW.work_state IS DISTINCT FROM OLD.work_state
    OR NEW.probation_months IS DISTINCT FROM OLD.probation_months
    OR NEW.notice_days IS DISTINCT FROM OLD.notice_days
    OR NEW.band_state IS DISTINCT FROM OLD.band_state
    OR NEW.budget_state IS DISTINCT FROM OLD.budget_state
    OR NEW.band_exception IS DISTINCT FROM OLD.band_exception
    OR NEW.budget_exception IS DISTINCT FROM OLD.budget_exception
    OR NEW.exception_reason IS DISTINCT FROM OLD.exception_reason
    OR NEW.wage_ok IS DISTINCT FROM OLD.wage_ok
    OR NEW.change_summary IS DISTINCT FROM OLD.change_summary
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
  ) THEN
    RAISE EXCEPTION 'a submitted offer version cannot be changed; make a new version' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
    (OLD.status = 'draft' AND NEW.status = 'pending')
    OR (OLD.status = 'pending' AND NEW.status IN ('approved', 'returned', 'rejected'))
    OR (OLD.status IN ('approved', 'returned', 'rejected') AND NEW.status = 'superseded')
  ) THEN
    RAISE EXCEPTION 'offer version cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('returned', 'rejected', 'superseded') AND NEW.status IS DISTINCT FROM OLD.status
    AND NOT (OLD.status IN ('returned', 'rejected') AND NEW.status = 'superseded') THEN
    RAISE EXCEPTION 'a closed offer version cannot be reopened' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER offer_versions_guard BEFORE UPDATE ON offer_versions
  FOR EACH ROW EXECUTE FUNCTION offer_versions_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION offers_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.application_id IS DISTINCT FROM OLD.application_id
    OR NEW.org_id IS DISTINCT FROM OLD.org_id
    OR NEW.candidate_id IS DISTINCT FROM OLD.candidate_id
    OR NEW.candidate_user_id IS DISTINCT FROM OLD.candidate_user_id
    OR NEW.position_id IS DISTINCT FROM OLD.position_id
    OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'an offer cannot change whose it is' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.state IN ('declined', 'withdrawn') AND NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'a closed offer cannot be reopened' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.current_version_no < OLD.current_version_no THEN
    RAISE EXCEPTION 'offer versions only go forward' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER offers_guard BEFORE UPDATE ON offers
  FOR EACH ROW EXECUTE FUNCTION offers_guard();
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON offer_events, offer_reminders FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON offers, offer_versions, appointment_letters, offer_settings FROM solarhr_app;
