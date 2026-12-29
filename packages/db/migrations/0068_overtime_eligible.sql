CREATE TABLE "attendance_rest_days" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"worked_on" date NOT NULL,
	"taken_on" date NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_rest_days_after_ck" CHECK ("attendance_rest_days"."taken_on" > "attendance_rest_days"."worked_on")
);
--> statement-breakpoint
ALTER TABLE "attendance_rest_days" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "period_close_register_verifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"period_id" uuid NOT NULL,
	"verified_by" uuid NOT NULL,
	"entries" jsonb NOT NULL,
	"hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "period_close_register_verifications" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "settlement_overtime_owed" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"settlement_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"minutes" integer NOT NULL,
	"days" integer NOT NULL,
	"wages_enc" text NOT NULL,
	"paid_run_id" uuid,
	"paid_at" timestamp with time zone,
	"adjusted_at" timestamp with time zone,
	"adjustment_ref" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settlement_overtime_owed_uq" UNIQUE("settlement_id","period_from")
);
--> statement-breakpoint
ALTER TABLE "settlement_overtime_owed" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance_duty_requests" DROP CONSTRAINT "attendance_duty_requests_status_ck";--> statement-breakpoint
ALTER TABLE "statutory_register_files" DROP CONSTRAINT "statutory_register_files_kind_ck";--> statement-breakpoint
ALTER TABLE "statutory_register_templates" DROP CONSTRAINT "statutory_register_templates_kind_ck";--> statement-breakpoint
DROP INDEX "attendance_duty_requests_open_uq";--> statement-breakpoint
ALTER TABLE "attendance_duty_requests" ADD COLUMN "asked_by" text DEFAULT 'worker' NOT NULL;--> statement-breakpoint
ALTER TABLE "attendance_duty_requests" ADD COLUMN "consent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "attendance_duty_requests" ADD COLUMN "declined_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "period_close_overtime" ADD COLUMN "statutory_work" jsonb DEFAULT null;--> statement-breakpoint
ALTER TABLE "period_close_snapshot_people" ADD COLUMN "overtime_statutory" jsonb DEFAULT null;--> statement-breakpoint
ALTER TABLE "period_close_snapshots" ADD COLUMN "overtime_register" jsonb;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "overtime_choice" text;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "overtime_choice_by" uuid;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "overtime_choice_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "attendance_rest_days" ADD CONSTRAINT "attendance_rest_days_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_rest_days" ADD CONSTRAINT "attendance_rest_days_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_register_verifications" ADD CONSTRAINT "period_close_register_verifications_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_close_register_verifications" ADD CONSTRAINT "period_close_register_verifications_period_id_period_close_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."period_close_periods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_overtime_owed" ADD CONSTRAINT "settlement_overtime_owed_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_overtime_owed" ADD CONSTRAINT "settlement_overtime_owed_settlement_id_settlements_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."settlements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_overtime_owed" ADD CONSTRAINT "settlement_overtime_owed_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_rest_days_worked_uq" ON "attendance_rest_days" USING btree ("org_id","person_id","worked_on") WHERE "attendance_rest_days"."cancelled_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_rest_days_taken_uq" ON "attendance_rest_days" USING btree ("org_id","person_id","taken_on") WHERE "attendance_rest_days"."cancelled_at" is null;--> statement-breakpoint
CREATE INDEX "period_close_register_verifications_period_idx" ON "period_close_register_verifications" USING btree ("org_id","period_id","created_at");--> statement-breakpoint
CREATE INDEX "settlement_overtime_owed_person_idx" ON "settlement_overtime_owed" USING btree ("org_id","person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_duty_requests_open_uq" ON "attendance_duty_requests" USING btree ("org_id","person_id","work_date","kind") WHERE "attendance_duty_requests"."status" in ('proposed', 'pending', 'approved', 'sent_back');--> statement-breakpoint
ALTER TABLE "attendance_duty_requests" ADD CONSTRAINT "attendance_duty_requests_asked_by_ck" CHECK ("attendance_duty_requests"."asked_by" in ('worker', 'manager'));--> statement-breakpoint
ALTER TABLE "attendance_duty_requests" ADD CONSTRAINT "attendance_duty_requests_status_ck" CHECK ("attendance_duty_requests"."status" in ('proposed', 'pending', 'approved', 'rejected', 'withdrawn', 'sent_back', 'declined'));--> statement-breakpoint
ALTER TABLE "statutory_register_files" ADD CONSTRAINT "statutory_register_files_kind_ck" CHECK ("statutory_register_files"."kind" in ('wage', 'attendance', 'deductions', 'leave', 'overtime'));--> statement-breakpoint
ALTER TABLE "statutory_register_templates" ADD CONSTRAINT "statutory_register_templates_kind_ck" CHECK ("statutory_register_templates"."kind" in ('wage', 'attendance', 'deductions', 'leave', 'overtime'));--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_rest_days" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_rest_days"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_rest_days"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "period_close_register_verifications" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("period_close_register_verifications"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("period_close_register_verifications"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "settlement_overtime_owed" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("settlement_overtime_owed"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("settlement_overtime_owed"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- A request a worker raised was their consent to the work.
UPDATE attendance_duty_requests SET consent_at = created_at WHERE consent_at IS NULL;
--> statement-breakpoint
-- As before, and now: work a manager proposes counts only once the worker accepts it themself; what
-- the manager cannot do is consent for them. A refusal is final and recorded.
CREATE OR REPLACE FUNCTION attendance_duty_requests_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user <> 'solarhr_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT ((NEW.asked_by = 'worker' AND NEW.status = 'pending')
            OR (NEW.asked_by = 'manager' AND NEW.status = 'proposed' AND NEW.consent_at IS NULL)) THEN
      RAISE EXCEPTION 'attendance_duty_requests: a request starts pending, a proposal unaccepted'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('rejected', 'withdrawn', 'declined')
     OR (OLD.status = 'approved'
         AND (NEW.status <> 'withdrawn' OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
              OR NEW.work_start_at IS DISTINCT FROM OLD.work_start_at
              OR NEW.late IS DISTINCT FROM OLD.late)) THEN
    RAISE EXCEPTION 'attendance_duty_requests: a decided request does not change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.org_id, NEW.person_id, NEW.legal_entity_id, NEW.department_id, NEW.work_date, NEW.kind,
      NEW.planned_minutes, NEW.reason, NEW.created_by, NEW.asked_by)
     IS DISTINCT FROM
     (OLD.org_id, OLD.person_id, OLD.legal_entity_id, OLD.department_id, OLD.work_date, OLD.kind,
      OLD.planned_minutes, OLD.reason, OLD.created_by, OLD.asked_by) THEN
    RAISE EXCEPTION 'attendance_duty_requests: what a request asks does not change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.consent_at IS NOT NULL AND NEW.consent_at IS DISTINCT FROM OLD.consent_at THEN
    RAISE EXCEPTION 'attendance_duty_requests: consent once given stays'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.consent_at IS NULL AND NEW.consent_at IS NOT NULL AND OLD.asked_by = 'manager'
     AND (NEW.updated_by IS NULL OR NEW.updated_by = OLD.created_by) THEN
    RAISE EXCEPTION 'attendance_duty_requests: only the worker consents'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = 'declined' AND (OLD.status <> 'proposed' OR NEW.declined_at IS NULL) THEN
    RAISE EXCEPTION 'attendance_duty_requests: only a proposal is declined'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = 'proposed' AND OLD.status <> 'proposed' THEN
    RAISE EXCEPTION 'attendance_duty_requests: a request does not go back to a proposal'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Lateness is only ever found, never taken back.
  IF NEW.late IS DISTINCT FROM OLD.late
     AND NOT (NEW.late AND OLD.status IN ('proposed', 'pending')) THEN
    RAISE EXCEPTION 'attendance_duty_requests: a request stays late'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IN ('pending', 'approved') AND OLD.status = 'proposed' AND NEW.consent_at IS NULL THEN
    RAISE EXCEPTION 'attendance_duty_requests: a proposal waits for the worker'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = 'approved' AND (NEW.consent_at IS NULL OR NEW.updated_by IS NULL
                                  OR OLD.created_by IS NULL OR NEW.updated_by = OLD.created_by) THEN
    RAISE EXCEPTION 'attendance_duty_requests: extra work is approved by a second user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- A rest day given is recorded once and never deleted: a mistake is cancelled and given again.
REVOKE DELETE, TRUNCATE ON attendance_rest_days FROM solarhr_app;
--> statement-breakpoint
CREATE FUNCTION attendance_rest_days_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user <> 'solarhr_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.cancelled_at IS NOT NULL THEN
      RAISE EXCEPTION 'attendance_rest_days: a rest day starts given'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.cancelled_at IS NOT NULL OR NEW.cancelled_at IS NULL OR NEW.cancelled_by IS NULL
     OR (NEW.org_id, NEW.person_id, NEW.legal_entity_id, NEW.department_id, NEW.worked_on,
         NEW.taken_on, NEW.created_by)
        IS DISTINCT FROM
        (OLD.org_id, OLD.person_id, OLD.legal_entity_id, OLD.department_id, OLD.worked_on,
         OLD.taken_on, OLD.created_by) THEN
    RAISE EXCEPTION 'attendance_rest_days: a rest day given is only cancelled'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER attendance_rest_days_guard BEFORE INSERT OR UPDATE ON attendance_rest_days
  FOR EACH ROW EXECUTE FUNCTION attendance_rest_days_guard();
--> statement-breakpoint
-- What HR verified stays as verified.
REVOKE UPDATE, DELETE, TRUNCATE ON period_close_register_verifications FROM solarhr_app;
--> statement-breakpoint
-- Extra work a settlement left out is owed until a run pays it: recorded and replaced only while the
-- settlement is a draft, then only marked paid, once. It cannot be quietly removed.
REVOKE TRUNCATE ON settlement_overtime_owed FROM solarhr_app;
--> statement-breakpoint
CREATE FUNCTION settlement_overtime_owed_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  state text;
BEGIN
  IF current_user <> 'solarhr_app' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'UPDATE' THEN
    -- paid_at set with a run: paid by it. Set alone: closed by HR as settled by adjustment. A paid
    -- row's date moves only later, when HR settles what the month holds beyond what was paid.
    IF NEW.paid_at IS NULL
       -- Paid by a run, or settled by hand saying what paid it: one of the two.
       OR (OLD.paid_at IS NULL AND (NEW.paid_run_id IS NULL) <> (NEW.adjusted_at IS NOT NULL))
       OR (OLD.paid_at IS NOT NULL
           AND (OLD.paid_run_id IS NULL OR NEW.paid_run_id IS DISTINCT FROM OLD.paid_run_id
                OR NEW.paid_at <= OLD.paid_at OR NEW.adjusted_at IS NULL))
       OR (NEW.adjusted_at IS NULL) <> (NEW.adjustment_ref IS NULL)
       OR (NEW.org_id, NEW.settlement_id, NEW.person_id, NEW.legal_entity_id, NEW.period_from,
           NEW.period_to, NEW.minutes, NEW.days, NEW.wages_enc)
          IS DISTINCT FROM
          (OLD.org_id, OLD.settlement_id, OLD.person_id, OLD.legal_entity_id, OLD.period_from,
           OLD.period_to, OLD.minutes, OLD.days, OLD.wages_enc) THEN
      RAISE EXCEPTION 'settlement_overtime_owed: what is owed is only marked paid, once'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  -- A row with no hours goes once its month has closed with nothing to pay.
  IF TG_OP = 'DELETE' AND OLD.minutes = 0 AND OLD.paid_at IS NULL AND EXISTS (
       SELECT 1 FROM period_close_periods p
        WHERE p.org_id = OLD.org_id AND p.legal_entity_id = OLD.legal_entity_id
          AND p.from_date = OLD.period_from AND p.status = 'closed') THEN
    RETURN OLD;
  END IF;
  SELECT status INTO state FROM settlements WHERE id = COALESCE(NEW.settlement_id, OLD.settlement_id);
  IF state IS DISTINCT FROM 'draft'
     OR (TG_OP = 'DELETE' AND OLD.paid_at IS NOT NULL)
     OR (TG_OP = 'INSERT' AND (NEW.paid_at IS NOT NULL OR NEW.paid_run_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'settlement_overtime_owed: changes only with a draft settlement'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
--> statement-breakpoint
CREATE TRIGGER settlement_overtime_owed_guard BEFORE INSERT OR UPDATE OR DELETE ON settlement_overtime_owed
  FOR EACH ROW EXECUTE FUNCTION settlement_overtime_owed_guard();
