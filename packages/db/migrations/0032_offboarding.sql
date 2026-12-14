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
	"access_record" jsonb,
	"access_problem" text,
	"set_aside_by_case_id" uuid,
	"set_aside_on" date,
	"proposal_key" text,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exit_cases_stage_ck" CHECK ("exit_cases"."stage" in ('proposed', 'pending', 'sent_back', 'set_aside', 'approved', 'left', 'withdrawn', 'rejected', 'dismissed', 'reinstated')),
	CONSTRAINT "exit_cases_origin_ck" CHECK ("exit_cases"."origin" in ('employee', 'hr', 'proposed')),
	CONSTRAINT "exit_cases_release_ck" CHECK ("exit_cases"."release" in ('none', 'early_release', 'waiver', 'in_lieu')),
	CONSTRAINT "exit_cases_release_reason_ck" CHECK ("exit_cases"."release" = 'none' or "exit_cases"."release_reason" is not null),
	CONSTRAINT "exit_cases_access_ck" CHECK ("exit_cases"."access_state" in ('staff', 'former', 'disabled')),
	CONSTRAINT "exit_cases_access_problem_ck" CHECK ("exit_cases"."access_problem" is null or "exit_cases"."access_problem" in ('not_changed', 'only_administrator', 'former_access', 'not_closed', 'still_employed', 'changed_by_hand')),
	CONSTRAINT "exit_cases_rehire_ck" CHECK ("exit_cases"."rehire_status" is null or "exit_cases"."rehire_status" in ('eligible', 'not_eligible', 'conditional')),
	CONSTRAINT "exit_cases_dates_ck" CHECK ("exit_cases"."proposed_last_day" >= "exit_cases"."notice_start" or "exit_cases"."reason" in ('death', 'disablement')),
	CONSTRAINT "exit_cases_notice_ck" CHECK ("exit_cases"."notice_required_days" >= 0 and "exit_cases"."notice_required_days" <= 365),
	CONSTRAINT "exit_cases_set_aside_ck" CHECK (("exit_cases"."stage" = 'set_aside') = ("exit_cases"."set_aside_on" is not null)),
	CONSTRAINT "exit_cases_set_aside_by_ck" CHECK ("exit_cases"."set_aside_by_case_id" is null or "exit_cases"."set_aside_by_case_id" <> "exit_cases"."id")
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
ALTER TABLE "settlement_events" ADD COLUMN "received_on" date;--> statement-breakpoint
ALTER TABLE "settlement_events" ADD COLUMN "amount_enc" text;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "late_recovery_lines" jsonb;--> statement-breakpoint
ALTER TABLE "exit_case_changes" ADD CONSTRAINT "exit_case_changes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_case_changes" ADD CONSTRAINT "exit_case_changes_case_id_exit_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."exit_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_case_changes" ADD CONSTRAINT "exit_case_changes_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_case_changes" ADD CONSTRAINT "exit_case_changes_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_case_changes" ADD CONSTRAINT "exit_case_changes_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_cases" ADD CONSTRAINT "exit_cases_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_cases" ADD CONSTRAINT "exit_cases_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_cases" ADD CONSTRAINT "exit_cases_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_cases" ADD CONSTRAINT "exit_cases_person_user_id_users_id_fk" FOREIGN KEY ("person_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_cases" ADD CONSTRAINT "exit_cases_raised_by_users_id_fk" FOREIGN KEY ("raised_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_cases" ADD CONSTRAINT "exit_cases_approval_request_id_approval_requests_id_fk" FOREIGN KEY ("approval_request_id") REFERENCES "public"."approval_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_cases" ADD CONSTRAINT "exit_cases_settlement_id_settlements_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."settlements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_cases" ADD CONSTRAINT "exit_cases_set_aside_by_case_id_exit_cases_id_fk" FOREIGN KEY ("set_aside_by_case_id") REFERENCES "public"."exit_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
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
CREATE UNIQUE INDEX "exit_cases_set_aside_uq" ON "exit_cases" USING btree ("employment_id") WHERE "exit_cases"."stage" = 'set_aside';--> statement-breakpoint
CREATE UNIQUE INDEX "exit_cases_proposal_uq" ON "exit_cases" USING btree ("org_id","proposal_key") WHERE "exit_cases"."proposal_key" is not null;--> statement-breakpoint
CREATE INDEX "exit_cases_person_idx" ON "exit_cases" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "exit_events_case_idx" ON "exit_events" USING btree ("case_id");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "exit_case_changes" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("exit_case_changes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("exit_case_changes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "exit_cases" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("exit_cases"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("exit_cases"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "exit_clearance_items" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("exit_clearance_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("exit_clearance_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "exit_events" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("exit_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("exit_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "exit_interviews" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("exit_interviews"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("exit_interviews"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "exit_letters" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("exit_letters"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("exit_letters"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- Guards of WP-54 (hand-written, appended after the generated part). The trail is append-only; nothing is hard-deleted; a case moves only along
-- its stages, and who and which employment it is about change only while it is a proposal.
CREATE FUNCTION exit_cases_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE moves text[];
BEGIN
  IF OLD.stage IN ('withdrawn', 'rejected', 'dismissed') THEN
    RAISE EXCEPTION 'a closed exit case cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  -- A set-aside request stays as it was: only its link moves while it waits, and taking it up or
  -- withdrawing it writes only what those two write.
  IF OLD.stage = 'set_aside' THEN
    moves := CASE NEW.stage
      WHEN 'set_aside' THEN ARRAY['set_aside_by_case_id', 'set_aside_on']
      -- Taking up also settles the dates, the release, the seat and the sign-in as they are now.
      WHEN 'pending' THEN
        ARRAY['stage', 'set_aside_by_case_id', 'set_aside_on', 'approved_last_day', 'decided_at',
              'proposed_last_day', 'notice_start', 'notice_required_days', 'release',
              'release_reason', 'legal_entity_id', 'department_id', 'person_user_id']
      ELSE ARRAY['stage', 'set_aside_on', 'decided_at']
    END || ARRAY['updated_at', 'updated_by'];
    IF to_jsonb(NEW) - moves IS DISTINCT FROM to_jsonb(OLD) - moves THEN
      RAISE EXCEPTION 'a set-aside request cannot be rewritten' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.set_aside_by_case_id IS DISTINCT FROM OLD.set_aside_by_case_id
     AND NEW.set_aside_by_case_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM exit_cases r
        WHERE r.id = NEW.set_aside_by_case_id AND r.org_id = NEW.org_id
          AND r.employment_id = NEW.employment_id AND r.reason = 'resignation') THEN
    RAISE EXCEPTION 'a request steps aside only for a resignation of the same employment'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.stage <> OLD.stage AND NOT (
       (OLD.stage = 'proposed' AND NEW.stage IN ('pending', 'dismissed'))
    OR (OLD.stage = 'pending' AND NEW.stage IN ('approved', 'rejected', 'sent_back', 'withdrawn'))
    OR (OLD.stage = 'sent_back' AND NEW.stage IN ('pending', 'withdrawn'))
    OR (OLD.stage = 'approved' AND NEW.stage IN ('left', 'withdrawn', 'reinstated'))
    OR (OLD.stage = 'left' AND NEW.stage = 'reinstated')
    -- A request set aside for a resignation: resumed to its approver, or withdrawn.
    OR (OLD.stage IN ('pending', 'sent_back') AND NEW.stage = 'set_aside')
    OR (OLD.stage = 'set_aside' AND NEW.stage IN ('pending', 'withdrawn'))
  ) THEN
    RAISE EXCEPTION 'an exit case cannot move from % to %', OLD.stage, NEW.stage
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.stage <> 'proposed'
     AND (NEW.org_id, NEW.person_id, NEW.employment_id, NEW.reason, NEW.raised_on)
         IS DISTINCT FROM (OLD.org_id, OLD.person_id, OLD.employment_id, OLD.reason, OLD.raised_on) THEN
    RAISE EXCEPTION 'who, which employment and the kind of an exit cannot be changed'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.stage = 'left'
     AND (NEW.approved_last_day, NEW.release, NEW.notice_start, NEW.notice_required_days)
         IS DISTINCT FROM (OLD.approved_last_day, OLD.release, OLD.notice_start, OLD.notice_required_days) THEN
    RAISE EXCEPTION 'the notice of a person who has left cannot be changed'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER exit_cases_guard_ck
  BEFORE UPDATE ON exit_cases
  FOR EACH ROW EXECUTE FUNCTION exit_cases_guard();
--> statement-breakpoint
-- A sign-off belongs to an approved exit; only its status, note and signer change.
CREATE FUNCTION exit_clearance_items_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE parent text;
BEGIN
  IF (NEW.org_id, NEW.case_id, NEW.person_id, NEW.item_key, NEW.permission)
     IS DISTINCT FROM (OLD.org_id, OLD.case_id, OLD.person_id, OLD.item_key, OLD.permission) THEN
    RAISE EXCEPTION 'a clearance item cannot be moved or renamed' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.decided_by, NEW.decided_at) IS DISTINCT FROM (OLD.decided_by, OLD.decided_at)
     AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'who signed an item changes only with its status' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status OR NEW.note IS DISTINCT FROM OLD.note THEN
    SELECT stage INTO parent FROM exit_cases WHERE id = NEW.case_id;
    IF parent NOT IN ('approved', 'left') THEN
      RAISE EXCEPTION 'items are cleared only on an approved exit' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER exit_clearance_items_guard_ck
  BEFORE UPDATE ON exit_clearance_items
  FOR EACH ROW EXECUTE FUNCTION exit_clearance_items_guard();
--> statement-breakpoint
-- A letter moves forward only; a signed letter is history.
CREATE FUNCTION exit_letters_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'signed' THEN
    RAISE EXCEPTION 'a signed letter cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'queued' AND NEW.status IN ('waiting_for_template', 'ready'))
    OR (OLD.status = 'waiting_for_template' AND NEW.status = 'ready')
    OR (OLD.status = 'ready' AND NEW.status = 'signed')
  ) THEN
    RAISE EXCEPTION 'a letter cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.case_id, NEW.person_id, NEW.kind, NEW.signer_user_id)
     IS DISTINCT FROM (OLD.case_id, OLD.person_id, OLD.kind, OLD.signer_user_id) THEN
    RAISE EXCEPTION 'whose letter and who signs it cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER exit_letters_guard_ck
  BEFORE UPDATE ON exit_letters
  FOR EACH ROW EXECUTE FUNCTION exit_letters_guard();
--> statement-breakpoint
-- A decided change request is history.
CREATE FUNCTION exit_case_changes_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'a decided exit change cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER exit_case_changes_guard_ck
  BEFORE UPDATE ON exit_case_changes
  FOR EACH ROW EXECUTE FUNCTION exit_case_changes_guard();
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON exit_events, exit_interviews FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON exit_cases, exit_case_changes, exit_clearance_items, exit_letters FROM solarhr_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION settlements_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  allowed boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'A settlement starts as a draft' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.person_id <> OLD.person_id OR NEW.employment_id <> OLD.employment_id
     OR NEW.legal_entity_id <> OLD.legal_entity_id THEN
    RAISE EXCEPTION 'A settlement keeps its person, employment and legal entity' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status THEN
    allowed := CASE OLD.status
      WHEN 'draft' THEN NEW.status IN ('verifying', 'cancelled')
      WHEN 'verifying' THEN NEW.status IN ('verified', 'draft')
      WHEN 'verified' THEN NEW.status IN ('approved', 'draft')
      WHEN 'approved' THEN NEW.status IN ('paid', 'draft')
      ELSE false
    END;
    IF NOT allowed THEN
      RAISE EXCEPTION 'A settlement cannot move from % to %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF OLD.status <> 'draft' AND (
       NEW.input_enc IS DISTINCT FROM OLD.input_enc
    OR NEW.result_enc IS DISTINCT FROM OLD.result_enc
    OR NEW.result_status IS DISTINCT FROM OLD.result_status
    OR NEW.fingerprint IS DISTINCT FROM OLD.fingerprint
    OR NEW.last_working_day <> OLD.last_working_day
    OR NEW.reason <> OLD.reason
    OR NEW.notice_required_days <> OLD.notice_required_days
    OR NEW.notice_served_days <> OLD.notice_served_days
    OR NEW.fixed_term <> OLD.fixed_term) THEN
    RAISE EXCEPTION 'The figures of a settlement change only in draft' USING ERRCODE = 'check_violation';
  END IF;
  -- WP-54: a paid settlement becomes recoverable only as an asset recovery approved after it is recorded.
  -- Those lines are only added at the end, each whole, on a row that stays paid and is recoverable.
  IF NEW.late_recovery_lines IS DISTINCT FROM OLD.late_recovery_lines THEN
    IF OLD.status <> 'paid' OR NEW.status <> 'paid' OR NOT NEW.recoverable
       OR NEW.late_recovery_lines IS NULL OR jsonb_typeof(NEW.late_recovery_lines) <> 'array'
       OR jsonb_array_length(NEW.late_recovery_lines)
          <= jsonb_array_length(coalesce(OLD.late_recovery_lines, '[]'::jsonb))
       OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(coalesce(OLD.late_recovery_lines, '[]'::jsonb))
                  WITH ORDINALITY AS kept(line, pos)
          WHERE NEW.late_recovery_lines -> (kept.pos::int - 1) IS DISTINCT FROM kept.line)
       -- A line is there once.
       OR (SELECT count(*) <> count(DISTINCT every.line ->> 'lineId')
             FROM jsonb_array_elements(NEW.late_recovery_lines) AS every(line))
       OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(NEW.late_recovery_lines) WITH ORDINALITY AS added(line, pos)
          WHERE added.pos > jsonb_array_length(coalesce(OLD.late_recovery_lines, '[]'::jsonb))
            AND (jsonb_typeof(added.line) <> 'object'
                 OR jsonb_typeof(added.line -> 'lineId') IS DISTINCT FROM 'string'
                 OR jsonb_typeof(added.line -> 'amountEnc') IS DISTINCT FROM 'string'
                 OR jsonb_typeof(added.line -> 'approvedAt') IS DISTINCT FROM 'string'))
    THEN
      RAISE EXCEPTION 'Late recoveries are only added to a paid settlement' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- The one transition it allows: paid, not recoverable, becomes recoverable as a line is added.
  IF OLD.status <> 'draft' AND NEW.recoverable IS DISTINCT FROM OLD.recoverable AND NOT (
       OLD.status = 'paid' AND NEW.status = 'paid' AND NOT OLD.recoverable AND NEW.recoverable
       AND NEW.late_recovery_lines IS DISTINCT FROM OLD.late_recovery_lines) THEN
    RAISE EXCEPTION 'The figures of a settlement change only in draft' USING ERRCODE = 'check_violation';
  END IF;
  -- Reopening (approved -> draft) clears the approvals; nothing else may touch them once approved.
  IF OLD.status IN ('approved', 'paid') AND NOT (OLD.status = 'approved' AND NEW.status = 'draft') AND (
       NEW.approved_digest IS DISTINCT FROM OLD.approved_digest
    OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
    OR NEW.verified_by IS DISTINCT FROM OLD.verified_by
    OR NEW.prepared_by IS DISTINCT FROM OLD.prepared_by) THEN
    RAISE EXCEPTION 'An approved settlement cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'paid' AND (
       NEW.paid_run_id IS DISTINCT FROM OLD.paid_run_id
    OR NEW.paid_on IS DISTINCT FROM OLD.paid_on
    OR NEW.on_hold IS DISTINCT FROM OLD.on_hold) THEN
    RAISE EXCEPTION 'A paid settlement cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.prepared_by IS NOT NULL AND NEW.prepared_by IS DISTINCT FROM OLD.prepared_by
     AND NEW.prepared_by = NEW.person_user_id THEN
    RAISE EXCEPTION 'Nobody prepares their own settlement' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.verified_by IS NOT NULL AND NEW.verified_by IS DISTINCT FROM OLD.verified_by
     AND (NEW.verified_by = NEW.prepared_by OR NEW.verified_by = NEW.person_user_id) THEN
    RAISE EXCEPTION 'The verifier of a settlement is not its preparer or the leaver' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.approved_by IS NOT NULL AND NEW.approved_by IS DISTINCT FROM OLD.approved_by
     AND (NEW.approved_by = NEW.prepared_by OR NEW.approved_by = NEW.verified_by
          OR NEW.approved_by = NEW.person_user_id) THEN
    RAISE EXCEPTION 'The approver of a settlement did not prepare or verify it and is not the leaver' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'verified' AND NEW.verified_by IS NULL THEN
    RAISE EXCEPTION 'A verified settlement names its verifier' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'approved' AND (NEW.approved_by IS NULL OR NEW.approved_digest IS NULL) THEN
    RAISE EXCEPTION 'An approved settlement names its approver and its figures' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'paid' AND (NEW.paid_run_id IS NULL OR NEW.paid_on IS NULL) THEN
    RAISE EXCEPTION 'A paid settlement names the run that paid it and the date' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
