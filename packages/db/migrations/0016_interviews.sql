CREATE TABLE "application_screening" (
	"application_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"knocked_out" boolean DEFAULT false NOT NULL,
	"failures" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evaluated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "application_screening" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "assessments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"title" text NOT NULL,
	"link" text NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'sent' NOT NULL,
	"message_id" uuid,
	"score" numeric(7, 2),
	"max_score" numeric(7, 2),
	"notes" text,
	"result_document_id" uuid,
	"recorded_by" uuid,
	"recorded_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assessments_status_ck" CHECK ("assessments"."status" in ('sent', 'completed', 'cancelled')),
	CONSTRAINT "assessments_score_ck" CHECK ("assessments"."score" is null or ("assessments"."score" >= 0 and ("assessments"."max_score" is null or "assessments"."score" <= "assessments"."max_score")))
);
--> statement-breakpoint
ALTER TABLE "assessments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "background_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"provider_name" text NOT NULL,
	"checks" text[] NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"result" text,
	"result_note" text,
	"consent_id" uuid NOT NULL,
	"report_document_id" uuid,
	"requested_by" uuid NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "background_checks_status_ck" CHECK ("background_checks"."status" in ('requested', 'in_progress', 'completed', 'cancelled')),
	CONSTRAINT "background_checks_result_ck" CHECK ("background_checks"."result" is null or "background_checks"."result" in ('clear', 'discrepancy')),
	CONSTRAINT "background_checks_done_ck" CHECK (("background_checks"."status" = 'completed') = ("background_checks"."result" is not null)),
	CONSTRAINT "background_checks_checks_ck" CHECK (cardinality("background_checks"."checks") between 1 and 5)
);
--> statement-breakpoint
ALTER TABLE "background_checks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "candidate_references" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"name" text NOT NULL,
	"organisation" text,
	"relationship" text NOT NULL,
	"phone" text,
	"email" text,
	"outcome" text DEFAULT 'pending' NOT NULL,
	"notes" text,
	"contacted_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_references_outcome_ck" CHECK ("candidate_references"."outcome" in ('pending', 'positive', 'mixed', 'negative', 'unreachable'))
);
--> statement-breakpoint
ALTER TABLE "candidate_references" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "hiring_check_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"opening_id" uuid,
	"references_required" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hiring_check_settings_ck" CHECK ("hiring_check_settings"."references_required" between 0 and 5)
);
--> statement-breakpoint
ALTER TABLE "hiring_check_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "hiring_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"department_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"decision" text NOT NULL,
	"rationale" text NOT NULL,
	"rejection_reason_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"proposed_by" uuid NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" uuid,
	"returned_comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hiring_decisions_decision_ck" CHECK ("hiring_decisions"."decision" in ('hire', 'no_hire')),
	CONSTRAINT "hiring_decisions_status_ck" CHECK ("hiring_decisions"."status" in ('pending', 'approved', 'rejected', 'returned', 'withdrawn')),
	CONSTRAINT "hiring_decisions_reason_ck" CHECK ("hiring_decisions"."decision" = 'hire' or "hiring_decisions"."rejection_reason_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "hiring_decisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "interview_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"interview_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"actor_user_id" uuid,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "interview_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "interview_panel_members" (
	"interview_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"is_lead" boolean DEFAULT false NOT NULL,
	"removed_at" timestamp with time zone,
	"added_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "interview_panel_members_interview_id_user_id_pk" PRIMARY KEY("interview_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "interview_panel_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "interview_rounds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"opening_id" uuid,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	"duration_minutes" integer DEFAULT 45 NOT NULL,
	"mode" text DEFAULT 'video' NOT NULL,
	"scorecard_template_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "interview_rounds_mode_ck" CHECK ("mode" in ('in_person', 'video', 'phone')),
	CONSTRAINT "interview_rounds_duration_ck" CHECK ("interview_rounds"."duration_minutes" between 10 and 480)
);
--> statement-breakpoint
ALTER TABLE "interview_rounds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "interview_scorecards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"interview_id" uuid NOT NULL,
	"interviewer_user_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"ratings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"recommendation" text,
	"summary" text,
	"submitted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "interview_scorecards_uq" UNIQUE("interview_id","interviewer_user_id"),
	CONSTRAINT "interview_scorecards_status_ck" CHECK ("interview_scorecards"."status" in ('draft', 'submitted')),
	CONSTRAINT "interview_scorecards_recommendation_ck" CHECK ("recommendation" is null or "recommendation" in ('strong_hire', 'hire', 'no_hire', 'strong_no_hire')),
	CONSTRAINT "interview_scorecards_submitted_ck" CHECK ("interview_scorecards"."status" = 'draft' or ("interview_scorecards"."submitted_at" is not null and "interview_scorecards"."recommendation" is not null))
);
--> statement-breakpoint
ALTER TABLE "interview_scorecards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "interviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"opening_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"department_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"round_id" uuid,
	"round_name" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"duration_minutes" integer NOT NULL,
	"time_zone" text NOT NULL,
	"mode" text NOT NULL,
	"location" text,
	"video_link" text,
	"notes" text,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"uid" text NOT NULL,
	"sequence" integer DEFAULT 0 NOT NULL,
	"candidate_response" text DEFAULT 'pending' NOT NULL,
	"candidate_response_note" text,
	"candidate_responded_at" timestamp with time zone,
	"cancel_reason" text,
	"scorecard_template_id" uuid,
	"scorecard_snapshot" jsonb,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "interviews_uid_uq" UNIQUE("uid"),
	CONSTRAINT "interviews_mode_ck" CHECK ("mode" in ('in_person', 'video', 'phone')),
	CONSTRAINT "interviews_status_ck" CHECK ("interviews"."status" in ('scheduled', 'completed', 'cancelled', 'no_show')),
	CONSTRAINT "interviews_response_ck" CHECK ("interviews"."candidate_response" in ('pending', 'confirmed', 'reschedule_requested')),
	CONSTRAINT "interviews_time_ck" CHECK ("interviews"."ends_at" > "interviews"."starts_at")
);
--> statement-breakpoint
ALTER TABLE "interviews" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "scorecard_amendments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"scorecard_id" uuid NOT NULL,
	"note" text NOT NULL,
	"author_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scorecard_amendments_note_ck" CHECK (char_length("scorecard_amendments"."note") between 3 and 2000)
);
--> statement-breakpoint
ALTER TABLE "scorecard_amendments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "scorecard_competencies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "scorecard_competencies_key_uq" UNIQUE("template_id","key")
);
--> statement-breakpoint
ALTER TABLE "scorecard_competencies" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "scorecard_template_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"grade_id" uuid,
	"designation_id" uuid,
	CONSTRAINT "scorecard_template_targets_one_ck" CHECK (("scorecard_template_targets"."grade_id" is null) <> ("scorecard_template_targets"."designation_id" is null))
);
--> statement-breakpoint
ALTER TABLE "scorecard_template_targets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "scorecard_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"scale_min" integer DEFAULT 1 NOT NULL,
	"scale_max" integer DEFAULT 5 NOT NULL,
	"scale_labels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scorecard_templates_org_name_uq" UNIQUE("org_id","name"),
	CONSTRAINT "scorecard_templates_scale_ck" CHECK ("scorecard_templates"."scale_min" < "scorecard_templates"."scale_max" and "scorecard_templates"."scale_max" <= 10)
);
--> statement-breakpoint
ALTER TABLE "scorecard_templates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "screening_questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"opening_id" uuid NOT NULL,
	"key" text NOT NULL,
	"text" text NOT NULL,
	"kind" text NOT NULL,
	"options" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"required" boolean DEFAULT false NOT NULL,
	"position" integer NOT NULL,
	"knockout" jsonb,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "screening_questions_key_uq" UNIQUE("opening_id","key"),
	CONSTRAINT "screening_questions_kind_ck" CHECK ("screening_questions"."kind" in ('text', 'choice', 'number', 'yes_no'))
);
--> statement-breakpoint
ALTER TABLE "screening_questions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "application_screening" ADD CONSTRAINT "application_screening_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_screening" ADD CONSTRAINT "application_screening_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_result_document_id_documents_id_fk" FOREIGN KEY ("result_document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "background_checks" ADD CONSTRAINT "background_checks_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "background_checks" ADD CONSTRAINT "background_checks_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "background_checks" ADD CONSTRAINT "background_checks_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "background_checks" ADD CONSTRAINT "background_checks_consent_id_document_consents_id_fk" FOREIGN KEY ("consent_id") REFERENCES "public"."document_consents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "background_checks" ADD CONSTRAINT "background_checks_report_document_id_documents_id_fk" FOREIGN KEY ("report_document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_references" ADD CONSTRAINT "candidate_references_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_references" ADD CONSTRAINT "candidate_references_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_references" ADD CONSTRAINT "candidate_references_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hiring_check_settings" ADD CONSTRAINT "hiring_check_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hiring_check_settings" ADD CONSTRAINT "hiring_check_settings_opening_id_job_openings_id_fk" FOREIGN KEY ("opening_id") REFERENCES "public"."job_openings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hiring_decisions" ADD CONSTRAINT "hiring_decisions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hiring_decisions" ADD CONSTRAINT "hiring_decisions_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hiring_decisions" ADD CONSTRAINT "hiring_decisions_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hiring_decisions" ADD CONSTRAINT "hiring_decisions_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hiring_decisions" ADD CONSTRAINT "hiring_decisions_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hiring_decisions" ADD CONSTRAINT "hiring_decisions_rejection_reason_id_rejection_reasons_id_fk" FOREIGN KEY ("rejection_reason_id") REFERENCES "public"."rejection_reasons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_events" ADD CONSTRAINT "interview_events_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_events" ADD CONSTRAINT "interview_events_interview_id_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."interviews"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_events" ADD CONSTRAINT "interview_events_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_panel_members" ADD CONSTRAINT "interview_panel_members_interview_id_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."interviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_panel_members" ADD CONSTRAINT "interview_panel_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_panel_members" ADD CONSTRAINT "interview_panel_members_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_rounds" ADD CONSTRAINT "interview_rounds_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_rounds" ADD CONSTRAINT "interview_rounds_opening_id_job_openings_id_fk" FOREIGN KEY ("opening_id") REFERENCES "public"."job_openings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_rounds" ADD CONSTRAINT "interview_rounds_scorecard_template_id_scorecard_templates_id_fk" FOREIGN KEY ("scorecard_template_id") REFERENCES "public"."scorecard_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_scorecards" ADD CONSTRAINT "interview_scorecards_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_scorecards" ADD CONSTRAINT "interview_scorecards_interview_id_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."interviews"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_scorecards" ADD CONSTRAINT "interview_scorecards_interviewer_user_id_users_id_fk" FOREIGN KEY ("interviewer_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_opening_id_job_openings_id_fk" FOREIGN KEY ("opening_id") REFERENCES "public"."job_openings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_round_id_interview_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."interview_rounds"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_scorecard_template_id_scorecard_templates_id_fk" FOREIGN KEY ("scorecard_template_id") REFERENCES "public"."scorecard_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorecard_amendments" ADD CONSTRAINT "scorecard_amendments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorecard_amendments" ADD CONSTRAINT "scorecard_amendments_scorecard_id_interview_scorecards_id_fk" FOREIGN KEY ("scorecard_id") REFERENCES "public"."interview_scorecards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorecard_competencies" ADD CONSTRAINT "scorecard_competencies_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorecard_competencies" ADD CONSTRAINT "scorecard_competencies_template_id_scorecard_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."scorecard_templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorecard_template_targets" ADD CONSTRAINT "scorecard_template_targets_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorecard_template_targets" ADD CONSTRAINT "scorecard_template_targets_template_id_scorecard_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."scorecard_templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorecard_template_targets" ADD CONSTRAINT "scorecard_template_targets_grade_id_grades_id_fk" FOREIGN KEY ("grade_id") REFERENCES "public"."grades"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorecard_template_targets" ADD CONSTRAINT "scorecard_template_targets_designation_id_designations_id_fk" FOREIGN KEY ("designation_id") REFERENCES "public"."designations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scorecard_templates" ADD CONSTRAINT "scorecard_templates_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "screening_questions" ADD CONSTRAINT "screening_questions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "screening_questions" ADD CONSTRAINT "screening_questions_opening_id_job_openings_id_fk" FOREIGN KEY ("opening_id") REFERENCES "public"."job_openings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "application_screening_flag_idx" ON "application_screening" USING btree ("org_id","knocked_out");--> statement-breakpoint
CREATE INDEX "assessments_application_idx" ON "assessments" USING btree ("org_id","application_id","created_at");--> statement-breakpoint
CREATE INDEX "background_checks_application_idx" ON "background_checks" USING btree ("org_id","application_id","created_at");--> statement-breakpoint
CREATE INDEX "candidate_references_application_idx" ON "candidate_references" USING btree ("org_id","application_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hiring_check_settings_org_uq" ON "hiring_check_settings" USING btree ("org_id") WHERE "hiring_check_settings"."opening_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "hiring_check_settings_opening_uq" ON "hiring_check_settings" USING btree ("opening_id") WHERE "hiring_check_settings"."opening_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "hiring_decisions_one_open_uq" ON "hiring_decisions" USING btree ("application_id") WHERE "hiring_decisions"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "hiring_decisions_application_idx" ON "hiring_decisions" USING btree ("org_id","application_id","created_at");--> statement-breakpoint
CREATE INDEX "interview_events_interview_idx" ON "interview_events" USING btree ("org_id","interview_id","created_at");--> statement-breakpoint
CREATE INDEX "interview_events_application_idx" ON "interview_events" USING btree ("org_id","application_id","created_at");--> statement-breakpoint
CREATE INDEX "interview_panel_user_idx" ON "interview_panel_members" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "interview_rounds_default_name_uq" ON "interview_rounds" USING btree ("org_id","name") WHERE "interview_rounds"."opening_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "interview_rounds_opening_name_uq" ON "interview_rounds" USING btree ("opening_id","name") WHERE "interview_rounds"."opening_id" is not null;--> statement-breakpoint
CREATE INDEX "interview_rounds_opening_idx" ON "interview_rounds" USING btree ("org_id","opening_id","position");--> statement-breakpoint
CREATE INDEX "interview_scorecards_interview_idx" ON "interview_scorecards" USING btree ("org_id","interview_id");--> statement-breakpoint
CREATE INDEX "interviews_starts_idx" ON "interviews" USING btree ("org_id","starts_at");--> statement-breakpoint
CREATE INDEX "interviews_application_idx" ON "interviews" USING btree ("org_id","application_id","starts_at");--> statement-breakpoint
CREATE INDEX "scorecard_amendments_idx" ON "scorecard_amendments" USING btree ("org_id","scorecard_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "scorecard_template_targets_grade_uq" ON "scorecard_template_targets" USING btree ("org_id","grade_id") WHERE "scorecard_template_targets"."grade_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "scorecard_template_targets_designation_uq" ON "scorecard_template_targets" USING btree ("org_id","designation_id") WHERE "scorecard_template_targets"."designation_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "scorecard_templates_one_default_uq" ON "scorecard_templates" USING btree ("org_id") WHERE "scorecard_templates"."is_default" and "scorecard_templates"."active";--> statement-breakpoint
CREATE INDEX "screening_questions_opening_idx" ON "screening_questions" USING btree ("org_id","opening_id","position");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "application_screening" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("application_screening"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("application_screening"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "assessments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("assessments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("assessments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "background_checks" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("background_checks"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("background_checks"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "candidate_references" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("candidate_references"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("candidate_references"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "hiring_check_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("hiring_check_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("hiring_check_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "hiring_decisions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("hiring_decisions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("hiring_decisions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "interview_events" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("interview_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("interview_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "interview_panel_members" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("interview_panel_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("interview_panel_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "interview_rounds" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("interview_rounds"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("interview_rounds"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "interview_scorecards" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("interview_scorecards"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("interview_scorecards"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "interviews" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("interviews"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("interviews"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "scorecard_amendments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("scorecard_amendments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("scorecard_amendments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "scorecard_competencies" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("scorecard_competencies"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("scorecard_competencies"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "scorecard_template_targets" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("scorecard_template_targets"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("scorecard_template_targets"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "scorecard_templates" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("scorecard_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("scorecard_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "screening_questions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("screening_questions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("screening_questions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- Guards (WP-15). A submitted scorecard cannot be edited (it is amended with a note instead), and a
-- decision's content cannot change once proposed. Interview history, amendments and decisions are
-- written once: the application role can add and read them, never change or remove them.
CREATE OR REPLACE FUNCTION interview_scorecards_guard() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'submitted' AND (
    NEW.status IS DISTINCT FROM OLD.status
    OR NEW.ratings IS DISTINCT FROM OLD.ratings
    OR NEW.recommendation IS DISTINCT FROM OLD.recommendation
    OR NEW.summary IS DISTINCT FROM OLD.summary
    OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
    OR NEW.interview_id IS DISTINCT FROM OLD.interview_id
    OR NEW.interviewer_user_id IS DISTINCT FROM OLD.interviewer_user_id
  ) THEN
    RAISE EXCEPTION 'a submitted scorecard cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER interview_scorecards_guard BEFORE UPDATE ON interview_scorecards
  FOR EACH ROW EXECUTE FUNCTION interview_scorecards_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION hiring_decisions_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.application_id IS DISTINCT FROM OLD.application_id
    OR NEW.decision IS DISTINCT FROM OLD.decision
    OR NEW.rationale IS DISTINCT FROM OLD.rationale
    OR NEW.rejection_reason_id IS DISTINCT FROM OLD.rejection_reason_id
    OR NEW.proposed_by IS DISTINCT FROM OLD.proposed_by
    OR NEW.evidence IS DISTINCT FROM OLD.evidence THEN
    RAISE EXCEPTION 'a proposed decision cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'pending' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'a decided record cannot change status' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER hiring_decisions_guard BEFORE UPDATE ON hiring_decisions
  FOR EACH ROW EXECUTE FUNCTION hiring_decisions_guard();
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON interview_events, scorecard_amendments FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON interviews, interview_panel_members, interview_scorecards, hiring_decisions, assessments, background_checks FROM solarhr_app;
