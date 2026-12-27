ALTER TYPE "public"."company_change_subject" ADD VALUE 'setting';--> statement-breakpoint
CREATE TABLE "person_overtime_classes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"overtime_class" text NOT NULL,
	"effective_from" date NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "person_overtime_classes_class_ck" CHECK ("person_overtime_classes"."overtime_class" in ('eligible', 'exempt')),
	CONSTRAINT "person_overtime_classes_status_ck" CHECK ("person_overtime_classes"."status" in ('pending', 'approved', 'rejected', 'withdrawn'))
);
--> statement-breakpoint
ALTER TABLE "person_overtime_classes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_duty_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"work_date" date NOT NULL,
	"kind" text NOT NULL,
	"planned_minutes" integer NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"late" boolean DEFAULT false NOT NULL,
	"work_start_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_duty_requests_kind_ck" CHECK ("attendance_duty_requests"."kind" in ('overtime', 'off_day')),
	CONSTRAINT "attendance_duty_requests_minutes_ck" CHECK ("attendance_duty_requests"."planned_minutes" between 1 and 1440),
	CONSTRAINT "attendance_duty_requests_status_ck" CHECK ("attendance_duty_requests"."status" in ('pending', 'approved', 'rejected', 'withdrawn', 'sent_back'))
);
--> statement-breakpoint
ALTER TABLE "attendance_duty_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance_holiday_claims" ADD COLUMN "duty_request_id" uuid;--> statement-breakpoint
ALTER TABLE "leave_settings" ADD COLUMN "comp_off_credit_days" integer;--> statement-breakpoint
ALTER TABLE "period_close_snapshot_people" ADD COLUMN "overtime_class" text;--> statement-breakpoint
ALTER TABLE "person_overtime_classes" ADD CONSTRAINT "person_overtime_classes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_overtime_classes" ADD CONSTRAINT "person_overtime_classes_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_duty_requests" ADD CONSTRAINT "attendance_duty_requests_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_duty_requests" ADD CONSTRAINT "attendance_duty_requests_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "person_overtime_classes_person_idx" ON "person_overtime_classes" USING btree ("org_id","person_id","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "person_overtime_classes_pending_uq" ON "person_overtime_classes" USING btree ("org_id","person_id") WHERE "person_overtime_classes"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "attendance_duty_requests_person_idx" ON "attendance_duty_requests" USING btree ("org_id","person_id","work_date");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_duty_requests_open_uq" ON "attendance_duty_requests" USING btree ("org_id","person_id","work_date","kind") WHERE "attendance_duty_requests"."status" in ('pending', 'approved', 'sent_back');--> statement-breakpoint
CREATE POLICY "org_isolation" ON "person_overtime_classes" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("person_overtime_classes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("person_overtime_classes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_duty_requests" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_duty_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_duty_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- A class record is never deleted, starts pending, and once decided never changes: an approval names a
-- second person, not the one who proposed it.
REVOKE DELETE, TRUNCATE ON person_overtime_classes FROM solarhr_app;
--> statement-breakpoint
CREATE FUNCTION person_overtime_classes_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user <> 'solarhr_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' THEN
      RAISE EXCEPTION 'person_overtime_classes: a record starts pending'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'person_overtime_classes: a decided record does not change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.org_id, NEW.person_id, NEW.overtime_class, NEW.effective_from, NEW.created_by)
     IS DISTINCT FROM
     (OLD.org_id, OLD.person_id, OLD.overtime_class, OLD.effective_from, OLD.created_by) THEN
    RAISE EXCEPTION 'person_overtime_classes: what a record says does not change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = 'approved' AND (NEW.decided_by IS NULL OR OLD.created_by IS NULL
                                  OR NEW.decided_by = OLD.created_by) THEN
    RAISE EXCEPTION 'person_overtime_classes: a class is approved by a second user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER person_overtime_classes_guard BEFORE INSERT OR UPDATE ON person_overtime_classes
  FOR EACH ROW EXECUTE FUNCTION person_overtime_classes_guard();
--> statement-breakpoint
-- Extra work a person asked approval for decides what that work earns: never deleted, starts
-- pending, what it asks never changes, an approval names a second person, and once decided it can
-- only be set aside (withdrawn) so that it can be asked again.
REVOKE DELETE, TRUNCATE ON attendance_duty_requests FROM solarhr_app;
--> statement-breakpoint
CREATE FUNCTION attendance_duty_requests_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user <> 'solarhr_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' THEN
      RAISE EXCEPTION 'attendance_duty_requests: a request starts pending'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('rejected', 'withdrawn')
     OR (OLD.status = 'approved'
         AND (NEW.status <> 'withdrawn' OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
              OR NEW.work_start_at IS DISTINCT FROM OLD.work_start_at
              OR NEW.late IS DISTINCT FROM OLD.late)) THEN
    RAISE EXCEPTION 'attendance_duty_requests: a decided request does not change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.org_id, NEW.person_id, NEW.legal_entity_id, NEW.department_id, NEW.work_date, NEW.kind,
      NEW.planned_minutes, NEW.reason, NEW.created_by)
     IS DISTINCT FROM
     (OLD.org_id, OLD.person_id, OLD.legal_entity_id, OLD.department_id, OLD.work_date, OLD.kind,
      OLD.planned_minutes, OLD.reason, OLD.created_by) THEN
    RAISE EXCEPTION 'attendance_duty_requests: what a request asks does not change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Lateness is only ever found, never taken back.
  IF NEW.late IS DISTINCT FROM OLD.late AND NOT (NEW.late AND OLD.status = 'pending') THEN
    RAISE EXCEPTION 'attendance_duty_requests: a request stays late'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = 'approved' AND (NEW.updated_by IS NULL OR OLD.created_by IS NULL
                                  OR NEW.updated_by = OLD.created_by) THEN
    RAISE EXCEPTION 'attendance_duty_requests: extra work is approved by a second user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER attendance_duty_requests_guard BEFORE INSERT OR UPDATE ON attendance_duty_requests
  FOR EACH ROW EXECUTE FUNCTION attendance_duty_requests_guard();
