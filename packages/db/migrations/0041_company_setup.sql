CREATE TYPE "public"."company_change_kind" AS ENUM('create', 'update', 'close', 'delete', 'set_limit');--> statement-breakpoint
CREATE TYPE "public"."company_change_status" AS ENUM('pending', 'approved', 'rejected', 'sent_back', 'withdrawn');--> statement-breakpoint
CREATE TYPE "public"."company_change_subject" AS ENUM('entity', 'location', 'workflow_limit', 'document_type');--> statement-breakpoint
CREATE TABLE "company_change_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"subject" "company_change_subject" NOT NULL,
	"kind" "company_change_kind" NOT NULL,
	"status" "company_change_status" DEFAULT 'pending' NOT NULL,
	"target_id" uuid,
	"label" text NOT NULL,
	"payload" jsonb NOT NULL,
	"effective_on" date,
	"reason" text,
	"legal_entity_id" uuid,
	"decided_at" timestamp with time zone,
	"decided_by" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "company_change_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "legal_entities" ADD COLUMN "closed_on" date;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "closed_on" date;--> statement-breakpoint
ALTER TABLE "document_types" ADD COLUMN "shipped" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "company_change_requests" ADD CONSTRAINT "company_change_requests_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "company_change_requests_status_idx" ON "company_change_requests" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "company_change_requests_target_idx" ON "company_change_requests" USING btree ("org_id","subject","target_id");--> statement-breakpoint
CREATE UNIQUE INDEX "company_change_open_target_uq" ON "company_change_requests" USING btree ("org_id","subject","target_id") WHERE "company_change_requests"."status" = 'pending' and "company_change_requests"."target_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "company_change_open_code_uq" ON "company_change_requests" USING btree ("org_id","subject",("payload"->>'code')) WHERE "company_change_requests"."status" = 'pending' and "company_change_requests"."kind" = 'create';--> statement-breakpoint
CREATE UNIQUE INDEX "company_change_open_slot_uq" ON "company_change_requests" USING btree ("org_id",("payload"->>'slot')) WHERE "company_change_requests"."status" = 'pending' and "company_change_requests"."subject" = 'workflow_limit';--> statement-breakpoint
CREATE POLICY "org_isolation" ON "company_change_requests" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("company_change_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("company_change_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- Company set-up guards (written by hand after the generated statements).
-- A request is never deleted by the application role.
REVOKE DELETE ON company_change_requests FROM solarhr_app;
--> statement-breakpoint
-- A request starts pending; once decided (approved, rejected, withdrawn) it never changes again,
-- except that an approved change that made a new record names it (`target_id` from null). An
-- approval names a second person: the one who proposed it is not the one who decided it.
CREATE FUNCTION company_change_requests_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' THEN
      RAISE EXCEPTION 'company_change_requests: a request starts pending'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'pending' THEN
    IF OLD.target_id IS NULL AND NEW.target_id IS NOT NULL
       AND (NEW.org_id, NEW.subject, NEW.kind, NEW.status, NEW.payload, NEW.label, NEW.created_by,
            NEW.decided_by, NEW.decided_at)
           IS NOT DISTINCT FROM
           (OLD.org_id, OLD.subject, OLD.kind, OLD.status, OLD.payload, OLD.label, OLD.created_by,
            OLD.decided_by, OLD.decided_at) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'company_change_requests: a decided request does not change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.subject IS DISTINCT FROM OLD.subject
     OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'company_change_requests: what a request is about does not change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = 'approved' AND (NEW.decided_by IS NULL OR OLD.created_by IS NULL
                                  OR NEW.decided_by = OLD.created_by) THEN
    RAISE EXCEPTION 'company_change_requests: a change is approved by a second user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER company_change_requests_guard BEFORE INSERT OR UPDATE ON company_change_requests
  FOR EACH ROW EXECUTE FUNCTION company_change_requests_guard();
--> statement-breakpoint
-- The change the transaction names (`solarhr.company_change`) closes exactly this record, is
-- approved, was decided by someone other than the person who proposed it, and closes it ON the day
-- the change names (not on another day, and never back to open).
CREATE FUNCTION company_close_is_approved(
  p_org uuid, p_change text, p_subject text, p_target uuid, p_closed_on date
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p_change IS NOT NULL AND EXISTS (
    SELECT 1 FROM company_change_requests c
     WHERE c.id::text = p_change AND c.org_id = p_org AND c.subject::text = p_subject
       AND c.kind = 'close' AND c.target_id = p_target AND c.status = 'approved'
       AND c.effective_on = p_closed_on
       AND c.created_by IS NOT NULL AND c.decided_by IS NOT NULL AND c.decided_by <> c.created_by)
$$;
--> statement-breakpoint
-- `closed_on` of a legal entity or a location changes only under such a change. Code on the owner
-- connection (seed, reference data) is not checked here.
CREATE FUNCTION company_closed_on_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user = 'solarhr_app' AND NEW.closed_on IS DISTINCT FROM OLD.closed_on
     AND NOT company_close_is_approved(
           OLD.org_id, nullif(current_setting('solarhr.company_change', true), ''),
           TG_ARGV[0], OLD.id, NEW.closed_on) THEN
    RAISE EXCEPTION '%: closed_on changes only under a close approved by a second user', TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER legal_entities_closed_on_guard BEFORE UPDATE ON legal_entities
  FOR EACH ROW EXECUTE FUNCTION company_closed_on_guard('entity');
--> statement-breakpoint
CREATE TRIGGER locations_closed_on_guard BEFORE UPDATE ON locations
  FOR EACH ROW EXECUTE FUNCTION company_closed_on_guard('location');
