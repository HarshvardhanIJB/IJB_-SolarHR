CREATE TABLE "attendance_check_ins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"work_date" date NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	"place" text,
	"note" text,
	"photo_document_id" uuid,
	"site_id" uuid,
	"idempotency_key" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_check_ins_idem_uq" UNIQUE("org_id","person_id","idempotency_key"),
	CONSTRAINT "attendance_check_ins_said_ck" CHECK ("attendance_check_ins"."place" is not null or "attendance_check_ins"."note" is not null)
);
--> statement-breakpoint
ALTER TABLE "attendance_check_ins" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_location_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"text_version" text NOT NULL,
	"retention_days" integer NOT NULL,
	"text_sha256" text NOT NULL,
	"accepted_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "attendance_location_notices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_location_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"retention_days" integer NOT NULL,
	"pending_retention_days" integer,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_location_settings_org_uq" UNIQUE("org_id"),
	CONSTRAINT "attendance_location_settings_days_ck" CHECK ("attendance_location_settings"."retention_days" between 1 and 3650),
	CONSTRAINT "attendance_location_settings_pending_ck" CHECK ("attendance_location_settings"."pending_retention_days" is null or "attendance_location_settings"."pending_retention_days" between 1 and 3650)
);
--> statement-breakpoint
ALTER TABLE "attendance_location_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_positions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"punch_id" uuid,
	"check_in_id" uuid,
	"work_date" date NOT NULL,
	"site_id" uuid,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"accuracy_m" integer NOT NULL,
	"fence" jsonb,
	"captured_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_positions_punch_uq" UNIQUE("punch_id"),
	CONSTRAINT "attendance_positions_check_in_uq" UNIQUE("check_in_id"),
	CONSTRAINT "attendance_positions_of_ck" CHECK (("attendance_positions"."punch_id" is null) <> ("attendance_positions"."check_in_id" is null)),
	CONSTRAINT "attendance_positions_lat_ck" CHECK ("attendance_positions"."latitude" between -90 and 90),
	CONSTRAINT "attendance_positions_lng_ck" CHECK ("attendance_positions"."longitude" between -180 and 180),
	CONSTRAINT "attendance_positions_accuracy_ck" CHECK ("attendance_positions"."accuracy_m" >= 0)
);
--> statement-breakpoint
ALTER TABLE "attendance_positions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance_check_ins" ADD CONSTRAINT "attendance_check_ins_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_check_ins" ADD CONSTRAINT "attendance_check_ins_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_check_ins" ADD CONSTRAINT "attendance_check_ins_site_id_locations_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_location_notices" ADD CONSTRAINT "attendance_location_notices_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_location_notices" ADD CONSTRAINT "attendance_location_notices_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_location_settings" ADD CONSTRAINT "attendance_location_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_positions" ADD CONSTRAINT "attendance_positions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_positions" ADD CONSTRAINT "attendance_positions_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_positions" ADD CONSTRAINT "attendance_positions_punch_id_attendance_punches_id_fk" FOREIGN KEY ("punch_id") REFERENCES "public"."attendance_punches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_positions" ADD CONSTRAINT "attendance_positions_check_in_id_attendance_check_ins_id_fk" FOREIGN KEY ("check_in_id") REFERENCES "public"."attendance_check_ins"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_positions" ADD CONSTRAINT "attendance_positions_site_id_locations_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_check_ins_person_day_idx" ON "attendance_check_ins" USING btree ("org_id","person_id","work_date");--> statement-breakpoint
CREATE INDEX "attendance_check_ins_day_idx" ON "attendance_check_ins" USING btree ("org_id","work_date");--> statement-breakpoint
CREATE INDEX "attendance_location_notices_person_idx" ON "attendance_location_notices" USING btree ("org_id","person_id","accepted_at");--> statement-breakpoint
CREATE INDEX "attendance_positions_person_day_idx" ON "attendance_positions" USING btree ("org_id","person_id","work_date");--> statement-breakpoint
CREATE INDEX "attendance_positions_day_idx" ON "attendance_positions" USING btree ("org_id","work_date");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_check_ins" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_check_ins"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_check_ins"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_location_notices" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_location_notices"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_location_notices"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_location_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_location_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_location_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_positions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_positions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_positions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- Check-ins and notice acceptances are records of what a person did: append-only.
CREATE TRIGGER attendance_check_ins_no_update_delete
  BEFORE UPDATE OR DELETE ON attendance_check_ins
  FOR EACH ROW EXECUTE FUNCTION attendance_append_only();
--> statement-breakpoint
CREATE TRIGGER attendance_check_ins_no_truncate
  BEFORE TRUNCATE ON attendance_check_ins
  FOR EACH STATEMENT EXECUTE FUNCTION attendance_append_only();
--> statement-breakpoint
CREATE TRIGGER attendance_location_notices_no_update_delete
  BEFORE UPDATE OR DELETE ON attendance_location_notices
  FOR EACH ROW EXECUTE FUNCTION attendance_append_only();
--> statement-breakpoint
CREATE TRIGGER attendance_location_notices_no_truncate
  BEFORE TRUNCATE ON attendance_location_notices
  FOR EACH STATEMENT EXECUTE FUNCTION attendance_append_only();
--> statement-breakpoint
-- A position is never changed, and is deleted only by the retention sweep: the transaction must say
-- it is the sweep, and the row must be older than the company's period by the database's own clock.
CREATE FUNCTION attendance_positions_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND coalesce(current_setting('solarhr.location_sweep', true), '') = 'on'
     AND EXISTS (
       SELECT 1 FROM attendance_location_settings s
         JOIN orgs o ON o.id = s.org_id
        WHERE s.org_id = OLD.org_id
          AND OLD.work_date < (now() AT TIME ZONE o.timezone)::date - s.retention_days
     ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% is kept until the retention sweep removes it (% rejected)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER attendance_positions_guard_ck
  BEFORE UPDATE OR DELETE ON attendance_positions
  FOR EACH ROW EXECUTE FUNCTION attendance_positions_guard();
--> statement-breakpoint
CREATE TRIGGER attendance_positions_no_truncate
  BEFORE TRUNCATE ON attendance_positions
  FOR EACH STATEMENT EXECUTE FUNCTION attendance_append_only();
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON attendance_check_ins, attendance_location_notices FROM solarhr_app;
--> statement-breakpoint
REVOKE UPDATE, TRUNCATE ON attendance_positions FROM solarhr_app;
