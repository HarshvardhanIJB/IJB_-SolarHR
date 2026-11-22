CREATE TABLE "person_declarations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"has_items" boolean NOT NULL,
	"details" text,
	"declared_on" date NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "person_declarations_kind_ck" CHECK ("person_declarations"."kind" in ('health', 'legal'))
);
--> statement-breakpoint
ALTER TABLE "person_declarations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "person_identity_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"number_enc" text NOT NULL,
	"number_last4" text NOT NULL,
	"expiry_date" date,
	"issuing_country" text,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "person_identity_documents_kind_ck" CHECK ("person_identity_documents"."kind" in ('passport', 'driving_licence')),
	CONSTRAINT "person_identity_documents_dates_ck" CHECK ("person_identity_documents"."effective_to" is null or "person_identity_documents"."effective_to" >= "person_identity_documents"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "person_identity_documents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "person_nomination_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"full_name" text NOT NULL,
	"relation" text NOT NULL,
	"date_of_birth" date,
	"residing_with_member" boolean,
	"residence" text,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "person_nomination_members_kind_ck" CHECK ("person_nomination_members"."kind" in ('pension', 'esi')),
	CONSTRAINT "person_nomination_members_dates_ck" CHECK ("person_nomination_members"."effective_to" is null or "person_nomination_members"."effective_to" >= "person_nomination_members"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "person_nomination_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "person_pf_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"previous_member" boolean DEFAULT false NOT NULL,
	"previous_account_enc" text,
	"previous_account_last4" text,
	"previous_establishment" text,
	"date_of_leaving" date,
	"scheme_certificate_no" text,
	"pension_withdrawn" boolean,
	"international_worker" boolean DEFAULT false NOT NULL,
	"country" text,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "person_pf_history_dates_ck" CHECK ("person_pf_history"."effective_to" is null or "person_pf_history"."effective_to" >= "person_pf_history"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "person_pf_history" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "person_pre_joining" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"reason" text DEFAULT 'onboarding' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "person_pre_joining" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "person_references" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"full_name" text NOT NULL,
	"relationship" text NOT NULL,
	"organisation" text,
	"phone" text NOT NULL,
	"email" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "person_references" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"offer_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"candidate_user_id" uuid,
	"person_id" uuid NOT NULL,
	"position_id" uuid NOT NULL,
	"grade_id" uuid NOT NULL,
	"department_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"location_id" uuid,
	"state_code" text,
	"joining_date" date NOT NULL,
	"due_date" date NOT NULL,
	"facts" jsonb NOT NULL,
	"first_job" boolean,
	"status" text DEFAULT 'open' NOT NULL,
	"submitted_at" timestamp with time zone,
	"verified_at" timestamp with time zone,
	"verified_by" uuid,
	"reopen_reason" text,
	"opened_by" text DEFAULT 'offer_accepted' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_cases_status_ck" CHECK ("status" in ('open', 'in_review', 'verified', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "onboarding_cases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_checklist_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"hint" text DEFAULT '' NOT NULL,
	"category" text DEFAULT 'other' NOT NULL,
	"relates_to" text,
	"mandatory" boolean DEFAULT true NOT NULL,
	"document_type_key" text NOT NULL,
	"file_kinds" text[] NOT NULL,
	"original_required" boolean DEFAULT false NOT NULL,
	"to_follow_allowed" boolean DEFAULT false NOT NULL,
	"conditions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_checklist_items_dates_ck" CHECK ("onboarding_checklist_items"."effective_to" is null or "onboarding_checklist_items"."effective_to" >= "onboarding_checklist_items"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "onboarding_checklist_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"wording_id" uuid NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recorded_by" uuid,
	"via" text DEFAULT 'candidate' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "onboarding_consents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"item_id" uuid,
	"kind" text NOT NULL,
	"actor_id" uuid,
	"actor_kind" text NOT NULL,
	"reason" text,
	"detail" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "onboarding_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_forms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"data_hash" text NOT NULL,
	"data_enc" text NOT NULL,
	"render_state" text DEFAULT 'queued' NOT NULL,
	"render_attempts" integer DEFAULT 0 NOT NULL,
	"document_id" uuid,
	"signing_request_id" uuid,
	"sign_state" text DEFAULT 'unsigned' NOT NULL,
	"signed_at" timestamp with time zone,
	"paper_recorded_by" uuid,
	"superseded" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_forms_kind_ck" CHECK ("kind" in ('pf_declaration', 'pf_nomination', 'gratuity_nomination', 'esi_declaration')),
	CONSTRAINT "onboarding_forms_render_ck" CHECK ("onboarding_forms"."render_state" in ('queued', 'rendering', 'ready', 'failed')),
	CONSTRAINT "onboarding_forms_sign_ck" CHECK ("onboarding_forms"."sign_state" in ('unsigned', 'signed', 'paper'))
);
--> statement-breakpoint
ALTER TABLE "onboarding_forms" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_insurance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"covered_family_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"cover_self" boolean DEFAULT true NOT NULL,
	"nominee_family_id" uuid,
	"nominee_name" text,
	"nominee_relation" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "onboarding_insurance" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_insurance_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"relation" text NOT NULL,
	"label" text NOT NULL,
	"max_age_years" integer,
	"max_count" integer,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "onboarding_insurance_rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_item_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"added_by" uuid,
	"added_via" text DEFAULT 'candidate' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "onboarding_item_documents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"step" text NOT NULL,
	"label" text NOT NULL,
	"hint" text DEFAULT '' NOT NULL,
	"checklist_item_id" uuid,
	"document_type_key" text,
	"relates_to" text,
	"file_kinds" text[],
	"status" text DEFAULT 'not_started' NOT NULL,
	"mandatory" boolean DEFAULT true NOT NULL,
	"original_required" boolean DEFAULT false NOT NULL,
	"original_seen_at" timestamp with time zone,
	"original_seen_by" uuid,
	"to_follow_allowed" boolean DEFAULT false NOT NULL,
	"to_follow_due" date,
	"needs_review" boolean DEFAULT true NOT NULL,
	"entered_by" uuid,
	"entered_via" text,
	"submitted_at" timestamp with time zone,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"return_reason" text,
	"draft_enc" text,
	"draft_meta" jsonb,
	"submitted_hash" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_items_kind_ck" CHECK ("onboarding_items"."kind" in ('document', 'section')),
	CONSTRAINT "onboarding_items_status_ck" CHECK ("status" in ('not_started', 'in_progress', 'submitted', 'accepted', 'rejected', 'to_follow'))
);
--> statement-breakpoint
ALTER TABLE "onboarding_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"lead_days" integer NOT NULL,
	"audience" text NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "onboarding_reminders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"to_follow_days" integer NOT NULL,
	"due_days_before_joining" integer NOT NULL,
	"reminder_days" integer[] NOT NULL,
	"fy_start_month" integer NOT NULL,
	"minor_age_years" integer NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_settings_fy_ck" CHECK ("onboarding_settings"."fy_start_month" between 1 and 12)
);
--> statement-breakpoint
ALTER TABLE "onboarding_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_tax" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"regime" text,
	"regime_as_of" date,
	"heads_enc" text,
	"has_previous_employer" boolean,
	"previous_enc" text,
	"previous_employer_name" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "onboarding_tax" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_tax_heads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"hint" text DEFAULT '' NOT NULL,
	"regimes" text[] NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "onboarding_tax_heads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_wordings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"version" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "onboarding_wordings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "person_nominees" ADD COLUMN "guardian_name" text;--> statement-breakpoint
ALTER TABLE "person_nominees" ADD COLUMN "guardian_relation" text;--> statement-breakpoint
ALTER TABLE "person_nominees" ADD COLUMN "guardian_address" text;--> statement-breakpoint
ALTER TABLE "person_bank_accounts" ADD COLUMN "micr" text;--> statement-breakpoint
ALTER TABLE "person_details" ADD COLUMN "date_of_marriage" date;--> statement-breakpoint
ALTER TABLE "person_declarations" ADD CONSTRAINT "person_declarations_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_declarations" ADD CONSTRAINT "person_declarations_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_identity_documents" ADD CONSTRAINT "person_identity_documents_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_identity_documents" ADD CONSTRAINT "person_identity_documents_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_nomination_members" ADD CONSTRAINT "person_nomination_members_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_nomination_members" ADD CONSTRAINT "person_nomination_members_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_pf_history" ADD CONSTRAINT "person_pf_history_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_pf_history" ADD CONSTRAINT "person_pf_history_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_pre_joining" ADD CONSTRAINT "person_pre_joining_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_pre_joining" ADD CONSTRAINT "person_pre_joining_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_references" ADD CONSTRAINT "person_references_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_references" ADD CONSTRAINT "person_references_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_cases" ADD CONSTRAINT "onboarding_cases_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_cases" ADD CONSTRAINT "onboarding_cases_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_cases" ADD CONSTRAINT "onboarding_cases_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_cases" ADD CONSTRAINT "onboarding_cases_candidate_user_id_users_id_fk" FOREIGN KEY ("candidate_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_cases" ADD CONSTRAINT "onboarding_cases_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_cases" ADD CONSTRAINT "onboarding_cases_position_id_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_cases" ADD CONSTRAINT "onboarding_cases_grade_id_grades_id_fk" FOREIGN KEY ("grade_id") REFERENCES "public"."grades"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_cases" ADD CONSTRAINT "onboarding_cases_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_cases" ADD CONSTRAINT "onboarding_cases_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_cases" ADD CONSTRAINT "onboarding_cases_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_checklist_items" ADD CONSTRAINT "onboarding_checklist_items_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_consents" ADD CONSTRAINT "onboarding_consents_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_consents" ADD CONSTRAINT "onboarding_consents_case_id_onboarding_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."onboarding_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_consents" ADD CONSTRAINT "onboarding_consents_wording_id_onboarding_wordings_id_fk" FOREIGN KEY ("wording_id") REFERENCES "public"."onboarding_wordings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_events" ADD CONSTRAINT "onboarding_events_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_events" ADD CONSTRAINT "onboarding_events_case_id_onboarding_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."onboarding_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_events" ADD CONSTRAINT "onboarding_events_item_id_onboarding_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."onboarding_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_forms" ADD CONSTRAINT "onboarding_forms_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_forms" ADD CONSTRAINT "onboarding_forms_case_id_onboarding_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."onboarding_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_forms" ADD CONSTRAINT "onboarding_forms_item_id_onboarding_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."onboarding_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_forms" ADD CONSTRAINT "onboarding_forms_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_forms" ADD CONSTRAINT "onboarding_forms_signing_request_id_signing_requests_id_fk" FOREIGN KEY ("signing_request_id") REFERENCES "public"."signing_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_insurance" ADD CONSTRAINT "onboarding_insurance_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_insurance" ADD CONSTRAINT "onboarding_insurance_case_id_onboarding_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."onboarding_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_insurance_rules" ADD CONSTRAINT "onboarding_insurance_rules_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_item_documents" ADD CONSTRAINT "onboarding_item_documents_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_item_documents" ADD CONSTRAINT "onboarding_item_documents_item_id_onboarding_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."onboarding_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_item_documents" ADD CONSTRAINT "onboarding_item_documents_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_items" ADD CONSTRAINT "onboarding_items_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_items" ADD CONSTRAINT "onboarding_items_case_id_onboarding_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."onboarding_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_items" ADD CONSTRAINT "onboarding_items_checklist_item_id_onboarding_checklist_items_id_fk" FOREIGN KEY ("checklist_item_id") REFERENCES "public"."onboarding_checklist_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_reminders" ADD CONSTRAINT "onboarding_reminders_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_reminders" ADD CONSTRAINT "onboarding_reminders_item_id_onboarding_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."onboarding_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_settings" ADD CONSTRAINT "onboarding_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_tax" ADD CONSTRAINT "onboarding_tax_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_tax" ADD CONSTRAINT "onboarding_tax_case_id_onboarding_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."onboarding_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_tax_heads" ADD CONSTRAINT "onboarding_tax_heads_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_wordings" ADD CONSTRAINT "onboarding_wordings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "person_declarations_person_idx" ON "person_declarations" USING btree ("person_id","kind","declared_on");--> statement-breakpoint
CREATE INDEX "person_identity_documents_person_idx" ON "person_identity_documents" USING btree ("person_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "person_identity_documents_open_uq" ON "person_identity_documents" USING btree ("person_id","kind") WHERE "person_identity_documents"."effective_to" is null;--> statement-breakpoint
CREATE INDEX "person_nomination_members_person_idx" ON "person_nomination_members" USING btree ("person_id","kind");--> statement-breakpoint
CREATE INDEX "person_pf_history_person_idx" ON "person_pf_history" USING btree ("person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "person_pf_history_open_uq" ON "person_pf_history" USING btree ("person_id") WHERE "person_pf_history"."effective_to" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "person_pre_joining_person_uq" ON "person_pre_joining" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "person_references_person_idx" ON "person_references" USING btree ("person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_cases_application_uq" ON "onboarding_cases" USING btree ("application_id");--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_cases_person_uq" ON "onboarding_cases" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "onboarding_cases_status_idx" ON "onboarding_cases" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "onboarding_cases_user_idx" ON "onboarding_cases" USING btree ("org_id","candidate_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_checklist_items_key_from_uq" ON "onboarding_checklist_items" USING btree ("org_id","key","effective_from");--> statement-breakpoint
CREATE INDEX "onboarding_checklist_items_lookup_idx" ON "onboarding_checklist_items" USING btree ("org_id","key","effective_to");--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_consents_case_kind_uq" ON "onboarding_consents" USING btree ("case_id","kind");--> statement-breakpoint
CREATE INDEX "onboarding_events_case_idx" ON "onboarding_events" USING btree ("case_id","created_at");--> statement-breakpoint
CREATE INDEX "onboarding_forms_case_idx" ON "onboarding_forms" USING btree ("case_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_insurance_case_uq" ON "onboarding_insurance" USING btree ("case_id");--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_insurance_rules_uq" ON "onboarding_insurance_rules" USING btree ("org_id","relation","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_item_documents_uq" ON "onboarding_item_documents" USING btree ("item_id","document_id");--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_items_case_key_uq" ON "onboarding_items" USING btree ("case_id","key");--> statement-breakpoint
CREATE INDEX "onboarding_items_status_idx" ON "onboarding_items" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "onboarding_items_follow_idx" ON "onboarding_items" USING btree ("org_id","to_follow_due");--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_reminders_uq" ON "onboarding_reminders" USING btree ("item_id","lead_days","audience");--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_settings_org_uq" ON "onboarding_settings" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_tax_case_uq" ON "onboarding_tax" USING btree ("case_id");--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_tax_heads_key_from_uq" ON "onboarding_tax_heads" USING btree ("org_id","key","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_wordings_version_uq" ON "onboarding_wordings" USING btree ("org_id","kind","version");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "person_declarations" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("person_declarations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("person_declarations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "person_identity_documents" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("person_identity_documents"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("person_identity_documents"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "person_nomination_members" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("person_nomination_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("person_nomination_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "person_pf_history" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("person_pf_history"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("person_pf_history"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "person_pre_joining" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("person_pre_joining"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("person_pre_joining"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "person_references" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("person_references"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("person_references"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_cases" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_cases"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_cases"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_checklist_items" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_checklist_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_checklist_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_consents" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_consents"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_consents"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_events" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_forms" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_forms"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_forms"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_insurance" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_insurance"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_insurance"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_insurance_rules" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_insurance_rules"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_insurance_rules"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_item_documents" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_item_documents"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_item_documents"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_items" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_reminders" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_reminders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_reminders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_tax" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_tax"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_tax"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_tax_heads" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_tax_heads"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_tax_heads"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_wordings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_wordings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_wordings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON person_identity_documents, person_pf_history, person_nomination_members, person_references, person_declarations, person_pre_joining FROM solarhr_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON onboarding_events, onboarding_reminders, onboarding_consents FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON onboarding_cases, onboarding_items, onboarding_item_documents, onboarding_forms, onboarding_tax, onboarding_insurance, onboarding_checklist_items, onboarding_wordings, onboarding_tax_heads, onboarding_insurance_rules, onboarding_settings FROM solarhr_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION onboarding_cases_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.application_id IS DISTINCT FROM OLD.application_id
    OR NEW.org_id IS DISTINCT FROM OLD.org_id
    OR NEW.candidate_id IS DISTINCT FROM OLD.candidate_id
    OR NEW.candidate_user_id IS DISTINCT FROM OLD.candidate_user_id
    OR NEW.person_id IS DISTINCT FROM OLD.person_id THEN
    RAISE EXCEPTION 'an onboarding case cannot change whose it is' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'cancelled' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'a cancelled onboarding case cannot be reopened' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER onboarding_cases_guard BEFORE UPDATE ON onboarding_cases
  FOR EACH ROW EXECUTE FUNCTION onboarding_cases_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION onboarding_items_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.case_id IS DISTINCT FROM OLD.case_id
    OR NEW.org_id IS DISTINCT FROM OLD.org_id
    OR NEW.key IS DISTINCT FROM OLD.key
    OR NEW.kind IS DISTINCT FROM OLD.kind THEN
    RAISE EXCEPTION 'an onboarding item cannot move to another case or change its key' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER onboarding_items_guard BEFORE UPDATE ON onboarding_items
  FOR EACH ROW EXECUTE FUNCTION onboarding_items_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION onboarding_wordings_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.kind IS DISTINCT FROM OLD.kind
    OR NEW.version IS DISTINCT FROM OLD.version
    OR NEW.title IS DISTINCT FROM OLD.title
    OR NEW.body IS DISTINCT FROM OLD.body THEN
    RAISE EXCEPTION 'the wording of a consent never changes: add a new version' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER onboarding_wordings_guard BEFORE UPDATE ON onboarding_wordings
  FOR EACH ROW EXECUTE FUNCTION onboarding_wordings_guard();
