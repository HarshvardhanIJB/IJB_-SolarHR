CREATE TABLE "joining_acknowledgements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"joining_id" uuid,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"policy_id" uuid NOT NULL,
	"policy_version_id" uuid NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"due_date" date,
	"requested_by" uuid,
	"opened_at" timestamp with time zone,
	"disclosure" text,
	"copy_document_id" uuid,
	"signing_request_id" uuid,
	"render_request_id" uuid,
	"render_requested_by" uuid,
	"signed_at" timestamp with time zone,
	"signed_by" uuid,
	"signed_as" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "joining_ack_status_ck" CHECK ("joining_acknowledgements"."status" in ('requested', 'ready', 'signed'))
);
--> statement-breakpoint
ALTER TABLE "joining_acknowledgements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "joining_conversions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"joining_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"actual_joining_date" date NOT NULL,
	"employment_type" text NOT NULL,
	"contract_end_date" date,
	"work_email" text NOT NULL,
	"contribution_mode" text DEFAULT 'later' NOT NULL,
	"pf_member" boolean,
	"pf_restrict_to_ceiling" boolean,
	"pf_eps_member" boolean,
	"approval_request_id" uuid,
	"employment_id" uuid,
	"prepared_by" uuid,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "joining_conversions_status_ck" CHECK ("joining_conversions"."status" in ('pending', 'converted', 'rejected', 'withdrawn')),
	CONSTRAINT "joining_conversions_contribution_ck" CHECK (("joining_conversions"."contribution_mode" = 'later' and "joining_conversions"."pf_member" is null and "joining_conversions"."pf_restrict_to_ceiling" is null and "joining_conversions"."pf_eps_member" is null) or ("joining_conversions"."contribution_mode" = 'propose' and "joining_conversions"."pf_member" is not null and "joining_conversions"."pf_restrict_to_ceiling" is not null and "joining_conversions"."pf_eps_member" is not null and ("joining_conversions"."pf_member" or not "joining_conversions"."pf_eps_member"))),
	CONSTRAINT "joining_conversions_type_ck" CHECK ("joining_conversions"."employment_type" in ('permanent', 'fixed_term'))
);
--> statement-breakpoint
ALTER TABLE "joining_conversions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "joining_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"joining_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"actor_id" uuid,
	"reason" text,
	"detail" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "joining_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "joining_letters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"review_id" uuid,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"render_request_id" uuid,
	"requested_by" uuid,
	"document_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "joining_letters_kind_ck" CHECK ("joining_letters"."kind" in ('confirmation', 'extension')),
	CONSTRAINT "joining_letters_status_ck" CHECK ("joining_letters"."status" in ('waiting_for_template', 'queued', 'ready', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "joining_letters" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "joining_plan_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"department_id" uuid,
	"location_kind" text,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "joining_plan_templates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "joining_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"kind" text DEFAULT 'document' NOT NULL,
	"requires_acknowledgement" boolean DEFAULT true NOT NULL,
	"conditions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"timing" text DEFAULT 'before_joining' NOT NULL,
	"due_days_after_joining" integer,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "joining_policies_kind_ck" CHECK ("joining_policies"."kind" in ('document', 'undertaking')),
	CONSTRAINT "joining_policies_timing_ck" CHECK ("joining_policies"."timing" in ('before_joining', 'after_joining')),
	CONSTRAINT "joining_policies_due_ck" CHECK ("joining_policies"."timing" = 'before_joining' or "joining_policies"."due_days_after_joining" is not null)
);
--> statement-breakpoint
ALTER TABLE "joining_policies" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "joining_policy_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"policy_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"document_id" uuid,
	"template_key" text,
	"summary" text DEFAULT '' NOT NULL,
	"effective_from" date NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "joining_policy_versions_source_ck" CHECK (("joining_policy_versions"."document_id" is not null) <> ("joining_policy_versions"."template_key" is not null))
);
--> statement-breakpoint
ALTER TABLE "joining_policy_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "joining_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"lead_days" integer NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "joining_reminders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "joining_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"joining_id" uuid NOT NULL,
	"reported_at" timestamp with time zone NOT NULL,
	"reported_date" date NOT NULL,
	"place" text NOT NULL,
	"manager_person_id" uuid,
	"document_id" uuid,
	"signing_request_id" uuid,
	"sign_state" text DEFAULT 'unsigned' NOT NULL,
	"signed_at" timestamp with time zone,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "joining_reports_sign_ck" CHECK ("joining_reports"."sign_state" in ('unsigned', 'signed'))
);
--> statement-breakpoint
ALTER TABLE "joining_reports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "joining_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"task_reminder_days" integer[] NOT NULL,
	"policy_reminder_days" integer[] NOT NULL,
	"probation_reminder_days" integer[] NOT NULL,
	"probation_due_soon_days" integer NOT NULL,
	"welcome_days_after_joining" integer NOT NULL,
	"probation_max_total_months" integer NOT NULL,
	"signing_window_days" integer NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "joining_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "joining_task_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"owner_kind" text NOT NULL,
	"owner_role_key" text,
	"due_offset_days" integer NOT NULL,
	"conditions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"blocks_conversion" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "joining_task_templates_owner_ck" CHECK ("joining_task_templates"."owner_kind" in ('hr', 'reporting_manager', 'role', 'buddy', 'joiner')),
	CONSTRAINT "joining_task_templates_role_ck" CHECK ("joining_task_templates"."owner_kind" <> 'role' or "joining_task_templates"."owner_role_key" is not null)
);
--> statement-breakpoint
ALTER TABLE "joining_task_templates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "joining_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"joining_id" uuid NOT NULL,
	"template_id" uuid,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"owner_kind" text NOT NULL,
	"owner_role_key" text,
	"assignee_user_id" uuid,
	"due_offset_days" integer NOT NULL,
	"due_date" date NOT NULL,
	"blocks_conversion" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"note" text,
	"closed_by" uuid,
	"closed_at" timestamp with time zone,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "joining_tasks_status_ck" CHECK ("joining_tasks"."status" in ('open', 'done', 'not_needed', 'cancelled')),
	CONSTRAINT "joining_tasks_owner_ck" CHECK ("joining_tasks"."owner_kind" in ('hr', 'reporting_manager', 'role', 'buddy', 'joiner'))
);
--> statement-breakpoint
ALTER TABLE "joining_tasks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "joinings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"offer_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"candidate_user_id" uuid,
	"position_id" uuid NOT NULL,
	"grade_id" uuid NOT NULL,
	"department_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"location_id" uuid,
	"facts" jsonb NOT NULL,
	"status" text DEFAULT 'preparing' NOT NULL,
	"joining_date" date NOT NULL,
	"original_joining_date" date NOT NULL,
	"postponed_times" integer DEFAULT 0 NOT NULL,
	"report_place" text,
	"report_time" text,
	"contact_name" text,
	"buddy_person_id" uuid,
	"buddy_user_id" uuid,
	"employment_id" uuid,
	"converted_at" timestamp with time zone,
	"did_not_join_reason" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "joinings_status_ck" CHECK ("joinings"."status" in ('preparing', 'joined', 'did_not_join'))
);
--> statement-breakpoint
ALTER TABLE "joinings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "joining_probation_periods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"effective_from" date NOT NULL,
	"source" text NOT NULL,
	"months_added" integer,
	"review_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "joining_probation_periods_source_ck" CHECK ("joining_probation_periods"."source" in ('conversion', 'extension')),
	CONSTRAINT "joining_probation_periods_range_ck" CHECK ("joining_probation_periods"."end_date" >= "joining_probation_periods"."start_date")
);
--> statement-breakpoint
ALTER TABLE "joining_probation_periods" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "joining_probation_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"period_id" uuid NOT NULL,
	"recommendation" text NOT NULL,
	"extend_months" integer,
	"reason" text NOT NULL,
	"status" text DEFAULT 'awaiting_decision' NOT NULL,
	"recorded_by" uuid,
	"approval_request_id" uuid,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "joining_probation_reviews_rec_ck" CHECK ("joining_probation_reviews"."recommendation" in ('confirm', 'extend', 'do_not_confirm')),
	CONSTRAINT "joining_probation_reviews_status_ck" CHECK ("joining_probation_reviews"."status" in ('awaiting_decision', 'applied', 'declined', 'withdrawn')),
	CONSTRAINT "joining_probation_reviews_months_ck" CHECK (("joining_probation_reviews"."recommendation" = 'extend') = ("joining_probation_reviews"."extend_months" is not null))
);
--> statement-breakpoint
ALTER TABLE "joining_probation_reviews" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "joining_acknowledgements" ADD CONSTRAINT "joining_acknowledgements_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_acknowledgements" ADD CONSTRAINT "joining_acknowledgements_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_acknowledgements" ADD CONSTRAINT "joining_acknowledgements_joining_id_joinings_id_fk" FOREIGN KEY ("joining_id") REFERENCES "public"."joinings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_acknowledgements" ADD CONSTRAINT "joining_acknowledgements_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_acknowledgements" ADD CONSTRAINT "joining_acknowledgements_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_acknowledgements" ADD CONSTRAINT "joining_acknowledgements_policy_id_joining_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."joining_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_acknowledgements" ADD CONSTRAINT "joining_acknowledgements_policy_version_id_joining_policy_versions_id_fk" FOREIGN KEY ("policy_version_id") REFERENCES "public"."joining_policy_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_acknowledgements" ADD CONSTRAINT "joining_acknowledgements_copy_document_id_documents_id_fk" FOREIGN KEY ("copy_document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_acknowledgements" ADD CONSTRAINT "joining_acknowledgements_signing_request_id_signing_requests_id_fk" FOREIGN KEY ("signing_request_id") REFERENCES "public"."signing_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_conversions" ADD CONSTRAINT "joining_conversions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_conversions" ADD CONSTRAINT "joining_conversions_joining_id_joinings_id_fk" FOREIGN KEY ("joining_id") REFERENCES "public"."joinings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_conversions" ADD CONSTRAINT "joining_conversions_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_events" ADD CONSTRAINT "joining_events_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_events" ADD CONSTRAINT "joining_events_joining_id_joinings_id_fk" FOREIGN KEY ("joining_id") REFERENCES "public"."joinings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_letters" ADD CONSTRAINT "joining_letters_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_letters" ADD CONSTRAINT "joining_letters_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_letters" ADD CONSTRAINT "joining_letters_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_letters" ADD CONSTRAINT "joining_letters_review_id_joining_probation_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."joining_probation_reviews"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_letters" ADD CONSTRAINT "joining_letters_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_plan_templates" ADD CONSTRAINT "joining_plan_templates_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_plan_templates" ADD CONSTRAINT "joining_plan_templates_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_policies" ADD CONSTRAINT "joining_policies_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_policy_versions" ADD CONSTRAINT "joining_policy_versions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_policy_versions" ADD CONSTRAINT "joining_policy_versions_policy_id_joining_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."joining_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_policy_versions" ADD CONSTRAINT "joining_policy_versions_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_reminders" ADD CONSTRAINT "joining_reminders_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_reports" ADD CONSTRAINT "joining_reports_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_reports" ADD CONSTRAINT "joining_reports_joining_id_joinings_id_fk" FOREIGN KEY ("joining_id") REFERENCES "public"."joinings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_reports" ADD CONSTRAINT "joining_reports_manager_person_id_people_id_fk" FOREIGN KEY ("manager_person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_reports" ADD CONSTRAINT "joining_reports_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_reports" ADD CONSTRAINT "joining_reports_signing_request_id_signing_requests_id_fk" FOREIGN KEY ("signing_request_id") REFERENCES "public"."signing_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_settings" ADD CONSTRAINT "joining_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_task_templates" ADD CONSTRAINT "joining_task_templates_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_tasks" ADD CONSTRAINT "joining_tasks_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_tasks" ADD CONSTRAINT "joining_tasks_joining_id_joinings_id_fk" FOREIGN KEY ("joining_id") REFERENCES "public"."joinings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_tasks" ADD CONSTRAINT "joining_tasks_template_id_joining_task_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."joining_task_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joinings" ADD CONSTRAINT "joinings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joinings" ADD CONSTRAINT "joinings_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joinings" ADD CONSTRAINT "joinings_case_id_onboarding_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."onboarding_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joinings" ADD CONSTRAINT "joinings_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joinings" ADD CONSTRAINT "joinings_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joinings" ADD CONSTRAINT "joinings_position_id_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."positions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joinings" ADD CONSTRAINT "joinings_grade_id_grades_id_fk" FOREIGN KEY ("grade_id") REFERENCES "public"."grades"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joinings" ADD CONSTRAINT "joinings_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joinings" ADD CONSTRAINT "joinings_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joinings" ADD CONSTRAINT "joinings_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joinings" ADD CONSTRAINT "joinings_buddy_person_id_people_id_fk" FOREIGN KEY ("buddy_person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joinings" ADD CONSTRAINT "joinings_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_probation_periods" ADD CONSTRAINT "joining_probation_periods_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_probation_periods" ADD CONSTRAINT "joining_probation_periods_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_probation_periods" ADD CONSTRAINT "joining_probation_periods_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_probation_periods" ADD CONSTRAINT "joining_probation_periods_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_probation_periods" ADD CONSTRAINT "joining_probation_periods_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_probation_reviews" ADD CONSTRAINT "joining_probation_reviews_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_probation_reviews" ADD CONSTRAINT "joining_probation_reviews_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_probation_reviews" ADD CONSTRAINT "joining_probation_reviews_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_probation_reviews" ADD CONSTRAINT "joining_probation_reviews_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_probation_reviews" ADD CONSTRAINT "joining_probation_reviews_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "joining_probation_reviews" ADD CONSTRAINT "joining_probation_reviews_period_id_joining_probation_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."joining_probation_periods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "joining_ack_person_version_uq" ON "joining_acknowledgements" USING btree ("person_id","policy_version_id");--> statement-breakpoint
CREATE INDEX "joining_ack_status_idx" ON "joining_acknowledgements" USING btree ("org_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "joining_conversions_pending_uq" ON "joining_conversions" USING btree ("joining_id") WHERE "joining_conversions"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "joining_conversions_done_uq" ON "joining_conversions" USING btree ("joining_id") WHERE "joining_conversions"."status" = 'converted';--> statement-breakpoint
CREATE INDEX "joining_events_joining_idx" ON "joining_events" USING btree ("joining_id","created_at");--> statement-breakpoint
CREATE INDEX "joining_letters_person_idx" ON "joining_letters" USING btree ("org_id","person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "joining_plan_templates_key_uq" ON "joining_plan_templates" USING btree ("org_id","key","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "joining_policies_key_uq" ON "joining_policies" USING btree ("org_id","key","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "joining_policy_versions_uq" ON "joining_policy_versions" USING btree ("policy_id","version_no");--> statement-breakpoint
CREATE UNIQUE INDEX "joining_reminders_uq" ON "joining_reminders" USING btree ("subject_kind","subject_id","lead_days");--> statement-breakpoint
CREATE UNIQUE INDEX "joining_reports_joining_uq" ON "joining_reports" USING btree ("joining_id");--> statement-breakpoint
CREATE UNIQUE INDEX "joining_settings_org_uq" ON "joining_settings" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "joining_task_templates_key_uq" ON "joining_task_templates" USING btree ("org_id","key","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "joining_tasks_key_uq" ON "joining_tasks" USING btree ("joining_id","key");--> statement-breakpoint
CREATE INDEX "joining_tasks_assignee_idx" ON "joining_tasks" USING btree ("org_id","assignee_user_id");--> statement-breakpoint
CREATE INDEX "joining_tasks_role_idx" ON "joining_tasks" USING btree ("org_id","owner_role_key");--> statement-breakpoint
CREATE UNIQUE INDEX "joinings_application_uq" ON "joinings" USING btree ("application_id");--> statement-breakpoint
CREATE UNIQUE INDEX "joinings_case_uq" ON "joinings" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "joinings_person_idx" ON "joinings" USING btree ("org_id","person_id");--> statement-breakpoint
CREATE INDEX "joining_probation_periods_employment_idx" ON "joining_probation_periods" USING btree ("employment_id","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "joining_probation_reviews_open_uq" ON "joining_probation_reviews" USING btree ("employment_id") WHERE "joining_probation_reviews"."status" = 'awaiting_decision';--> statement-breakpoint
CREATE POLICY "org_isolation" ON "joining_acknowledgements" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("joining_acknowledgements"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("joining_acknowledgements"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "joining_conversions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("joining_conversions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("joining_conversions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "joining_events" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("joining_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("joining_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "joining_letters" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("joining_letters"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("joining_letters"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "joining_plan_templates" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("joining_plan_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("joining_plan_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "joining_policies" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("joining_policies"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("joining_policies"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "joining_policy_versions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("joining_policy_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("joining_policy_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "joining_reminders" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("joining_reminders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("joining_reminders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "joining_reports" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("joining_reports"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("joining_reports"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "joining_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("joining_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("joining_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "joining_task_templates" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("joining_task_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("joining_task_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "joining_tasks" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("joining_tasks"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("joining_tasks"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "joinings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("joinings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("joinings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "joining_probation_periods" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("joining_probation_periods"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("joining_probation_periods"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "joining_probation_reviews" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("joining_probation_reviews"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("joining_probation_reviews"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON joining_settings, joining_task_templates, joining_plan_templates, joinings, joining_tasks, joining_reports, joining_conversions, joining_policies, joining_acknowledgements, joining_probation_reviews, joining_letters FROM solarhr_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON joining_events, joining_policy_versions, joining_probation_periods, joining_reminders FROM solarhr_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION joinings_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.application_id IS DISTINCT FROM OLD.application_id
    OR NEW.org_id IS DISTINCT FROM OLD.org_id
    OR NEW.case_id IS DISTINCT FROM OLD.case_id
    OR NEW.person_id IS DISTINCT FROM OLD.person_id
    OR NEW.position_id IS DISTINCT FROM OLD.position_id THEN
    RAISE EXCEPTION 'a joining cannot change whose it is' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'preparing' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'a joining that has ended cannot be reopened' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER joinings_guard BEFORE UPDATE ON joinings
  FOR EACH ROW EXECUTE FUNCTION joinings_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION joining_acknowledgements_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.person_id IS DISTINCT FROM OLD.person_id
    OR NEW.policy_version_id IS DISTINCT FROM OLD.policy_version_id
    OR NEW.org_id IS DISTINCT FROM OLD.org_id THEN
    RAISE EXCEPTION 'an acknowledgement cannot change whose it is or which version it is' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'signed' AND (
       NEW.status IS DISTINCT FROM OLD.status
    OR NEW.signed_at IS DISTINCT FROM OLD.signed_at
    OR NEW.signed_by IS DISTINCT FROM OLD.signed_by
    OR NEW.disclosure IS DISTINCT FROM OLD.disclosure) THEN
    RAISE EXCEPTION 'a signed acknowledgement never changes' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER joining_acknowledgements_guard BEFORE UPDATE ON joining_acknowledgements
  FOR EACH ROW EXECUTE FUNCTION joining_acknowledgements_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION joining_tasks_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.joining_id IS DISTINCT FROM OLD.joining_id
    OR NEW.org_id IS DISTINCT FROM OLD.org_id
    OR NEW.key IS DISTINCT FROM OLD.key THEN
    RAISE EXCEPTION 'a joining task cannot move to another joining or change its key' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER joining_tasks_guard BEFORE UPDATE ON joining_tasks
  FOR EACH ROW EXECUTE FUNCTION joining_tasks_guard();
