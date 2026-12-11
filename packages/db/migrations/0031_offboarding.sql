CREATE TABLE "exit_case_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"new_last_day" date,
	"release" text,
	"release_reason" text,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_by" uuid,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"approval_request_id" uuid,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exit_case_changes_kind_ck" CHECK ("exit_case_changes"."kind" in ('withdraw', 'change_date')),
	CONSTRAINT "exit_case_changes_status_ck" CHECK ("exit_case_changes"."status" in ('pending', 'approved', 'rejected', 'withdrawn')),
	CONSTRAINT "exit_case_changes_date_ck" CHECK (("exit_case_changes"."kind" = 'change_date') = ("exit_case_changes"."new_last_day" is not null))
);
--> statement-breakpoint
ALTER TABLE "exit_case_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "exit_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"person_user_id" uuid,
	"reason" text NOT NULL,
	"origin" text NOT NULL,
	"stage" text NOT NULL,
	"raised_on" date NOT NULL,
	"raised_by" uuid,
	"notice_required_days" integer DEFAULT 0 NOT NULL,
	"notice_start" date NOT NULL,
	"proposed_last_day" date NOT NULL,
	"approved_last_day" date,
	"release" text DEFAULT 'none' NOT NULL,
	"release_reason" text,
	"note" text,
	"approval_request_id" uuid,
	"approved_by" uuid,
	"decided_at" timestamp with time zone,
	"employment_ended" boolean DEFAULT false NOT NULL,
	"settlement_id" uuid,
	"settlement_problem" text,
	"clearance_override_reason" text,
	"clearance_override_by" uuid,
	"clearance_override_at" timestamp with time zone,
	"rehire_status" text,
	"rehire_reason" text,
	"rehire_by" uuid,
	"rehire_at" timestamp with time zone,
	"access_state" text DEFAULT 'staff' NOT NULL,
	"access_until" date,
	"access_changed_at" timestamp with time zone,
	"ended_assignments" jsonb,
	"proposal_key" text,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exit_cases_stage_ck" CHECK ("exit_cases"."stage" in ('proposed', 'pending', 'sent_back', 'approved', 'left', 'withdrawn', 'rejected', 'dismissed')),
	CONSTRAINT "exit_cases_origin_ck" CHECK ("exit_cases"."origin" in ('employee', 'hr', 'proposed')),
	CONSTRAINT "exit_cases_release_ck" CHECK ("exit_cases"."release" in ('none', 'early_release', 'waiver')),
	CONSTRAINT "exit_cases_release_reason_ck" CHECK ("exit_cases"."release" = 'none' or "exit_cases"."release_reason" is not null),
	CONSTRAINT "exit_cases_access_ck" CHECK ("exit_cases"."access_state" in ('staff', 'former', 'disabled')),
	CONSTRAINT "exit_cases_rehire_ck" CHECK ("exit_cases"."rehire_status" is null or "exit_cases"."rehire_status" in ('eligible', 'not_eligible', 'conditional')),
	CONSTRAINT "exit_cases_dates_ck" CHECK ("exit_cases"."proposed_last_day" >= "exit_cases"."notice_start" or "exit_cases"."reason" in ('death', 'disablement')),
	CONSTRAINT "exit_cases_notice_ck" CHECK ("exit_cases"."notice_required_days" >= 0 and "exit_cases"."notice_required_days" <= 365)
);
--> statement-breakpoint
ALTER TABLE "exit_cases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "exit_clearance_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"item_key" text NOT NULL,
	"department" text NOT NULL,
	"label" text NOT NULL,
	"permission" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"note" text,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exit_clearance_items_case_item_uq" UNIQUE("case_id","item_key"),
	CONSTRAINT "exit_clearance_items_status_ck" CHECK ("exit_clearance_items"."status" in ('pending', 'cleared', 'not_cleared')),
	CONSTRAINT "exit_clearance_items_note_ck" CHECK ("exit_clearance_items"."status" <> 'not_cleared' or "exit_clearance_items"."note" is not null)
);
--> statement-breakpoint
ALTER TABLE "exit_clearance_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "exit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"action" text NOT NULL,
	"actor_id" uuid,
	"restricted" boolean DEFAULT false NOT NULL,
	"comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "exit_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "exit_interviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"answers_enc" text NOT NULL,
	"questions_version" text,
	"recorded_by" uuid,
	"on_behalf" boolean DEFAULT false NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exit_interviews_case_uq" UNIQUE("case_id")
);
--> statement-breakpoint
ALTER TABLE "exit_interviews" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "exit_letters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"signer_user_id" uuid NOT NULL,
	"requested_by" uuid,
	"document_id" uuid,
	"signing_request_id" uuid,
	"signed_at" timestamp with time zone,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exit_letters_case_kind_uq" UNIQUE("case_id","kind"),
	CONSTRAINT "exit_letters_kind_ck" CHECK ("exit_letters"."kind" in ('relieving', 'experience')),
	CONSTRAINT "exit_letters_status_ck" CHECK ("exit_letters"."status" in ('queued', 'waiting_for_template', 'ready', 'signed'))
);
--> statement-breakpoint
ALTER TABLE "exit_letters" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "exit_case_changes" ADD CONSTRAINT "exit_case_changes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_case_changes" ADD CONSTRAINT "exit_case_changes_case_id_exit_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."exit_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_case_changes" ADD CONSTRAINT "exit_case_changes_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_case_changes" ADD CONSTRAINT "exit_case_changes_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_case_changes" ADD CONSTRAINT "exit_case_changes_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_cases" ADD CONSTRAINT "exit_cases_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_cases" ADD CONSTRAINT "exit_cases_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_cases" ADD CONSTRAINT "exit_cases_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_cases" ADD CONSTRAINT "exit_cases_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_cases" ADD CONSTRAINT "exit_cases_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_clearance_items" ADD CONSTRAINT "exit_clearance_items_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_clearance_items" ADD CONSTRAINT "exit_clearance_items_case_id_exit_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."exit_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_clearance_items" ADD CONSTRAINT "exit_clearance_items_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_clearance_items" ADD CONSTRAINT "exit_clearance_items_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_clearance_items" ADD CONSTRAINT "exit_clearance_items_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_events" ADD CONSTRAINT "exit_events_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_events" ADD CONSTRAINT "exit_events_case_id_exit_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."exit_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_events" ADD CONSTRAINT "exit_events_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_interviews" ADD CONSTRAINT "exit_interviews_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_interviews" ADD CONSTRAINT "exit_interviews_case_id_exit_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."exit_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_interviews" ADD CONSTRAINT "exit_interviews_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_interviews" ADD CONSTRAINT "exit_interviews_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_interviews" ADD CONSTRAINT "exit_interviews_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_letters" ADD CONSTRAINT "exit_letters_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_letters" ADD CONSTRAINT "exit_letters_case_id_exit_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."exit_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_letters" ADD CONSTRAINT "exit_letters_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_letters" ADD CONSTRAINT "exit_letters_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_letters" ADD CONSTRAINT "exit_letters_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "exit_case_changes_pending_uq" ON "exit_case_changes" USING btree ("case_id") WHERE "exit_case_changes"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "exit_cases_live_uq" ON "exit_cases" USING btree ("employment_id") WHERE "exit_cases"."stage" in ('proposed', 'pending', 'sent_back', 'approved', 'left');--> statement-breakpoint
CREATE UNIQUE INDEX "exit_cases_proposal_uq" ON "exit_cases" USING btree ("org_id","proposal_key") WHERE "exit_cases"."proposal_key" is not null;--> statement-breakpoint
CREATE INDEX "exit_cases_person_idx" ON "exit_cases" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "exit_events_case_idx" ON "exit_events" USING btree ("case_id");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "exit_case_changes" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("exit_case_changes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("exit_case_changes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "exit_cases" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("exit_cases"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("exit_cases"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "exit_clearance_items" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("exit_clearance_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("exit_clearance_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "exit_events" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("exit_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("exit_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "exit_interviews" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("exit_interviews"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("exit_interviews"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "exit_letters" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("exit_letters"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("exit_letters"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);