CREATE TABLE "absence_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"stage" text DEFAULT 'open' NOT NULL,
	"source" text NOT NULL,
	"opened_on" date NOT NULL,
	"opened_by" uuid,
	"last_attended_on" date NOT NULL,
	"absent_from" date NOT NULL,
	"notice_plan" jsonb NOT NULL,
	"policy_version_id" text NOT NULL,
	"terms" jsonb NOT NULL,
	"confirmed_last_day" date,
	"last_day_reason" text,
	"resignation_reply_id" uuid,
	"outcome" text,
	"outcome_on" date,
	"note" text,
	"proposed_by" uuid,
	"approval_request_id" uuid,
	"exit_case_id" uuid,
	"closed_on" date,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "absence_cases_stage_ck" CHECK ("absence_cases"."stage" in ('open', 'deciding', 'returned', 'resigned', 'abandoned', 'superseded')),
	CONSTRAINT "absence_cases_source_ck" CHECK ("absence_cases"."source" in ('alert', 'manual')),
	CONSTRAINT "absence_cases_outcome_ck" CHECK ("absence_cases"."outcome" is null or "absence_cases"."outcome" in ('returned', 'resigned', 'abandoned')),
	CONSTRAINT "absence_cases_dates_ck" CHECK ("absence_cases"."absent_from" > "absence_cases"."last_attended_on"),
	CONSTRAINT "absence_cases_last_day_ck" CHECK ("absence_cases"."confirmed_last_day" is null or "absence_cases"."confirmed_last_day" >= "absence_cases"."last_attended_on")
);
--> statement-breakpoint
ALTER TABLE "absence_cases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "absence_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"dispatch_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"on_date" date NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "absence_deliveries_dispatch_uq" UNIQUE("dispatch_id"),
	CONSTRAINT "absence_deliveries_outcome_ck" CHECK ("absence_deliveries"."outcome" in ('delivered', 'returned'))
);
--> statement-breakpoint
ALTER TABLE "absence_deliveries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "absence_dispatches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"notice_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"address_enc" text NOT NULL,
	"sent_on" date NOT NULL,
	"tracking_number" text,
	"witness" text,
	"proof_document_id" uuid,
	"queued_count" integer,
	"proof_version_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "absence_dispatches_channel_ck" CHECK ("absence_dispatches"."channel" in ('email', 'registered_post', 'by_hand')),
	CONSTRAINT "absence_dispatches_post_ck" CHECK ("absence_dispatches"."channel" <> 'registered_post' or ("absence_dispatches"."tracking_number" is not null and "absence_dispatches"."proof_document_id" is not null)),
	CONSTRAINT "absence_dispatches_hand_ck" CHECK ("absence_dispatches"."channel" <> 'by_hand' or "absence_dispatches"."witness" is not null)
);
--> statement-breakpoint
ALTER TABLE "absence_dispatches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "absence_enquiries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"held_on" date NOT NULL,
	"held_by" text NOT NULL,
	"attended" boolean NOT NULL,
	"response_enc" text,
	"finding_enc" text NOT NULL,
	"document_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"charge_sheet_document_id" uuid,
	"charge_sheet_version_id" uuid,
	"charge_sheet_on" date,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "absence_enquiries_charge_sheet_ck" CHECK (("absence_enquiries"."charge_sheet_document_id" is null) = ("absence_enquiries"."charge_sheet_on" is null)
        and ("absence_enquiries"."charge_sheet_document_id" is null) = ("absence_enquiries"."charge_sheet_version_id" is null)
        and ("absence_enquiries"."charge_sheet_on" is null or "absence_enquiries"."charge_sheet_on" <= "absence_enquiries"."held_on"))
);
--> statement-breakpoint
ALTER TABLE "absence_enquiries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "absence_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"action" text NOT NULL,
	"actor_id" uuid,
	"restricted" boolean DEFAULT true NOT NULL,
	"comment" text,
	"document_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "absence_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "absence_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"step" integer NOT NULL,
	"template" text NOT NULL,
	"status" text DEFAULT 'preparing' NOT NULL,
	"failure_reason" text,
	"document_id" uuid,
	"version_id" uuid,
	"made_on" date,
	"reply_due_on" date,
	"created_by" uuid,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "absence_notices_step_uq" UNIQUE("case_id","step"),
	CONSTRAINT "absence_notices_template_ck" CHECK ("absence_notices"."template" in ('first', 'reminder', 'final')),
	CONSTRAINT "absence_notices_status_ck" CHECK ("absence_notices"."status" in ('preparing', 'ready', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "absence_notices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "absence_pay_choices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"month" date NOT NULL,
	"choice" text NOT NULL,
	"reason" text NOT NULL,
	"chosen_by" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"approval_request_id" uuid,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "absence_pay_choices_choice_ck" CHECK ("absence_pay_choices"."choice" in ('pay_worked', 'leave_out')),
	CONSTRAINT "absence_pay_choices_status_ck" CHECK ("absence_pay_choices"."status" in ('pending', 'approved', 'rejected', 'withdrawn', 'superseded'))
);
--> statement-breakpoint
ALTER TABLE "absence_pay_choices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "absence_replies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"received_on" date NOT NULL,
	"way" text NOT NULL,
	"text_enc" text NOT NULL,
	"document_id" uuid,
	"version_id" uuid,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "absence_replies_way_ck" CHECK ("absence_replies"."way" in ('self', 'post', 'hand', 'email', 'phone'))
);
--> statement-breakpoint
ALTER TABLE "absence_replies" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "settlements" DROP CONSTRAINT "settlements_reason_ck";--> statement-breakpoint
ALTER TABLE "exit_letters" DROP CONSTRAINT "exit_letters_kind_ck";--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "notice_extra_days" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "notice_waived_days" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "notice_extra_decision" text;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "notice_extra_reason" text;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "notice_extra_by" uuid;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "notice_extra_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "exit_cases" ADD COLUMN "notice_unserved" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "exit_cases" ADD COLUMN "notice_by_attendance" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "exit_cases" ADD COLUMN "notice_served_at_approval" integer;--> statement-breakpoint
ALTER TABLE "absence_cases" ADD CONSTRAINT "absence_cases_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_cases" ADD CONSTRAINT "absence_cases_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_cases" ADD CONSTRAINT "absence_cases_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_cases" ADD CONSTRAINT "absence_cases_opened_by_users_id_fk" FOREIGN KEY ("opened_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_cases" ADD CONSTRAINT "absence_cases_proposed_by_users_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_cases" ADD CONSTRAINT "absence_cases_approval_request_id_approval_requests_id_fk" FOREIGN KEY ("approval_request_id") REFERENCES "public"."approval_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_cases" ADD CONSTRAINT "absence_cases_exit_case_id_exit_cases_id_fk" FOREIGN KEY ("exit_case_id") REFERENCES "public"."exit_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_cases" ADD CONSTRAINT "absence_cases_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_cases" ADD CONSTRAINT "absence_cases_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_deliveries" ADD CONSTRAINT "absence_deliveries_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_deliveries" ADD CONSTRAINT "absence_deliveries_case_id_absence_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."absence_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_deliveries" ADD CONSTRAINT "absence_deliveries_dispatch_id_absence_dispatches_id_fk" FOREIGN KEY ("dispatch_id") REFERENCES "public"."absence_dispatches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_deliveries" ADD CONSTRAINT "absence_deliveries_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_dispatches" ADD CONSTRAINT "absence_dispatches_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_dispatches" ADD CONSTRAINT "absence_dispatches_case_id_absence_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."absence_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_dispatches" ADD CONSTRAINT "absence_dispatches_notice_id_absence_notices_id_fk" FOREIGN KEY ("notice_id") REFERENCES "public"."absence_notices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_dispatches" ADD CONSTRAINT "absence_dispatches_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_enquiries" ADD CONSTRAINT "absence_enquiries_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_enquiries" ADD CONSTRAINT "absence_enquiries_case_id_absence_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."absence_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_enquiries" ADD CONSTRAINT "absence_enquiries_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_events" ADD CONSTRAINT "absence_events_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_events" ADD CONSTRAINT "absence_events_case_id_absence_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."absence_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_events" ADD CONSTRAINT "absence_events_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_notices" ADD CONSTRAINT "absence_notices_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_notices" ADD CONSTRAINT "absence_notices_case_id_absence_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."absence_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_notices" ADD CONSTRAINT "absence_notices_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_notices" ADD CONSTRAINT "absence_notices_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_notices" ADD CONSTRAINT "absence_notices_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_pay_choices" ADD CONSTRAINT "absence_pay_choices_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_pay_choices" ADD CONSTRAINT "absence_pay_choices_case_id_absence_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."absence_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_pay_choices" ADD CONSTRAINT "absence_pay_choices_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_pay_choices" ADD CONSTRAINT "absence_pay_choices_approval_request_id_approval_requests_id_fk" FOREIGN KEY ("approval_request_id") REFERENCES "public"."approval_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_pay_choices" ADD CONSTRAINT "absence_pay_choices_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_pay_choices" ADD CONSTRAINT "absence_pay_choices_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_replies" ADD CONSTRAINT "absence_replies_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_replies" ADD CONSTRAINT "absence_replies_case_id_absence_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."absence_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_replies" ADD CONSTRAINT "absence_replies_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "absence_cases_live_uq" ON "absence_cases" USING btree ("employment_id") WHERE "absence_cases"."stage" in ('open', 'deciding');--> statement-breakpoint
CREATE INDEX "absence_cases_person_idx" ON "absence_cases" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "absence_dispatches_case_idx" ON "absence_dispatches" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "absence_enquiries_case_idx" ON "absence_enquiries" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "absence_events_case_idx" ON "absence_events" USING btree ("case_id");--> statement-breakpoint
CREATE UNIQUE INDEX "absence_pay_choices_pending_uq" ON "absence_pay_choices" USING btree ("case_id","month") WHERE "absence_pay_choices"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "absence_pay_choices_approved_uq" ON "absence_pay_choices" USING btree ("case_id","month") WHERE "absence_pay_choices"."status" = 'approved';--> statement-breakpoint
CREATE INDEX "absence_replies_case_idx" ON "absence_replies" USING btree ("case_id");--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_reason_ck" CHECK ("settlements"."reason" in ('resignation', 'termination', 'retrenchment', 'dismissal', 'retirement', 'end_of_contract', 'death', 'disablement', 'abandonment'));--> statement-breakpoint
ALTER TABLE "exit_letters" ADD CONSTRAINT "exit_letters_kind_ck" CHECK ("exit_letters"."kind" in ('relieving', 'experience', 'termination'));--> statement-breakpoint
CREATE POLICY "org_isolation" ON "absence_cases" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("absence_cases"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("absence_cases"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "absence_deliveries" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("absence_deliveries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("absence_deliveries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "absence_dispatches" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("absence_dispatches"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("absence_dispatches"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "absence_enquiries" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("absence_enquiries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("absence_enquiries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "absence_events" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("absence_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("absence_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "absence_notices" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("absence_notices"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("absence_notices"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "absence_pay_choices" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("absence_pay_choices"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("absence_pay_choices"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "absence_replies" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("absence_replies"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("absence_replies"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- Guards of the absence cases (hand-written, appended after the generated part). The trail, the
-- dispatches, the replies and HR's pay choices are records of what was done: nothing is hard-deleted,
-- dispatches, replies and the trail are append-only, and a closed case cannot be rewritten.
CREATE FUNCTION absence_cases_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.stage NOT IN ('open', 'deciding') THEN
    RAISE EXCEPTION 'a closed absence case cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.org_id, NEW.person_id, NEW.employment_id, NEW.opened_on, NEW.last_attended_on,
      NEW.absent_from, NEW.notice_plan, NEW.terms)
     IS DISTINCT FROM (OLD.org_id, OLD.person_id, OLD.employment_id, OLD.opened_on,
      OLD.last_attended_on, OLD.absent_from, OLD.notice_plan, OLD.terms) THEN
    RAISE EXCEPTION 'who a case is about and its dates cannot be changed'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER absence_cases_guard_ck
  BEFORE UPDATE ON absence_cases
  FOR EACH ROW EXECUTE FUNCTION absence_cases_guard();
--> statement-breakpoint
-- A notice gets its letter once and its reply date once.
CREATE FUNCTION absence_notices_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.org_id, NEW.case_id, NEW.person_id, NEW.step, NEW.template)
     IS DISTINCT FROM (OLD.org_id, OLD.case_id, OLD.person_id, OLD.step, OLD.template)
     OR (OLD.document_id IS NOT NULL AND (NEW.document_id, NEW.version_id, NEW.made_on)
         IS DISTINCT FROM (OLD.document_id, OLD.version_id, OLD.made_on))
     OR (OLD.reply_due_on IS NOT NULL AND NEW.reply_due_on IS DISTINCT FROM OLD.reply_due_on) THEN
    RAISE EXCEPTION 'a notice cannot be rewritten' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER absence_notices_guard_ck
  BEFORE UPDATE ON absence_notices
  FOR EACH ROW EXECUTE FUNCTION absence_notices_guard();
--> statement-breakpoint
-- Nothing is sent before its letter exists: a notice cannot be dated back to before it was made.
CREATE FUNCTION absence_dispatches_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE made date;
BEGIN
  SELECT made_on INTO made FROM absence_notices
   WHERE id = NEW.notice_id AND case_id = NEW.case_id AND org_id = NEW.org_id;
  IF made IS NULL OR NEW.sent_on < made THEN
    RAISE EXCEPTION 'a notice cannot have been sent before its letter was made'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER absence_dispatches_guard_ck
  BEFORE INSERT ON absence_dispatches
  FOR EACH ROW EXECUTE FUNCTION absence_dispatches_guard();
--> statement-breakpoint
-- A pay choice is what was asked; its approval may only decide it, and an approved one may only be
-- replaced by a later one.
CREATE FUNCTION absence_pay_choices_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.org_id, NEW.case_id, NEW.person_id, NEW.month, NEW.choice, NEW.reason, NEW.chosen_by)
     IS DISTINCT FROM (OLD.org_id, OLD.case_id, OLD.person_id, OLD.month, OLD.choice, OLD.reason,
      OLD.chosen_by) THEN
    RAISE EXCEPTION 'a pay choice cannot be rewritten' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected', 'withdrawn'))
    OR (OLD.status = 'approved' AND NEW.status = 'superseded')
  ) THEN
    RAISE EXCEPTION 'a pay choice cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER absence_pay_choices_guard_ck
  BEFORE UPDATE ON absence_pay_choices
  FOR EACH ROW EXECUTE FUNCTION absence_pay_choices_guard();
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON absence_events, absence_dispatches, absence_replies, absence_deliveries, absence_enquiries FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON absence_cases, absence_notices, absence_pay_choices FROM solarhr_app;
