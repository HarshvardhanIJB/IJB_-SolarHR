CREATE TABLE "performance_amendments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"review_id" uuid NOT NULL,
	"subject_person_id" uuid NOT NULL,
	"field" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"reason" text NOT NULL,
	"by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_amendments_reason_ck" CHECK (char_length(btrim("performance_amendments"."reason")) >= 5)
);
--> statement-breakpoint
ALTER TABLE "performance_amendments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "performance_calibrations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"review_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"subject_person_id" uuid NOT NULL,
	"from_rating" integer,
	"to_rating" integer NOT NULL,
	"reason" text NOT NULL,
	"by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_calibrations_reason_ck" CHECK (char_length(btrim("performance_calibrations"."reason")) >= 5)
);
--> statement-breakpoint
ALTER TABLE "performance_calibrations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "performance_cycles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"population_filter" jsonb DEFAULT '{"departmentIds":[],"gradeIds":[],"legalEntityIds":[]}'::jsonb NOT NULL,
	"cutoff_date" date NOT NULL,
	"goal_lock_date" date NOT NULL,
	"self_due_on" date NOT NULL,
	"peer_due_on" date NOT NULL,
	"manager_due_on" date NOT NULL,
	"calibration_due_on" date NOT NULL,
	"planned_release_on" date NOT NULL,
	"reminder_days" integer DEFAULT 3 NOT NULL,
	"reminders_sent" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"opened_at" timestamp with time zone,
	"opened_by" uuid,
	"released_at" timestamp with time zone,
	"released_by" uuid,
	"closed_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_cycles_name_uq" UNIQUE("org_id","name"),
	CONSTRAINT "performance_cycles_status_ck" CHECK ("performance_cycles"."status" in ('draft', 'open', 'calibration', 'released', 'closed')),
	CONSTRAINT "performance_cycles_period_ck" CHECK ("performance_cycles"."period_end" >= "performance_cycles"."period_start"),
	CONSTRAINT "performance_cycles_stages_ck" CHECK ("performance_cycles"."self_due_on" <= "performance_cycles"."peer_due_on" and "performance_cycles"."peer_due_on" <= "performance_cycles"."manager_due_on" and "performance_cycles"."manager_due_on" <= "performance_cycles"."calibration_due_on" and "performance_cycles"."calibration_due_on" <= "performance_cycles"."planned_release_on"),
	CONSTRAINT "performance_cycles_reminder_ck" CHECK ("performance_cycles"."reminder_days" between 0 and 30)
);
--> statement-breakpoint
ALTER TABLE "performance_cycles" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "performance_feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"from_person_id" uuid NOT NULL,
	"to_person_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"body" text NOT NULL,
	"share_with_manager" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_feedback_kind_ck" CHECK ("performance_feedback"."kind" in ('praise', 'suggestion')),
	CONSTRAINT "performance_feedback_self_ck" CHECK ("performance_feedback"."from_person_id" <> "performance_feedback"."to_person_id"),
	CONSTRAINT "performance_feedback_body_ck" CHECK (char_length(btrim("performance_feedback"."body")) >= 3)
);
--> statement-breakpoint
ALTER TABLE "performance_feedback" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "performance_goal_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"goal_id" uuid NOT NULL,
	"subject_person_id" uuid,
	"patch" jsonb NOT NULL,
	"before" jsonb NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_by" uuid NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_goal_changes_status_ck" CHECK ("performance_goal_changes"."status" in ('pending', 'approved', 'rejected', 'sent_back', 'withdrawn')),
	CONSTRAINT "performance_goal_changes_reason_ck" CHECK (char_length(btrim("performance_goal_changes"."reason")) >= 5)
);
--> statement-breakpoint
ALTER TABLE "performance_goal_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "performance_goal_checkins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"goal_id" uuid NOT NULL,
	"value" bigint NOT NULL,
	"progress_pct" integer NOT NULL,
	"confidence" text DEFAULT 'on_track' NOT NULL,
	"note" text,
	"checked_on" date NOT NULL,
	"author_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_goal_checkins_progress_ck" CHECK ("performance_goal_checkins"."progress_pct" between 0 and 100),
	CONSTRAINT "performance_goal_checkins_confidence_ck" CHECK ("performance_goal_checkins"."confidence" in ('on_track', 'at_risk', 'off_track'))
);
--> statement-breakpoint
ALTER TABLE "performance_goal_checkins" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "performance_goals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"level" text NOT NULL,
	"parent_goal_id" uuid,
	"cycle_id" uuid,
	"title" text NOT NULL,
	"description" text,
	"owner_person_id" uuid,
	"department_id" uuid,
	"legal_entity_id" uuid,
	"unit" text DEFAULT 'percent' NOT NULL,
	"start_value" bigint DEFAULT 0 NOT NULL,
	"target_value" bigint NOT NULL,
	"current_value" bigint DEFAULT 0 NOT NULL,
	"weight" integer DEFAULT 10 NOT NULL,
	"due_date" date NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"progress_pct" integer DEFAULT 0 NOT NULL,
	"confidence" text,
	"last_checkin_on" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_goals_level_ck" CHECK ("performance_goals"."level" in ('company', 'department', 'individual')),
	CONSTRAINT "performance_goals_status_ck" CHECK ("performance_goals"."status" in ('active', 'achieved', 'dropped')),
	CONSTRAINT "performance_goals_unit_ck" CHECK ("performance_goals"."unit" in ('percent', 'count', 'amount')),
	CONSTRAINT "performance_goals_weight_ck" CHECK ("performance_goals"."weight" between 1 and 100),
	CONSTRAINT "performance_goals_progress_ck" CHECK ("performance_goals"."progress_pct" between 0 and 100),
	CONSTRAINT "performance_goals_target_ck" CHECK ("performance_goals"."target_value" <> "performance_goals"."start_value"),
	CONSTRAINT "performance_goals_confidence_ck" CHECK ("performance_goals"."confidence" is null or "performance_goals"."confidence" in ('on_track', 'at_risk', 'off_track')),
	CONSTRAINT "performance_goals_owner_ck" CHECK ("performance_goals"."level" <> 'individual' or "performance_goals"."owner_person_id" is not null),
	CONSTRAINT "performance_goals_department_ck" CHECK ("performance_goals"."level" <> 'department' or "performance_goals"."department_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "performance_goals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "performance_one_on_one_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"meeting_id" uuid NOT NULL,
	"author_user_id" uuid NOT NULL,
	"author_person_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_one_on_one_notes_kind_ck" CHECK ("performance_one_on_one_notes"."kind" in ('shared', 'private')),
	CONSTRAINT "performance_one_on_one_notes_body_ck" CHECK (char_length(btrim("performance_one_on_one_notes"."body")) >= 1)
);
--> statement-breakpoint
ALTER TABLE "performance_one_on_one_notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "performance_one_on_ones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"manager_person_id" uuid NOT NULL,
	"report_person_id" uuid NOT NULL,
	"held_on" date NOT NULL,
	"topic" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_one_on_ones_people_ck" CHECK ("performance_one_on_ones"."manager_person_id" <> "performance_one_on_ones"."report_person_id")
);
--> statement-breakpoint
ALTER TABLE "performance_one_on_ones" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "performance_peer_nominations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"review_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"subject_person_id" uuid NOT NULL,
	"peer_person_id" uuid NOT NULL,
	"nominated_by" uuid,
	"status" text DEFAULT 'nominated' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_peer_nominations_uq" UNIQUE("review_id","peer_person_id"),
	CONSTRAINT "performance_peer_nominations_status_ck" CHECK ("performance_peer_nominations"."status" in ('nominated', 'approved', 'declined')),
	CONSTRAINT "performance_peer_nominations_self_ck" CHECK ("performance_peer_nominations"."peer_person_id" <> "performance_peer_nominations"."subject_person_id")
);
--> statement-breakpoint
ALTER TABLE "performance_peer_nominations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "performance_review_inputs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"review_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"subject_person_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"author_person_id" uuid NOT NULL,
	"answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"rating" integer,
	"status" text DEFAULT 'draft' NOT NULL,
	"submitted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_review_inputs_uq" UNIQUE("review_id","kind","author_person_id"),
	CONSTRAINT "performance_review_inputs_kind_ck" CHECK ("performance_review_inputs"."kind" in ('self', 'manager', 'peer')),
	CONSTRAINT "performance_review_inputs_status_ck" CHECK ("performance_review_inputs"."status" in ('draft', 'submitted')),
	CONSTRAINT "performance_review_inputs_author_ck" CHECK (("performance_review_inputs"."kind" = 'self' and "performance_review_inputs"."author_person_id" = "performance_review_inputs"."subject_person_id") or ("performance_review_inputs"."kind" <> 'self' and "performance_review_inputs"."author_person_id" <> "performance_review_inputs"."subject_person_id")),
	CONSTRAINT "performance_review_inputs_submitted_ck" CHECK ("performance_review_inputs"."status" <> 'submitted' or "performance_review_inputs"."submitted_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "performance_review_inputs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "performance_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"manager_person_id" uuid,
	"department_id" uuid,
	"legal_entity_id" uuid,
	"grade_id" uuid,
	"inclusion" text DEFAULT 'population' NOT NULL,
	"inclusion_reason" text,
	"state" text DEFAULT 'active' NOT NULL,
	"excluded_reason" text,
	"self_submitted_at" timestamp with time zone,
	"manager_submitted_at" timestamp with time zone,
	"manager_rating" integer,
	"calibrated_rating" integer,
	"final_rating" integer,
	"released_at" timestamp with time zone,
	"acknowledged_at" timestamp with time zone,
	"acknowledgement_note" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_reviews_person_uq" UNIQUE("cycle_id","person_id"),
	CONSTRAINT "performance_reviews_state_ck" CHECK ("performance_reviews"."state" in ('active', 'excluded')),
	CONSTRAINT "performance_reviews_inclusion_ck" CHECK ("performance_reviews"."inclusion" in ('population', 'added')),
	CONSTRAINT "performance_reviews_added_reason_ck" CHECK ("performance_reviews"."inclusion" <> 'added' or "performance_reviews"."inclusion_reason" is not null),
	CONSTRAINT "performance_reviews_excluded_reason_ck" CHECK ("performance_reviews"."state" <> 'excluded' or "performance_reviews"."excluded_reason" is not null),
	CONSTRAINT "performance_reviews_not_own_manager_ck" CHECK ("performance_reviews"."manager_person_id" is distinct from "performance_reviews"."person_id")
);
--> statement-breakpoint
ALTER TABLE "performance_reviews" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "performance_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"name" text NOT NULL,
	"grade_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"questions" jsonb NOT NULL,
	"rating_scale" jsonb NOT NULL,
	"peers_named" boolean DEFAULT false NOT NULL,
	"anonymous_min" integer DEFAULT 3 NOT NULL,
	"peers_min" integer DEFAULT 2 NOT NULL,
	"peers_max" integer DEFAULT 5 NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "performance_templates_name_uq" UNIQUE("cycle_id","name"),
	CONSTRAINT "performance_templates_anonymous_ck" CHECK ("performance_templates"."anonymous_min" between 2 and 10),
	CONSTRAINT "performance_templates_peers_ck" CHECK ("performance_templates"."peers_min" >= 0 and "performance_templates"."peers_max" >= "performance_templates"."peers_min")
);
--> statement-breakpoint
ALTER TABLE "performance_templates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "performance_amendments" ADD CONSTRAINT "performance_amendments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_amendments" ADD CONSTRAINT "performance_amendments_review_id_performance_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."performance_reviews"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_amendments" ADD CONSTRAINT "performance_amendments_subject_person_id_people_id_fk" FOREIGN KEY ("subject_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_calibrations" ADD CONSTRAINT "performance_calibrations_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_calibrations" ADD CONSTRAINT "performance_calibrations_review_id_performance_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."performance_reviews"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_calibrations" ADD CONSTRAINT "performance_calibrations_cycle_id_performance_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."performance_cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_calibrations" ADD CONSTRAINT "performance_calibrations_subject_person_id_people_id_fk" FOREIGN KEY ("subject_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_cycles" ADD CONSTRAINT "performance_cycles_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_feedback" ADD CONSTRAINT "performance_feedback_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_feedback" ADD CONSTRAINT "performance_feedback_from_person_id_people_id_fk" FOREIGN KEY ("from_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_feedback" ADD CONSTRAINT "performance_feedback_to_person_id_people_id_fk" FOREIGN KEY ("to_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_goal_changes" ADD CONSTRAINT "performance_goal_changes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_goal_changes" ADD CONSTRAINT "performance_goal_changes_goal_id_performance_goals_id_fk" FOREIGN KEY ("goal_id") REFERENCES "public"."performance_goals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_goal_changes" ADD CONSTRAINT "performance_goal_changes_subject_person_id_people_id_fk" FOREIGN KEY ("subject_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_goal_checkins" ADD CONSTRAINT "performance_goal_checkins_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_goal_checkins" ADD CONSTRAINT "performance_goal_checkins_goal_id_performance_goals_id_fk" FOREIGN KEY ("goal_id") REFERENCES "public"."performance_goals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_goals" ADD CONSTRAINT "performance_goals_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_goals" ADD CONSTRAINT "performance_goals_parent_goal_id_performance_goals_id_fk" FOREIGN KEY ("parent_goal_id") REFERENCES "public"."performance_goals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_goals" ADD CONSTRAINT "performance_goals_cycle_id_performance_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."performance_cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_goals" ADD CONSTRAINT "performance_goals_owner_person_id_people_id_fk" FOREIGN KEY ("owner_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_goals" ADD CONSTRAINT "performance_goals_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_goals" ADD CONSTRAINT "performance_goals_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_one_on_one_notes" ADD CONSTRAINT "performance_one_on_one_notes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_one_on_one_notes" ADD CONSTRAINT "performance_one_on_one_notes_meeting_id_performance_one_on_ones_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."performance_one_on_ones"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_one_on_one_notes" ADD CONSTRAINT "performance_one_on_one_notes_author_person_id_people_id_fk" FOREIGN KEY ("author_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_one_on_ones" ADD CONSTRAINT "performance_one_on_ones_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_one_on_ones" ADD CONSTRAINT "performance_one_on_ones_manager_person_id_people_id_fk" FOREIGN KEY ("manager_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_one_on_ones" ADD CONSTRAINT "performance_one_on_ones_report_person_id_people_id_fk" FOREIGN KEY ("report_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_peer_nominations" ADD CONSTRAINT "performance_peer_nominations_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_peer_nominations" ADD CONSTRAINT "performance_peer_nominations_review_id_performance_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."performance_reviews"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_peer_nominations" ADD CONSTRAINT "performance_peer_nominations_cycle_id_performance_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."performance_cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_peer_nominations" ADD CONSTRAINT "performance_peer_nominations_subject_person_id_people_id_fk" FOREIGN KEY ("subject_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_peer_nominations" ADD CONSTRAINT "performance_peer_nominations_peer_person_id_people_id_fk" FOREIGN KEY ("peer_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_review_inputs" ADD CONSTRAINT "performance_review_inputs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_review_inputs" ADD CONSTRAINT "performance_review_inputs_review_id_performance_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."performance_reviews"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_review_inputs" ADD CONSTRAINT "performance_review_inputs_cycle_id_performance_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."performance_cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_review_inputs" ADD CONSTRAINT "performance_review_inputs_subject_person_id_people_id_fk" FOREIGN KEY ("subject_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_review_inputs" ADD CONSTRAINT "performance_review_inputs_author_person_id_people_id_fk" FOREIGN KEY ("author_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_reviews" ADD CONSTRAINT "performance_reviews_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_reviews" ADD CONSTRAINT "performance_reviews_cycle_id_performance_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."performance_cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_reviews" ADD CONSTRAINT "performance_reviews_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_reviews" ADD CONSTRAINT "performance_reviews_template_id_performance_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."performance_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_reviews" ADD CONSTRAINT "performance_reviews_manager_person_id_people_id_fk" FOREIGN KEY ("manager_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_reviews" ADD CONSTRAINT "performance_reviews_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_reviews" ADD CONSTRAINT "performance_reviews_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_reviews" ADD CONSTRAINT "performance_reviews_grade_id_grades_id_fk" FOREIGN KEY ("grade_id") REFERENCES "public"."grades"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_templates" ADD CONSTRAINT "performance_templates_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "performance_templates" ADD CONSTRAINT "performance_templates_cycle_id_performance_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."performance_cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "performance_amendments_review_idx" ON "performance_amendments" USING btree ("review_id");--> statement-breakpoint
CREATE INDEX "performance_calibrations_review_idx" ON "performance_calibrations" USING btree ("review_id");--> statement-breakpoint
CREATE INDEX "performance_feedback_to_idx" ON "performance_feedback" USING btree ("org_id","to_person_id","created_at");--> statement-breakpoint
CREATE INDEX "performance_feedback_from_idx" ON "performance_feedback" USING btree ("org_id","from_person_id","created_at");--> statement-breakpoint
CREATE INDEX "performance_goal_changes_goal_idx" ON "performance_goal_changes" USING btree ("goal_id");--> statement-breakpoint
CREATE INDEX "performance_goal_checkins_goal_idx" ON "performance_goal_checkins" USING btree ("goal_id","checked_on");--> statement-breakpoint
CREATE INDEX "performance_goals_owner_idx" ON "performance_goals" USING btree ("org_id","owner_person_id");--> statement-breakpoint
CREATE INDEX "performance_goals_parent_idx" ON "performance_goals" USING btree ("parent_goal_id");--> statement-breakpoint
CREATE INDEX "performance_goals_department_idx" ON "performance_goals" USING btree ("org_id","department_id");--> statement-breakpoint
CREATE INDEX "performance_one_on_one_notes_meeting_idx" ON "performance_one_on_one_notes" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX "performance_one_on_ones_report_idx" ON "performance_one_on_ones" USING btree ("org_id","report_person_id","held_on");--> statement-breakpoint
CREATE INDEX "performance_one_on_ones_manager_idx" ON "performance_one_on_ones" USING btree ("org_id","manager_person_id","held_on");--> statement-breakpoint
CREATE INDEX "performance_peer_nominations_peer_idx" ON "performance_peer_nominations" USING btree ("org_id","peer_person_id");--> statement-breakpoint
CREATE INDEX "performance_review_inputs_review_idx" ON "performance_review_inputs" USING btree ("review_id");--> statement-breakpoint
CREATE UNIQUE INDEX "performance_review_inputs_manager_uq" ON "performance_review_inputs" USING btree ("review_id") WHERE "performance_review_inputs"."kind" = 'manager';--> statement-breakpoint
CREATE INDEX "performance_review_inputs_author_idx" ON "performance_review_inputs" USING btree ("org_id","author_person_id");--> statement-breakpoint
CREATE INDEX "performance_reviews_person_idx" ON "performance_reviews" USING btree ("org_id","person_id");--> statement-breakpoint
CREATE INDEX "performance_reviews_manager_idx" ON "performance_reviews" USING btree ("cycle_id","manager_person_id");--> statement-breakpoint
CREATE INDEX "performance_templates_cycle_idx" ON "performance_templates" USING btree ("cycle_id");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "performance_amendments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("performance_amendments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("performance_amendments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "performance_calibrations" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("performance_calibrations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("performance_calibrations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "performance_cycles" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("performance_cycles"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("performance_cycles"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "performance_feedback" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("performance_feedback"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("performance_feedback"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "performance_goal_changes" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("performance_goal_changes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("performance_goal_changes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "performance_goal_checkins" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("performance_goal_checkins"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("performance_goal_checkins"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "performance_goals" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("performance_goals"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("performance_goals"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "performance_one_on_one_notes" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("performance_one_on_one_notes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("performance_one_on_one_notes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "performance_one_on_ones" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("performance_one_on_ones"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("performance_one_on_ones"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "performance_peer_nominations" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("performance_peer_nominations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("performance_peer_nominations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "performance_review_inputs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("performance_review_inputs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("performance_review_inputs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "performance_reviews" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("performance_reviews"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("performance_reviews"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "performance_templates" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("performance_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("performance_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- Guards of WP-50 (hand-written, appended after the generated part). A cycle only moves forward and fixes its population
-- once opened; templates freeze with it; a released review is only amended; check-ins, calibrations, amendments,
-- feedback and notes are append-only for the application role; nothing here is hard-deleted.
-- A performance review cycle only moves forward; its population and cut-off are fixed once it opens.
CREATE FUNCTION performance_cycles_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  order_old int;
  order_new int;
BEGIN
  order_old := array_position(ARRAY['draft','open','calibration','released','closed'], OLD.status);
  order_new := array_position(ARRAY['draft','open','calibration','released','closed'], NEW.status);
  IF order_new < order_old THEN
    RAISE EXCEPTION 'a review cycle cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'draft'
     AND (NEW.cutoff_date, NEW.period_start, NEW.period_end, NEW.population_filter)
         IS DISTINCT FROM (OLD.cutoff_date, OLD.period_start, OLD.period_end, OLD.population_filter) THEN
    RAISE EXCEPTION 'the population and cut-off of an opened cycle are fixed'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('released', 'closed')
     AND (NEW.goal_lock_date, NEW.self_due_on, NEW.peer_due_on, NEW.manager_due_on, NEW.calibration_due_on, NEW.planned_release_on)
         IS DISTINCT FROM (OLD.goal_lock_date, OLD.self_due_on, OLD.peer_due_on, OLD.manager_due_on, OLD.calibration_due_on, OLD.planned_release_on) THEN
    RAISE EXCEPTION 'a released cycle cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER performance_cycles_guard_ck
  BEFORE UPDATE ON performance_cycles
  FOR EACH ROW EXECUTE FUNCTION performance_cycles_guard();
--> statement-breakpoint
-- Templates are data of a draft cycle; once it opens they are frozen.
CREATE FUNCTION performance_templates_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent text;
  target uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN target := NEW.cycle_id; ELSE target := OLD.cycle_id; END IF;
  SELECT status INTO parent FROM performance_cycles WHERE id = target;
  IF parent IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'the templates of an opened cycle cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER performance_templates_guard_ck
  BEFORE INSERT OR UPDATE OR DELETE ON performance_templates
  FOR EACH ROW EXECUTE FUNCTION performance_templates_guard();
--> statement-breakpoint
-- A released review is never edited (it is amended in a row of its own); only the person's acknowledgement is written.
CREATE FUNCTION performance_reviews_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.released_at IS NOT NULL
     AND (NEW.cycle_id, NEW.person_id, NEW.template_id, NEW.manager_person_id, NEW.state,
          NEW.manager_rating, NEW.calibrated_rating, NEW.final_rating, NEW.released_at,
          NEW.self_submitted_at, NEW.manager_submitted_at)
         IS DISTINCT FROM
         (OLD.cycle_id, OLD.person_id, OLD.template_id, OLD.manager_person_id, OLD.state,
          OLD.manager_rating, OLD.calibrated_rating, OLD.final_rating, OLD.released_at,
          OLD.self_submitted_at, OLD.manager_submitted_at) THEN
    RAISE EXCEPTION 'a released review cannot be edited, only amended' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.acknowledged_at IS NOT NULL
     AND (NEW.acknowledged_at, NEW.acknowledgement_note) IS DISTINCT FROM (OLD.acknowledged_at, OLD.acknowledgement_note) THEN
    RAISE EXCEPTION 'an acknowledgement cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.acknowledged_at IS NOT NULL AND NEW.released_at IS NULL THEN
    RAISE EXCEPTION 'only a released review is acknowledged' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER performance_reviews_guard_ck
  BEFORE UPDATE ON performance_reviews
  FOR EACH ROW EXECUTE FUNCTION performance_reviews_guard();
--> statement-breakpoint
-- Input is frozen once submitted and once its review is released.
CREATE FUNCTION performance_review_inputs_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  done timestamptz;
BEGIN
  SELECT released_at INTO done FROM performance_reviews WHERE id = NEW.review_id;
  IF done IS NOT NULL THEN
    RAISE EXCEPTION 'the input of a released review cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'submitted' THEN
      RAISE EXCEPTION 'submitted input cannot be changed' USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW.review_id, NEW.kind, NEW.subject_person_id)
       IS DISTINCT FROM (OLD.review_id, OLD.kind, OLD.subject_person_id) THEN
      RAISE EXCEPTION 'whose input it is cannot be changed' USING ERRCODE = 'check_violation';
    END IF;
    -- Only an unsubmitted manager's draft passes on, and only to the manager the review now names.
    IF NEW.author_person_id IS DISTINCT FROM OLD.author_person_id AND NOT (
         OLD.kind = 'manager'
         AND NEW.author_person_id =
             (SELECT manager_person_id FROM performance_reviews WHERE id = NEW.review_id)) THEN
      RAISE EXCEPTION 'whose input it is cannot be changed' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER performance_review_inputs_guard_ck
  BEFORE INSERT OR UPDATE ON performance_review_inputs
  FOR EACH ROW EXECUTE FUNCTION performance_review_inputs_guard();
--> statement-breakpoint
-- A decided goal change is history.
CREATE FUNCTION performance_goal_changes_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status NOT IN ('pending', 'sent_back') THEN
    RAISE EXCEPTION 'a decided goal change cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.goal_id, NEW.patch, NEW.before, NEW.reason, NEW.requested_by)
     IS DISTINCT FROM (OLD.goal_id, OLD.patch, OLD.before, OLD.reason, OLD.requested_by) THEN
    RAISE EXCEPTION 'what a goal change says cannot be edited' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER performance_goal_changes_guard_ck
  BEFORE UPDATE ON performance_goal_changes
  FOR EACH ROW EXECUTE FUNCTION performance_goal_changes_guard();
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON performance_goal_checkins, performance_calibrations, performance_amendments, performance_feedback, performance_one_on_one_notes FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON performance_cycles, performance_reviews, performance_review_inputs, performance_goals, performance_goal_changes, performance_one_on_ones FROM solarhr_app;
