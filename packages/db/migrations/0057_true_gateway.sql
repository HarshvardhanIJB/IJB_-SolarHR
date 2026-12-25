CREATE TABLE "payroll_document_layouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"document" text NOT NULL,
	"legal_entity_id" uuid,
	"effective_from" date NOT NULL,
	"layout" jsonb NOT NULL,
	"note" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_document_layouts_document_ck" CHECK ("payroll_document_layouts"."document" in ('payslip', 'register', 'settlement')),
	CONSTRAINT "payroll_document_layouts_status_ck" CHECK ("payroll_document_layouts"."status" in ('pending', 'approved', 'rejected', 'withdrawn'))
);
--> statement-breakpoint
ALTER TABLE "payroll_document_layouts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payroll_payslips" ADD COLUMN "document_layout_id" uuid;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "statement_layout_id" uuid;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "statement_digest" text;--> statement-breakpoint
ALTER TABLE "payroll_document_layouts" ADD CONSTRAINT "payroll_document_layouts_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_document_layouts" ADD CONSTRAINT "payroll_document_layouts_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payroll_document_layouts_idx" ON "payroll_document_layouts" USING btree ("org_id","document","status","effective_from");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_document_layouts" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_document_layouts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_document_layouts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- HAND-WRITTEN (pay-document-layouts): keep this block when the migration is renumbered.
-- One proposal at a time for a document and legal entity.
CREATE UNIQUE INDEX payroll_document_layouts_one_pending
  ON payroll_document_layouts (org_id, document, coalesce(legal_entity_id, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE status = 'pending';
--> statement-breakpoint
-- A layout starts waiting, is never edited or deleted, and its decision is recorded once, by
-- someone other than its maker.
CREATE FUNCTION payroll_document_layouts_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'document layouts are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL
       OR NEW.created_by IS NULL THEN
      RAISE EXCEPTION 'a document layout is proposed, then decided' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.org_id, NEW.document, NEW.legal_entity_id, NEW.effective_from, NEW.layout,
      NEW.note, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.org_id, OLD.document, OLD.legal_entity_id, OLD.effective_from, OLD.layout,
      OLD.note, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a document layout cannot be edited' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'pending'
     AND (NEW.status, NEW.decided_by, NEW.decided_at)
         IS DISTINCT FROM (OLD.status, OLD.decided_by, OLD.decided_at) THEN
    RAISE EXCEPTION 'a decided layout stays decided, by whom and when' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'pending' AND (NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL) THEN
    RAISE EXCEPTION 'a waiting layout has no decision' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'approved'
     AND (NEW.decided_by IS NULL OR NEW.decided_by IS NOT DISTINCT FROM NEW.created_by) THEN
    RAISE EXCEPTION 'a layout is approved by a second person' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payroll_document_layouts_guard_ck
  BEFORE INSERT OR UPDATE OR DELETE ON payroll_document_layouts
  FOR EACH ROW EXECUTE FUNCTION payroll_document_layouts_guard();
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON payroll_document_layouts FROM solarhr_app;
-- END HAND-WRITTEN (pay-document-layouts)
