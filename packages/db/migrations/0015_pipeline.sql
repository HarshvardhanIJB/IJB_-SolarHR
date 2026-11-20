CREATE TABLE "application_pipeline" (
	"application_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"opening_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"stage_id" uuid NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"stage_entered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rejection_reason_id" uuid,
	"rejection_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "application_pipeline" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "application_stage_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"opening_id" uuid NOT NULL,
	"from_stage_id" uuid,
	"to_stage_id" uuid NOT NULL,
	"from_kind" text,
	"to_kind" text NOT NULL,
	"from_name" text,
	"to_name" text NOT NULL,
	"reason_id" uuid,
	"note" text,
	"via" text NOT NULL,
	"actor_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "application_stage_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "candidate_duplicates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"candidate_a_id" uuid NOT NULL,
	"candidate_b_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"score" integer NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_duplicates_pair_uq" UNIQUE("candidate_a_id","candidate_b_id"),
	CONSTRAINT "candidate_duplicates_order_ck" CHECK ("candidate_duplicates"."candidate_a_id" < "candidate_duplicates"."candidate_b_id"),
	CONSTRAINT "candidate_duplicates_status_ck" CHECK ("candidate_duplicates"."status" in ('open', 'merged', 'dismissed'))
);
--> statement-breakpoint
ALTER TABLE "candidate_duplicates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "candidate_merges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"from_candidate_id" uuid NOT NULL,
	"into_candidate_id" uuid NOT NULL,
	"application_ids" uuid[] NOT NULL,
	"merged_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "candidate_merges" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "candidate_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"application_id" uuid,
	"template_id" uuid,
	"opening_id" uuid,
	"channel" text NOT NULL,
	"purpose" text NOT NULL,
	"destination_masked" text NOT NULL,
	"subject" text,
	"body" text NOT NULL,
	"delivery_id" uuid,
	"skipped_reason" text,
	"sent_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_messages_channel_ck" CHECK ("candidate_messages"."channel" in ('email', 'sms'))
);
--> statement-breakpoint
ALTER TABLE "candidate_messages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "candidate_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"application_id" uuid,
	"body" text NOT NULL,
	"mentions" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"author_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_notes_body_ck" CHECK (char_length("candidate_notes"."body") between 1 and 4000)
);
--> statement-breakpoint
ALTER TABLE "candidate_notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "candidate_status_map" (
	"org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"label_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_status_map_org_id_kind_pk" PRIMARY KEY("org_id","kind"),
	CONSTRAINT "candidate_status_map_kind_ck" CHECK ("kind" in ('new', 'screening', 'interview', 'offer', 'hired', 'rejected', 'withdrawn', 'on_hold'))
);
--> statement-breakpoint
ALTER TABLE "candidate_status_map" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "candidate_tag_links" (
	"candidate_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"added_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_tag_links_candidate_id_tag_id_pk" PRIMARY KEY("candidate_id","tag_id")
);
--> statement-breakpoint
ALTER TABLE "candidate_tag_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "candidate_tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"tint" integer,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_tags_uq" UNIQUE("org_id","name")
);
--> statement-breakpoint
ALTER TABLE "candidate_tags" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "candidates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid,
	"full_name" text NOT NULL,
	"phone" text,
	"email" text,
	"phone_key" text,
	"email_key" text,
	"status" text DEFAULT 'active' NOT NULL,
	"merged_into_id" uuid,
	"skills" text[] DEFAULT '{}'::text[] NOT NULL,
	"total_experience_years" numeric(4, 1),
	"solar_experience" boolean,
	"solar_experience_years" numeric(4, 1),
	"location" text,
	"profile" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"profile_updated_at" timestamp with time zone,
	"consent_withdrawn_at" timestamp with time zone,
	"consent_withdrawn_by" uuid,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidates_status_ck" CHECK ("candidates"."status" in ('active', 'merged')),
	CONSTRAINT "candidates_merge_ck" CHECK (("candidates"."status" = 'merged') = ("candidates"."merged_into_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "candidates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "extraction_field_decisions" (
	"extraction_id" uuid NOT NULL,
	"field_key" text NOT NULL,
	"org_id" uuid NOT NULL,
	"decision" text NOT NULL,
	"value" jsonb,
	"decided_by" uuid NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "extraction_field_decisions_extraction_id_field_key_pk" PRIMARY KEY("extraction_id","field_key"),
	CONSTRAINT "extraction_field_decisions_ck" CHECK ("extraction_field_decisions"."decision" in ('accepted', 'edited', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE "extraction_field_decisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "candidate_message_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"channel" text NOT NULL,
	"purpose" text DEFAULT 'general' NOT NULL,
	"subject" text,
	"body" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_message_templates_uq" UNIQUE("org_id","key"),
	CONSTRAINT "candidate_message_templates_channel_ck" CHECK ("candidate_message_templates"."channel" in ('email', 'sms'))
);
--> statement-breakpoint
ALTER TABLE "candidate_message_templates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "opening_stages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"opening_id" uuid NOT NULL,
	"source_template_id" uuid,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"position" integer NOT NULL,
	"tint" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opening_stages_key_uq" UNIQUE("opening_id","key"),
	CONSTRAINT "opening_stages_kind_ck" CHECK ("kind" in ('new', 'screening', 'interview', 'offer', 'hired', 'rejected', 'withdrawn', 'on_hold'))
);
--> statement-breakpoint
ALTER TABLE "opening_stages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pipeline_template_grades" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"grade_id" uuid NOT NULL,
	CONSTRAINT "pipeline_template_grades_uq" UNIQUE("org_id","grade_id")
);
--> statement-breakpoint
ALTER TABLE "pipeline_template_grades" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pipeline_template_stages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"position" integer NOT NULL,
	"tint" integer,
	CONSTRAINT "pipeline_template_stages_key_uq" UNIQUE("template_id","key"),
	CONSTRAINT "pipeline_template_stages_kind_ck" CHECK ("kind" in ('new', 'screening', 'interview', 'offer', 'hired', 'rejected', 'withdrawn', 'on_hold'))
);
--> statement-breakpoint
ALTER TABLE "pipeline_template_stages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pipeline_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pipeline_templates_org_name_uq" UNIQUE("org_id","name")
);
--> statement-breakpoint
ALTER TABLE "pipeline_templates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "recruitment_settings" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"extraction_enabled" boolean DEFAULT false NOT NULL,
	"extraction_changed_by" uuid,
	"extraction_changed_at" timestamp with time zone,
	"pool_retention_months" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recruitment_settings_retention_ck" CHECK ("recruitment_settings"."pool_retention_months" is null or "recruitment_settings"."pool_retention_months" between 1 and 240)
);
--> statement-breakpoint
ALTER TABLE "recruitment_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rejection_reasons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rejection_reasons_uq" UNIQUE("org_id","key")
);
--> statement-breakpoint
ALTER TABLE "rejection_reasons" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "resume_extractions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"candidate_id" uuid,
	"status" text DEFAULT 'queued' NOT NULL,
	"model" text,
	"error_code" text,
	"result" jsonb,
	"requested_by" uuid,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "resume_extractions_status_ck" CHECK ("resume_extractions"."status" in ('queued', 'running', 'done', 'failed', 'skipped'))
);
--> statement-breakpoint
ALTER TABLE "resume_extractions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "talent_pool_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"filters" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"shared" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "talent_pool_views_uq" UNIQUE("org_id","user_id","name")
);
--> statement-breakpoint
ALTER TABLE "talent_pool_views" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "application_pipeline" ADD CONSTRAINT "application_pipeline_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_pipeline" ADD CONSTRAINT "application_pipeline_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_pipeline" ADD CONSTRAINT "application_pipeline_opening_id_job_openings_id_fk" FOREIGN KEY ("opening_id") REFERENCES "public"."job_openings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_pipeline" ADD CONSTRAINT "application_pipeline_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_pipeline" ADD CONSTRAINT "application_pipeline_stage_id_opening_stages_id_fk" FOREIGN KEY ("stage_id") REFERENCES "public"."opening_stages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_pipeline" ADD CONSTRAINT "application_pipeline_rejection_reason_id_rejection_reasons_id_fk" FOREIGN KEY ("rejection_reason_id") REFERENCES "public"."rejection_reasons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_stage_events" ADD CONSTRAINT "application_stage_events_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_stage_events" ADD CONSTRAINT "application_stage_events_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_stage_events" ADD CONSTRAINT "application_stage_events_opening_id_job_openings_id_fk" FOREIGN KEY ("opening_id") REFERENCES "public"."job_openings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_stage_events" ADD CONSTRAINT "application_stage_events_from_stage_id_opening_stages_id_fk" FOREIGN KEY ("from_stage_id") REFERENCES "public"."opening_stages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_stage_events" ADD CONSTRAINT "application_stage_events_to_stage_id_opening_stages_id_fk" FOREIGN KEY ("to_stage_id") REFERENCES "public"."opening_stages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_stage_events" ADD CONSTRAINT "application_stage_events_reason_id_rejection_reasons_id_fk" FOREIGN KEY ("reason_id") REFERENCES "public"."rejection_reasons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_duplicates" ADD CONSTRAINT "candidate_duplicates_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_duplicates" ADD CONSTRAINT "candidate_duplicates_candidate_a_id_candidates_id_fk" FOREIGN KEY ("candidate_a_id") REFERENCES "public"."candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_duplicates" ADD CONSTRAINT "candidate_duplicates_candidate_b_id_candidates_id_fk" FOREIGN KEY ("candidate_b_id") REFERENCES "public"."candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_merges" ADD CONSTRAINT "candidate_merges_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_merges" ADD CONSTRAINT "candidate_merges_from_candidate_id_candidates_id_fk" FOREIGN KEY ("from_candidate_id") REFERENCES "public"."candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_merges" ADD CONSTRAINT "candidate_merges_into_candidate_id_candidates_id_fk" FOREIGN KEY ("into_candidate_id") REFERENCES "public"."candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_messages" ADD CONSTRAINT "candidate_messages_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_messages" ADD CONSTRAINT "candidate_messages_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_messages" ADD CONSTRAINT "candidate_messages_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_messages" ADD CONSTRAINT "candidate_messages_template_id_candidate_message_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."candidate_message_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_messages" ADD CONSTRAINT "candidate_messages_opening_id_job_openings_id_fk" FOREIGN KEY ("opening_id") REFERENCES "public"."job_openings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_messages" ADD CONSTRAINT "candidate_messages_delivery_id_notification_deliveries_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."notification_deliveries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_notes" ADD CONSTRAINT "candidate_notes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_notes" ADD CONSTRAINT "candidate_notes_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_notes" ADD CONSTRAINT "candidate_notes_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_status_map" ADD CONSTRAINT "candidate_status_map_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_tag_links" ADD CONSTRAINT "candidate_tag_links_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_tag_links" ADD CONSTRAINT "candidate_tag_links_tag_id_candidate_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."candidate_tags"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_tag_links" ADD CONSTRAINT "candidate_tag_links_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_tags" ADD CONSTRAINT "candidate_tags_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidates" ADD CONSTRAINT "candidates_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidates" ADD CONSTRAINT "candidates_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extraction_field_decisions" ADD CONSTRAINT "extraction_field_decisions_extraction_id_resume_extractions_id_fk" FOREIGN KEY ("extraction_id") REFERENCES "public"."resume_extractions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extraction_field_decisions" ADD CONSTRAINT "extraction_field_decisions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_message_templates" ADD CONSTRAINT "candidate_message_templates_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_stages" ADD CONSTRAINT "opening_stages_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_stages" ADD CONSTRAINT "opening_stages_opening_id_job_openings_id_fk" FOREIGN KEY ("opening_id") REFERENCES "public"."job_openings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_stages" ADD CONSTRAINT "opening_stages_source_template_id_pipeline_templates_id_fk" FOREIGN KEY ("source_template_id") REFERENCES "public"."pipeline_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline_template_grades" ADD CONSTRAINT "pipeline_template_grades_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline_template_grades" ADD CONSTRAINT "pipeline_template_grades_template_id_pipeline_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."pipeline_templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline_template_grades" ADD CONSTRAINT "pipeline_template_grades_grade_id_grades_id_fk" FOREIGN KEY ("grade_id") REFERENCES "public"."grades"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline_template_stages" ADD CONSTRAINT "pipeline_template_stages_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline_template_stages" ADD CONSTRAINT "pipeline_template_stages_template_id_pipeline_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."pipeline_templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline_templates" ADD CONSTRAINT "pipeline_templates_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recruitment_settings" ADD CONSTRAINT "recruitment_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejection_reasons" ADD CONSTRAINT "rejection_reasons_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_extractions" ADD CONSTRAINT "resume_extractions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_extractions" ADD CONSTRAINT "resume_extractions_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_extractions" ADD CONSTRAINT "resume_extractions_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "talent_pool_views" ADD CONSTRAINT "talent_pool_views_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "application_pipeline_stage_idx" ON "application_pipeline" USING btree ("org_id","opening_id","stage_id");--> statement-breakpoint
CREATE INDEX "application_pipeline_candidate_idx" ON "application_pipeline" USING btree ("org_id","candidate_id");--> statement-breakpoint
CREATE INDEX "application_stage_events_app_idx" ON "application_stage_events" USING btree ("org_id","application_id","created_at");--> statement-breakpoint
CREATE INDEX "candidate_messages_candidate_idx" ON "candidate_messages" USING btree ("org_id","candidate_id","created_at");--> statement-breakpoint
CREATE INDEX "candidate_notes_candidate_idx" ON "candidate_notes" USING btree ("org_id","candidate_id","created_at");--> statement-breakpoint
CREATE INDEX "candidates_user_idx" ON "candidates" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE INDEX "candidates_phone_idx" ON "candidates" USING btree ("org_id","phone_key");--> statement-breakpoint
CREATE INDEX "candidates_email_idx" ON "candidates" USING btree ("org_id","email_key");--> statement-breakpoint
CREATE INDEX "candidates_skills_idx" ON "candidates" USING gin ("skills");--> statement-breakpoint
CREATE INDEX "opening_stages_opening_idx" ON "opening_stages" USING btree ("org_id","opening_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "pipeline_templates_one_default_uq" ON "pipeline_templates" USING btree ("org_id") WHERE "pipeline_templates"."is_default" and "pipeline_templates"."active";--> statement-breakpoint
CREATE INDEX "resume_extractions_app_idx" ON "resume_extractions" USING btree ("org_id","application_id","requested_at");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "application_pipeline" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("application_pipeline"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("application_pipeline"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "application_stage_events" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("application_stage_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("application_stage_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "candidate_duplicates" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("candidate_duplicates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("candidate_duplicates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "candidate_merges" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("candidate_merges"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("candidate_merges"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "candidate_messages" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("candidate_messages"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("candidate_messages"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "candidate_notes" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("candidate_notes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("candidate_notes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "candidate_status_map" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("candidate_status_map"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("candidate_status_map"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "candidate_tag_links" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("candidate_tag_links"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("candidate_tag_links"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "candidate_tags" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("candidate_tags"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("candidate_tags"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "candidates" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("candidates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("candidates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "extraction_field_decisions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("extraction_field_decisions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("extraction_field_decisions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "candidate_message_templates" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("candidate_message_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("candidate_message_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "opening_stages" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("opening_stages"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("opening_stages"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "pipeline_template_grades" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("pipeline_template_grades"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("pipeline_template_grades"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "pipeline_template_stages" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("pipeline_template_stages"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("pipeline_template_stages"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "pipeline_templates" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("pipeline_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("pipeline_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "recruitment_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("recruitment_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("recruitment_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "rejection_reasons" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("rejection_reasons"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("rejection_reasons"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "resume_extractions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("resume_extractions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("resume_extractions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "talent_pool_views" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("talent_pool_views"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("talent_pool_views"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- Guards (WP-14). Stage moves, notes, messages and merges are history: the application can add
-- rows and read them, never change or remove them. Candidates and pipeline rows are never hard-deleted.
REVOKE UPDATE, DELETE, TRUNCATE ON application_stage_events, candidate_notes, candidate_messages, candidate_merges FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON candidates, application_pipeline, opening_stages, resume_extractions, candidate_duplicates FROM solarhr_app;
