CREATE TABLE "bill_captures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"owner_kind" text NOT NULL,
	"owner_id" uuid NOT NULL,
	"claim_id" uuid,
	"float_id" uuid,
	"person_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"captured_by" uuid NOT NULL,
	"media_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"location_state" text NOT NULL,
	"no_location_reason" text,
	"lat" double precision,
	"lng" double precision,
	"accuracy_m" double precision,
	"photo_lat" double precision,
	"photo_lng" double precision,
	"photo_taken_at" timestamp with time zone,
	"coordinates_removed_at" timestamp with time zone,
	"discarded_at" timestamp with time zone,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bill_captures_version_uq" UNIQUE("org_id","document_id","version_no"),
	CONSTRAINT "bill_captures_owner_ck" CHECK ("bill_captures"."owner_kind" in ('expense_bill', 'petty_draft')),
	CONSTRAINT "bill_captures_state_ck" CHECK ("bill_captures"."location_state" in ('recorded', 'none', 'removed')),
	CONSTRAINT "bill_captures_reason_ck" CHECK (("bill_captures"."location_state" = 'none') = ("bill_captures"."no_location_reason" is not null)
        and ("bill_captures"."no_location_reason" is null or "bill_captures"."no_location_reason" in ('refused', 'unavailable', 'not_asked'))),
	CONSTRAINT "bill_captures_place_ck" CHECK (case when "bill_captures"."location_state" = 'recorded'
          then "bill_captures"."lat" is not null and "bill_captures"."lng" is not null and "bill_captures"."accuracy_m" is not null
          else "bill_captures"."lat" is null and "bill_captures"."lng" is null and "bill_captures"."accuracy_m" is null end),
	CONSTRAINT "bill_captures_range_ck" CHECK (("bill_captures"."lat" is null or "bill_captures"."lat" between -90 and 90) and ("bill_captures"."lng" is null or "bill_captures"."lng" between -180 and 180)
        and ("bill_captures"."photo_lat" is null or "bill_captures"."photo_lat" between -90 and 90) and ("bill_captures"."photo_lng" is null or "bill_captures"."photo_lng" between -180 and 180)
        and ("bill_captures"."accuracy_m" is null or "bill_captures"."accuracy_m" >= 0))
);
--> statement-breakpoint
ALTER TABLE "bill_captures" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "bill_reader_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"statement" text NOT NULL,
	"requested_by" uuid NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"approval_request_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bill_reader_requests_status_ck" CHECK ("bill_reader_requests"."status" in ('pending', 'approved', 'rejected', 'sent_back', 'withdrawn')),
	CONSTRAINT "bill_reader_requests_two_ck" CHECK ("bill_reader_requests"."status" <> 'approved' or ("bill_reader_requests"."decided_by" is not null and "bill_reader_requests"."decided_by" <> "bill_reader_requests"."requested_by"))
);
--> statement-breakpoint
ALTER TABLE "bill_reader_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "bill_reader_settings" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"enabled_by" uuid,
	"approved_by" uuid,
	"enabled_at" timestamp with time zone,
	"disabled_by" uuid,
	"disabled_at" timestamp with time zone,
	"coordinate_retention_days" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bill_reader_settings_two_ck" CHECK (not "bill_reader_settings"."enabled" or ("bill_reader_settings"."enabled_by" is not null and "bill_reader_settings"."approved_by" is not null and "bill_reader_settings"."enabled_by" <> "bill_reader_settings"."approved_by")),
	CONSTRAINT "bill_reader_settings_days_ck" CHECK ("bill_reader_settings"."coordinate_retention_days" is null or "bill_reader_settings"."coordinate_retention_days" between 30 and 3650)
);
--> statement-breakpoint
ALTER TABLE "bill_reader_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "bill_reads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"capture_id" uuid NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"provider" text,
	"model" text,
	"error_code" text,
	"proposed" jsonb,
	"confirmed" jsonb,
	"requested_by" uuid NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	CONSTRAINT "bill_reads_capture_uq" UNIQUE("capture_id"),
	CONSTRAINT "bill_reads_state_ck" CHECK ("bill_reads"."state" in ('queued', 'running', 'done', 'failed', 'timed_out', 'skipped', 'abandoned'))
);
--> statement-breakpoint
ALTER TABLE "bill_reads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "expense_bills" ADD COLUMN "duplicate_reason" text;--> statement-breakpoint
ALTER TABLE "petty_cash_drafts" ADD COLUMN "duplicate_reason" text;--> statement-breakpoint
ALTER TABLE "bill_captures" ADD CONSTRAINT "bill_captures_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_reader_requests" ADD CONSTRAINT "bill_reader_requests_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_reader_settings" ADD CONSTRAINT "bill_reader_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_reads" ADD CONSTRAINT "bill_reads_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_reads" ADD CONSTRAINT "bill_reads_capture_id_bill_captures_id_fk" FOREIGN KEY ("capture_id") REFERENCES "public"."bill_captures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bill_captures_owner_idx" ON "bill_captures" USING btree ("org_id","owner_id");--> statement-breakpoint
CREATE INDEX "bill_captures_claim_idx" ON "bill_captures" USING btree ("org_id","claim_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bill_reader_requests_open_uq" ON "bill_reader_requests" USING btree ("org_id") WHERE "bill_reader_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "bill_reads_state_idx" ON "bill_reads" USING btree ("state","requested_at");--> statement-breakpoint
CREATE INDEX "document_versions_sha_idx" ON "document_versions" USING btree ("org_id","sha256");--> statement-breakpoint
CREATE INDEX "expense_bills_number_key_idx" ON "expense_bills" USING btree ("org_id",lower(regexp_replace("bill_number", '[^[:alnum:]]+', '', 'g')));--> statement-breakpoint
CREATE POLICY "org_isolation" ON "bill_captures" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("bill_captures"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("bill_captures"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "bill_reader_requests" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("bill_reader_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("bill_reader_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "bill_reader_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("bill_reader_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("bill_reader_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "bill_reads" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("bill_reads"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("bill_reads"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- >>> hand-written: bill capture guards (keep this block when the migration is renumbered)
-- Captures, reads and the reader's switch are a record of what was photographed, proposed and
-- allowed: the application role deletes none of them.
REVOKE DELETE, TRUNCATE ON bill_captures, bill_reads, bill_reader_settings, bill_reader_requests
  FROM solarhr_app;
--> statement-breakpoint
-- A capture is what happened at the moment of the upload. Afterwards only two things may change:
-- its coordinates may be removed (never replaced), and an unused photo may be put aside.
CREATE FUNCTION bill_capture_fixed() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (NEW.id, NEW.org_id, NEW.document_id, NEW.version_no, NEW.owner_kind, NEW.owner_id,
      NEW.claim_id, NEW.float_id, NEW.person_id, NEW.legal_entity_id, NEW.captured_by,
      NEW.media_type, NEW.size_bytes, NEW.photo_taken_at, NEW.captured_at)
     IS DISTINCT FROM
     (OLD.id, OLD.org_id, OLD.document_id, OLD.version_no, OLD.owner_kind, OLD.owner_id,
      OLD.claim_id, OLD.float_id, OLD.person_id, OLD.legal_entity_id, OLD.captured_by,
      OLD.media_type, OLD.size_bytes, OLD.photo_taken_at, OLD.captured_at) THEN
    RAISE EXCEPTION 'bill_capture: a capture cannot be edited' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.lat IS DISTINCT FROM OLD.lat AND NEW.lat IS NOT NULL)
     OR (NEW.lng IS DISTINCT FROM OLD.lng AND NEW.lng IS NOT NULL)
     OR (NEW.accuracy_m IS DISTINCT FROM OLD.accuracy_m AND NEW.accuracy_m IS NOT NULL)
     OR (NEW.photo_lat IS DISTINCT FROM OLD.photo_lat AND NEW.photo_lat IS NOT NULL)
     OR (NEW.photo_lng IS DISTINCT FROM OLD.photo_lng AND NEW.photo_lng IS NOT NULL)
     OR (NEW.location_state IS DISTINCT FROM OLD.location_state AND NEW.location_state <> 'removed')
     OR (NEW.no_location_reason IS DISTINCT FROM OLD.no_location_reason AND NEW.no_location_reason IS NOT NULL)
  THEN
    RAISE EXCEPTION 'bill_capture: a location can only be removed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER bill_captures_fixed_ck BEFORE UPDATE ON bill_captures
  FOR EACH ROW EXECUTE FUNCTION bill_capture_fixed();
--> statement-breakpoint
-- What a reader proposed is kept as it was proposed, and what was confirmed is written once.
CREATE FUNCTION bill_read_kept() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.capture_id <> OLD.capture_id OR NEW.org_id <> OLD.org_id
     OR (OLD.proposed IS NOT NULL AND NEW.proposed IS DISTINCT FROM OLD.proposed)
     OR (OLD.confirmed IS NOT NULL AND NEW.confirmed IS DISTINCT FROM OLD.confirmed) THEN
    RAISE EXCEPTION 'bill_read: what was proposed and confirmed is kept'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER bill_reads_kept_ck BEFORE UPDATE ON bill_reads
  FOR EACH ROW EXECUTE FUNCTION bill_read_kept();
--> statement-breakpoint
-- The reader is switched on only for a request that a second person approved.
CREATE FUNCTION bill_reader_switch_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.enabled AND (TG_OP = 'INSERT' OR NOT OLD.enabled
      OR NEW.enabled_by IS DISTINCT FROM OLD.enabled_by
      OR NEW.approved_by IS DISTINCT FROM OLD.approved_by) THEN
    IF NOT EXISTS (
      SELECT 1 FROM bill_reader_requests r
       WHERE r.org_id = NEW.org_id AND r.status = 'approved'
         AND r.requested_by = NEW.enabled_by AND r.decided_by = NEW.approved_by) THEN
      RAISE EXCEPTION 'bill_reader: switching on needs the approval of a second person'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER bill_reader_settings_two_ck BEFORE INSERT OR UPDATE ON bill_reader_settings
  FOR EACH ROW EXECUTE FUNCTION bill_reader_switch_guard();
-- <<< hand-written
