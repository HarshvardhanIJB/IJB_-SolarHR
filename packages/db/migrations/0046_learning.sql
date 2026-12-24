CREATE TABLE "learning_assessments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"training_id" uuid NOT NULL,
	"pass_percent" integer NOT NULL,
	"attempts_allowed" integer NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	CONSTRAINT "learning_assessments_training_uq" UNIQUE("org_id","training_id"),
	CONSTRAINT "learning_assessments_pass" CHECK ("learning_assessments"."pass_percent" between 1 and 100),
	CONSTRAINT "learning_assessments_attempts" CHECK ("learning_assessments"."attempts_allowed" > 0)
);
--> statement-breakpoint
ALTER TABLE "learning_assessments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"training_id" uuid NOT NULL,
	"rule_id" uuid,
	"source" text NOT NULL,
	"cycle" integer DEFAULT 1 NOT NULL,
	"assigned_on" date NOT NULL,
	"due_on" date NOT NULL,
	"completed_on" date,
	"completion_kind" text,
	"completion_ref" uuid,
	"cancelled_on" date,
	"cancelled_why" text,
	"extra_attempts" integer DEFAULT 0 NOT NULL,
	"assigned_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_assignments_cycle_uq" UNIQUE("org_id","person_id","training_id","cycle"),
	CONSTRAINT "learning_assignments_source" CHECK ("learning_assignments"."source" in ('rule', 'manual')),
	CONSTRAINT "learning_assignments_completion" CHECK (("learning_assignments"."completed_on" is null) = ("learning_assignments"."completion_kind" is null) and ("learning_assignments"."completion_kind" is null or "learning_assignments"."completion_kind" in ('session', 'course', 'assessment', 'recorded')))
);
--> statement-breakpoint
ALTER TABLE "learning_assignments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"assessment_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"attempt_no" integer NOT NULL,
	"assignment_id" uuid,
	"question_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"answers" jsonb,
	"score_percent" integer,
	"passed" boolean,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp with time zone,
	"certificate_document_id" uuid,
	CONSTRAINT "learning_attempts_uq" UNIQUE("org_id","assessment_id","person_id","attempt_no")
);
--> statement-breakpoint
ALTER TABLE "learning_attempts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_certification_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"default_issuer" text DEFAULT '' NOT NULL,
	"validity_months" integer,
	"safety_critical" boolean DEFAULT false NOT NULL,
	"requires_document" boolean DEFAULT true NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	CONSTRAINT "learning_certification_types_validity" CHECK ("learning_certification_types"."validity_months" is null or "learning_certification_types"."validity_months" > 0)
);
--> statement-breakpoint
ALTER TABLE "learning_certification_types" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_course_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"training_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"url" text,
	"document_id" uuid,
	"storage_key" text,
	"media_type" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	CONSTRAINT "learning_course_items_kind" CHECK ("learning_course_items"."kind" in ('link', 'document', 'video_link', 'video_file'))
);
--> statement-breakpoint
ALTER TABLE "learning_course_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"rating" integer NOT NULL,
	"comment" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_feedback_uq" UNIQUE("org_id","session_id","person_id"),
	CONSTRAINT "learning_feedback_rating" CHECK ("learning_feedback"."rating" between 1 and 5)
);
--> statement-breakpoint
ALTER TABLE "learning_feedback" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_item_progress" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"assignment_id" uuid,
	"completed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_item_progress_uq" UNIQUE("org_id","person_id","item_id")
);
--> statement-breakpoint
ALTER TABLE "learning_item_progress" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_nominations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"status" text DEFAULT 'nominated' NOT NULL,
	"nominated_by" uuid NOT NULL,
	"attendance" text,
	"marked_by" uuid,
	"marked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_nominations_uq" UNIQUE("org_id","session_id","person_id"),
	CONSTRAINT "learning_nominations_status" CHECK ("learning_nominations"."status" in ('nominated', 'withdrawn')),
	CONSTRAINT "learning_nominations_attendance" CHECK ("learning_nominations"."attendance" is null or "learning_nominations"."attendance" in ('attended', 'absent'))
);
--> statement-breakpoint
ALTER TABLE "learning_nominations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_person_certifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"certification_type_id" uuid NOT NULL,
	"issuer" text NOT NULL,
	"certificate_number" text DEFAULT '' NOT NULL,
	"issued_on" date NOT NULL,
	"expires_on" date,
	"document_id" uuid,
	"status" text DEFAULT 'proposed' NOT NULL,
	"proposed_by" uuid NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_person_certifications_status" CHECK ("learning_person_certifications"."status" in ('proposed', 'confirmed', 'rejected', 'superseded', 'withdrawn')),
	CONSTRAINT "learning_person_certifications_dates" CHECK ("learning_person_certifications"."expires_on" is null or "learning_person_certifications"."expires_on" >= "learning_person_certifications"."issued_on"),
	CONSTRAINT "learning_person_certifications_decided" CHECK ("learning_person_certifications"."status" <> 'confirmed' or "learning_person_certifications"."decided_by" is not null)
);
--> statement-breakpoint
ALTER TABLE "learning_person_certifications" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_person_skills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"skill_id" uuid NOT NULL,
	"level" integer NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"proposed_by" uuid NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_person_skills_status" CHECK ("learning_person_skills"."status" in ('proposed', 'confirmed', 'rejected', 'superseded', 'withdrawn')),
	CONSTRAINT "learning_person_skills_level" CHECK ("learning_person_skills"."level" > 0),
	CONSTRAINT "learning_person_skills_decided" CHECK ("learning_person_skills"."status" <> 'confirmed' or "learning_person_skills"."decided_by" is not null)
);
--> statement-breakpoint
ALTER TABLE "learning_person_skills" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"grade_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"position_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"training_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "learning_plans" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_question_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"question_id" uuid NOT NULL,
	"correct" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	CONSTRAINT "learning_question_keys_uq" UNIQUE("org_id","question_id")
);
--> statement-breakpoint
ALTER TABLE "learning_question_keys" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"assessment_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"text" text NOT NULL,
	"options" jsonb NOT NULL,
	"multiple" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "learning_questions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"threshold" integer NOT NULL,
	"for_date" date NOT NULL,
	"sent_on" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_reminders_uq" UNIQUE("org_id","subject_type","subject_id","threshold","for_date"),
	CONSTRAINT "learning_reminders_subject" CHECK ("learning_reminders"."subject_type" in ('certification', 'assignment'))
);
--> statement-breakpoint
ALTER TABLE "learning_reminders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_requirements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"position_id" uuid NOT NULL,
	"certification_type_id" uuid,
	"skill_id" uuid,
	"min_level" integer,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	CONSTRAINT "learning_requirements_one_thing" CHECK (("learning_requirements"."certification_type_id" is null) <> ("learning_requirements"."skill_id" is null) and (("learning_requirements"."skill_id" is null) = ("learning_requirements"."min_level" is null)))
);
--> statement-breakpoint
ALTER TABLE "learning_requirements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"training_id" uuid NOT NULL,
	"grade_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"department_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"position_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"location_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"legal_entity_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"joiners_only" boolean DEFAULT false NOT NULL,
	"joiners_from" date NOT NULL,
	"due_days" integer NOT NULL,
	"joiner_due_days" integer,
	"repeat_months" integer,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	CONSTRAINT "learning_rules_days" CHECK ("learning_rules"."due_days" >= 0 and ("learning_rules"."joiner_due_days" is null or "learning_rules"."joiner_due_days" >= 0) and ("learning_rules"."repeat_months" is null or "learning_rules"."repeat_months" > 0))
);
--> statement-breakpoint
ALTER TABLE "learning_rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"training_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"trainer_person_id" uuid,
	"trainer_name" text DEFAULT '' NOT NULL,
	"place" text DEFAULT '' NOT NULL,
	"link" text DEFAULT '' NOT NULL,
	"seats" integer NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	CONSTRAINT "learning_sessions_mode" CHECK ("learning_sessions"."mode" in ('classroom', 'online')),
	CONSTRAINT "learning_sessions_status" CHECK ("learning_sessions"."status" in ('scheduled', 'completed', 'cancelled')),
	CONSTRAINT "learning_sessions_times" CHECK ("learning_sessions"."ends_at" > "learning_sessions"."starts_at"),
	CONSTRAINT "learning_sessions_seats" CHECK ("learning_sessions"."seats" > 0)
);
--> statement-breakpoint
ALTER TABLE "learning_sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"cert_reminder_days" jsonb NOT NULL,
	"due_soon_days" integer NOT NULL,
	"renewal_lead_days" integer NOT NULL,
	"overdue_repeat_days" integer NOT NULL,
	"skill_levels" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	CONSTRAINT "learning_settings_org_uq" UNIQUE("org_id")
);
--> statement-breakpoint
ALTER TABLE "learning_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_skills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"category" text DEFAULT '' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "learning_skills" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "learning_trainings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"category" text DEFAULT 'other' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	CONSTRAINT "learning_trainings_category" CHECK ("learning_trainings"."category" in ('safety', 'posh', 'technical', 'compliance', 'induction', 'other'))
);
--> statement-breakpoint
ALTER TABLE "learning_trainings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "learning_assessments" ADD CONSTRAINT "learning_assessments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_assessments" ADD CONSTRAINT "learning_assessments_training_id_learning_trainings_id_fk" FOREIGN KEY ("training_id") REFERENCES "public"."learning_trainings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_assignments" ADD CONSTRAINT "learning_assignments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_assignments" ADD CONSTRAINT "learning_assignments_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_assignments" ADD CONSTRAINT "learning_assignments_training_id_learning_trainings_id_fk" FOREIGN KEY ("training_id") REFERENCES "public"."learning_trainings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_assignments" ADD CONSTRAINT "learning_assignments_rule_id_learning_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."learning_rules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_attempts" ADD CONSTRAINT "learning_attempts_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_attempts" ADD CONSTRAINT "learning_attempts_assessment_id_learning_assessments_id_fk" FOREIGN KEY ("assessment_id") REFERENCES "public"."learning_assessments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_attempts" ADD CONSTRAINT "learning_attempts_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_attempts" ADD CONSTRAINT "learning_attempts_assignment_id_learning_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."learning_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_certification_types" ADD CONSTRAINT "learning_certification_types_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_course_items" ADD CONSTRAINT "learning_course_items_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_course_items" ADD CONSTRAINT "learning_course_items_training_id_learning_trainings_id_fk" FOREIGN KEY ("training_id") REFERENCES "public"."learning_trainings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_feedback" ADD CONSTRAINT "learning_feedback_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_feedback" ADD CONSTRAINT "learning_feedback_session_id_learning_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."learning_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_feedback" ADD CONSTRAINT "learning_feedback_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_item_progress" ADD CONSTRAINT "learning_item_progress_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_item_progress" ADD CONSTRAINT "learning_item_progress_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_item_progress" ADD CONSTRAINT "learning_item_progress_item_id_learning_course_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."learning_course_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_item_progress" ADD CONSTRAINT "learning_item_progress_assignment_id_learning_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."learning_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_nominations" ADD CONSTRAINT "learning_nominations_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_nominations" ADD CONSTRAINT "learning_nominations_session_id_learning_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."learning_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_nominations" ADD CONSTRAINT "learning_nominations_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_person_certifications" ADD CONSTRAINT "learning_person_certifications_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_person_certifications" ADD CONSTRAINT "learning_person_certifications_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_person_certifications" ADD CONSTRAINT "learning_person_certifications_certification_type_id_learning_certification_types_id_fk" FOREIGN KEY ("certification_type_id") REFERENCES "public"."learning_certification_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_person_skills" ADD CONSTRAINT "learning_person_skills_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_person_skills" ADD CONSTRAINT "learning_person_skills_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_person_skills" ADD CONSTRAINT "learning_person_skills_skill_id_learning_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."learning_skills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_plans" ADD CONSTRAINT "learning_plans_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_question_keys" ADD CONSTRAINT "learning_question_keys_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_question_keys" ADD CONSTRAINT "learning_question_keys_question_id_learning_questions_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."learning_questions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_questions" ADD CONSTRAINT "learning_questions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_questions" ADD CONSTRAINT "learning_questions_assessment_id_learning_assessments_id_fk" FOREIGN KEY ("assessment_id") REFERENCES "public"."learning_assessments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_reminders" ADD CONSTRAINT "learning_reminders_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_requirements" ADD CONSTRAINT "learning_requirements_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_requirements" ADD CONSTRAINT "learning_requirements_position_id_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."positions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_requirements" ADD CONSTRAINT "learning_requirements_certification_type_id_learning_certification_types_id_fk" FOREIGN KEY ("certification_type_id") REFERENCES "public"."learning_certification_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_requirements" ADD CONSTRAINT "learning_requirements_skill_id_learning_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."learning_skills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_rules" ADD CONSTRAINT "learning_rules_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_rules" ADD CONSTRAINT "learning_rules_training_id_learning_trainings_id_fk" FOREIGN KEY ("training_id") REFERENCES "public"."learning_trainings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_sessions" ADD CONSTRAINT "learning_sessions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_sessions" ADD CONSTRAINT "learning_sessions_training_id_learning_trainings_id_fk" FOREIGN KEY ("training_id") REFERENCES "public"."learning_trainings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_sessions" ADD CONSTRAINT "learning_sessions_trainer_person_id_people_id_fk" FOREIGN KEY ("trainer_person_id") REFERENCES "public"."people"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_settings" ADD CONSTRAINT "learning_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_skills" ADD CONSTRAINT "learning_skills_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_trainings" ADD CONSTRAINT "learning_trainings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "learning_assignments_open_idx" ON "learning_assignments" USING btree ("org_id","completed_on","cancelled_on","due_on");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_certification_types_name_uq" ON "learning_certification_types" USING btree ("org_id",lower("name"));--> statement-breakpoint
CREATE INDEX "learning_course_items_training_idx" ON "learning_course_items" USING btree ("org_id","training_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_person_certifications_confirmed_uq" ON "learning_person_certifications" USING btree ("org_id","person_id","certification_type_id") WHERE "learning_person_certifications"."status" = 'confirmed';--> statement-breakpoint
CREATE UNIQUE INDEX "learning_person_certifications_proposed_uq" ON "learning_person_certifications" USING btree ("org_id","person_id","certification_type_id") WHERE "learning_person_certifications"."status" = 'proposed';--> statement-breakpoint
CREATE INDEX "learning_person_certifications_expiry_idx" ON "learning_person_certifications" USING btree ("org_id","status","expires_on");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_person_skills_confirmed_uq" ON "learning_person_skills" USING btree ("org_id","person_id","skill_id") WHERE "learning_person_skills"."status" = 'confirmed';--> statement-breakpoint
CREATE UNIQUE INDEX "learning_person_skills_proposed_uq" ON "learning_person_skills" USING btree ("org_id","person_id","skill_id") WHERE "learning_person_skills"."status" = 'proposed';--> statement-breakpoint
CREATE INDEX "learning_person_skills_person_idx" ON "learning_person_skills" USING btree ("org_id","person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_plans_name_uq" ON "learning_plans" USING btree ("org_id",lower("name"));--> statement-breakpoint
CREATE INDEX "learning_questions_assessment_idx" ON "learning_questions" USING btree ("org_id","assessment_id");--> statement-breakpoint
CREATE INDEX "learning_requirements_position_idx" ON "learning_requirements" USING btree ("org_id","position_id");--> statement-breakpoint
CREATE INDEX "learning_sessions_start_idx" ON "learning_sessions" USING btree ("org_id","starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_skills_name_uq" ON "learning_skills" USING btree ("org_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "learning_trainings_name_uq" ON "learning_trainings" USING btree ("org_id",lower("name"));--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_assessments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_assessments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_assessments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_assignments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_assignments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_assignments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_attempts" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_attempts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_attempts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_certification_types" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_certification_types"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_certification_types"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_course_items" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_course_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_course_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_feedback" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_feedback"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_feedback"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_item_progress" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_item_progress"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_item_progress"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_nominations" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_nominations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_nominations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_person_certifications" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_person_certifications"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_person_certifications"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_person_skills" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_person_skills"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_person_skills"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_plans" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_plans"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_plans"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_question_keys" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_question_keys"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_question_keys"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_questions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_questions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_questions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_reminders" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_reminders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_reminders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_requirements" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_requirements"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_requirements"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_rules" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_rules"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_rules"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_sessions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_sessions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_sessions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_skills" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_skills"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_skills"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "learning_trainings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("learning_trainings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("learning_trainings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- Learning and skills guards (written by hand after the generated statements).
-- Nothing learned is erased by the application: records end by status or by an end date.
REVOKE DELETE, TRUNCATE ON
  learning_settings, learning_skills, learning_certification_types, learning_person_skills,
  learning_person_certifications, learning_requirements, learning_trainings, learning_course_items,
  learning_item_progress, learning_rules, learning_assignments, learning_sessions,
  learning_nominations, learning_feedback, learning_plans, learning_assessments,
  learning_questions, learning_question_keys, learning_attempts, learning_reminders
  FROM solarhr_app;
--> statement-breakpoint
-- What was confirmed or refused stays as it was decided: only its status may move on.
CREATE FUNCTION learning_record_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'proposed' AND (
    (to_jsonb(NEW) - 'status' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'updated_at')
  ) THEN
    RAISE EXCEPTION 'A decided learning record cannot be changed';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER learning_person_skills_guard BEFORE UPDATE ON learning_person_skills
  FOR EACH ROW EXECUTE FUNCTION learning_record_guard();
--> statement-breakpoint
CREATE TRIGGER learning_person_certifications_guard BEFORE UPDATE ON learning_person_certifications
  FOR EACH ROW EXECUTE FUNCTION learning_record_guard();
--> statement-breakpoint
-- A submitted attempt is what was marked; only its certificate may be filed afterwards.
CREATE FUNCTION learning_attempt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.submitted_at IS NOT NULL AND (
    (to_jsonb(NEW) - 'certificate_document_id') IS DISTINCT FROM (to_jsonb(OLD) - 'certificate_document_id')
  ) THEN
    RAISE EXCEPTION 'A submitted attempt cannot be changed';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER learning_attempts_guard BEFORE UPDATE ON learning_attempts
  FOR EACH ROW EXECUTE FUNCTION learning_attempt_guard();
--> statement-breakpoint
-- Nobody confirms their own skill or certificate, whatever role they hold.
CREATE FUNCTION learning_record_not_own() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'confirmed' AND EXISTS (
    SELECT 1 FROM people WHERE id = NEW.person_id AND user_id = NEW.decided_by
  ) THEN
    RAISE EXCEPTION 'Nobody confirms their own record';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER learning_person_skills_not_own BEFORE INSERT OR UPDATE OF status ON learning_person_skills
  FOR EACH ROW EXECUTE FUNCTION learning_record_not_own();
--> statement-breakpoint
CREATE TRIGGER learning_person_certifications_not_own
  BEFORE INSERT OR UPDATE OF status ON learning_person_certifications
  FOR EACH ROW EXECUTE FUNCTION learning_record_not_own();
