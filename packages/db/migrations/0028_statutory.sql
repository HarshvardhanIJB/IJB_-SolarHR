CREATE TABLE "statutory_challans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"obligation_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"event_date" date NOT NULL,
	"reference_no" text NOT NULL,
	"bank_reference" text,
	"amount_paise" bigint,
	"due_amount_paise" bigint,
	"difference_reason" text,
	"proof_document_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "statutory_challans_kind_ck" CHECK ("statutory_challans"."kind" in ('filed', 'paid')),
	CONSTRAINT "statutory_challans_status_ck" CHECK ("statutory_challans"."status" in ('pending', 'confirmed', 'rejected', 'withdrawn')),
	CONSTRAINT "statutory_challans_paid_amount_ck" CHECK ("statutory_challans"."kind" <> 'paid' or "statutory_challans"."amount_paise" is not null),
	CONSTRAINT "statutory_challans_confirmer_ck" CHECK ("statutory_challans"."status" <> 'confirmed' or ("statutory_challans"."decided_by" is not null and "statutory_challans"."decided_by" <> "statutory_challans"."recorded_by"))
);
--> statement-breakpoint
ALTER TABLE "statutory_challans" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "statutory_filing_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"filing_id" uuid NOT NULL,
	"layout_id" uuid NOT NULL,
	"layout_snapshot" jsonb NOT NULL,
	"layout_version" integer NOT NULL,
	"document_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"file_sha256" text NOT NULL,
	"control_hash" text NOT NULL,
	"member_count" integer NOT NULL,
	"totals_enc" text NOT NULL,
	"status" text DEFAULT 'generated' NOT NULL,
	"made_by" uuid NOT NULL,
	"made_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "statutory_filing_files_status_ck" CHECK ("statutory_filing_files"."status" in ('generated', 'void'))
);
--> statement-breakpoint
ALTER TABLE "statutory_filing_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "statutory_filing_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"filing_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"run_kind" text NOT NULL,
	"treatment" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "statutory_filing_runs_uq" UNIQUE("filing_id","run_id"),
	CONSTRAINT "statutory_filing_runs_treatment_ck" CHECK ("statutory_filing_runs"."treatment" in ('included', 'listed'))
);
--> statement-breakpoint
ALTER TABLE "statutory_filing_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "statutory_filings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"obligation_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"state_code" text,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"member_count" integer DEFAULT 0 NOT NULL,
	"payload_enc" text,
	"totals_enc" text,
	"payload_hash" text,
	"prepared_by" uuid,
	"prepared_at" timestamp with time zone,
	"filed_by" uuid,
	"filed_at" timestamp with time zone,
	"paid_by" uuid,
	"paid_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "statutory_filings_obligation_uq" UNIQUE("obligation_id"),
	CONSTRAINT "statutory_filings_kind_ck" CHECK ("statutory_filings"."kind" in ('pf', 'esi', 'pt', 'lwf')),
	CONSTRAINT "statutory_filings_status_ck" CHECK ("statutory_filings"."status" in ('open', 'prepared', 'filed', 'paid')),
	CONSTRAINT "statutory_filings_prepared_ck" CHECK ("statutory_filings"."status" = 'open' or ("statutory_filings"."payload_enc" is not null and "statutory_filings"."totals_enc" is not null))
);
--> statement-breakpoint
ALTER TABLE "statutory_filings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "statutory_layouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"state_code" text,
	"version" integer DEFAULT 1 NOT NULL,
	"definition" jsonb NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"verified" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "statutory_layouts_key_version_uq" UNIQUE("org_id","key","version"),
	CONSTRAINT "statutory_layouts_kind_ck" CHECK ("statutory_layouts"."kind" in ('pf_ecr', 'esi_sheet', 'pt_statement', 'lwf_statement')),
	CONSTRAINT "statutory_layouts_dates_ck" CHECK ("statutory_layouts"."effective_to" is null or "statutory_layouts"."effective_to" >= "statutory_layouts"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "statutory_layouts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "statutory_obligations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"state_code" text,
	"period_from" date NOT NULL,
	"owner_type" text,
	"owner_ref" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "statutory_obligations_kind_ck" CHECK ("statutory_obligations"."kind" in ('pf', 'esi', 'pt', 'lwf', 'tds_deposit', 'tds_quarterly')),
	CONSTRAINT "statutory_obligations_owner_ck" CHECK (("statutory_obligations"."owner_type" is null and "statutory_obligations"."owner_ref" is null) or ("statutory_obligations"."owner_type" in ('role', 'user') and "statutory_obligations"."owner_ref" is not null))
);
--> statement-breakpoint
ALTER TABLE "statutory_obligations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "statutory_owners" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"kind" text,
	"owner_type" text NOT NULL,
	"owner_ref" text NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "statutory_owners_type_ck" CHECK ("statutory_owners"."owner_type" in ('role', 'user'))
);
--> statement-breakpoint
ALTER TABLE "statutory_owners" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "statutory_register_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"month" date NOT NULL,
	"template_id" uuid NOT NULL,
	"template_version" integer NOT NULL,
	"format" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"error_code" text,
	"document_id" uuid,
	"file_sha256" text,
	"row_count" integer,
	"made_by" uuid NOT NULL,
	"made_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ready_at" timestamp with time zone,
	CONSTRAINT "statutory_register_files_kind_ck" CHECK ("statutory_register_files"."kind" in ('wage', 'attendance', 'deductions', 'leave')),
	CONSTRAINT "statutory_register_files_format_ck" CHECK ("statutory_register_files"."format" in ('xlsx', 'pdf')),
	CONSTRAINT "statutory_register_files_status_ck" CHECK ("statutory_register_files"."status" in ('queued', 'ready', 'failed')),
	CONSTRAINT "statutory_register_files_ready_ck" CHECK ("statutory_register_files"."status" <> 'ready' or "statutory_register_files"."document_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "statutory_register_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "statutory_register_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"state_code" text,
	"version" integer DEFAULT 1 NOT NULL,
	"definition" jsonb NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"verified" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "statutory_register_templates_uq" UNIQUE("org_id","key","version"),
	CONSTRAINT "statutory_register_templates_kind_ck" CHECK ("statutory_register_templates"."kind" in ('wage', 'attendance', 'deductions', 'leave'))
);
--> statement-breakpoint
ALTER TABLE "statutory_register_templates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "statutory_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"obligation_id" uuid NOT NULL,
	"lead_days" integer NOT NULL,
	"tier" text NOT NULL,
	"recipient_user_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "statutory_reminders_uq" UNIQUE("obligation_id","lead_days","tier","recipient_user_id"),
	CONSTRAINT "statutory_reminders_tier_ck" CHECK ("statutory_reminders"."tier" in ('owner', 'fallback')),
	CONSTRAINT "statutory_reminders_outcome_ck" CHECK ("statutory_reminders"."outcome" in ('sent', 'skipped'))
);
--> statement-breakpoint
ALTER TABLE "statutory_reminders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "statutory_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"lead_days" jsonb DEFAULT '[7, 3, 1]'::jsonb NOT NULL,
	"due_soon_days" integer DEFAULT 7 NOT NULL,
	"fallback_role_key" text DEFAULT 'hr_admin' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "statutory_settings_org_uq" UNIQUE("org_id"),
	CONSTRAINT "statutory_settings_due_soon_ck" CHECK ("statutory_settings"."due_soon_days" between 0 and 60)
);
--> statement-breakpoint
ALTER TABLE "statutory_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "statutory_challans" ADD CONSTRAINT "statutory_challans_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_challans" ADD CONSTRAINT "statutory_challans_obligation_id_statutory_obligations_id_fk" FOREIGN KEY ("obligation_id") REFERENCES "public"."statutory_obligations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_challans" ADD CONSTRAINT "statutory_challans_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_filing_files" ADD CONSTRAINT "statutory_filing_files_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_filing_files" ADD CONSTRAINT "statutory_filing_files_filing_id_statutory_filings_id_fk" FOREIGN KEY ("filing_id") REFERENCES "public"."statutory_filings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_filing_files" ADD CONSTRAINT "statutory_filing_files_layout_id_statutory_layouts_id_fk" FOREIGN KEY ("layout_id") REFERENCES "public"."statutory_layouts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_filing_runs" ADD CONSTRAINT "statutory_filing_runs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_filing_runs" ADD CONSTRAINT "statutory_filing_runs_filing_id_statutory_filings_id_fk" FOREIGN KEY ("filing_id") REFERENCES "public"."statutory_filings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_filings" ADD CONSTRAINT "statutory_filings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_filings" ADD CONSTRAINT "statutory_filings_obligation_id_statutory_obligations_id_fk" FOREIGN KEY ("obligation_id") REFERENCES "public"."statutory_obligations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_filings" ADD CONSTRAINT "statutory_filings_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_layouts" ADD CONSTRAINT "statutory_layouts_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_obligations" ADD CONSTRAINT "statutory_obligations_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_obligations" ADD CONSTRAINT "statutory_obligations_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_owners" ADD CONSTRAINT "statutory_owners_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_owners" ADD CONSTRAINT "statutory_owners_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_register_files" ADD CONSTRAINT "statutory_register_files_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_register_files" ADD CONSTRAINT "statutory_register_files_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_register_files" ADD CONSTRAINT "statutory_register_files_template_id_statutory_register_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."statutory_register_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_register_templates" ADD CONSTRAINT "statutory_register_templates_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_reminders" ADD CONSTRAINT "statutory_reminders_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_reminders" ADD CONSTRAINT "statutory_reminders_obligation_id_statutory_obligations_id_fk" FOREIGN KEY ("obligation_id") REFERENCES "public"."statutory_obligations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_settings" ADD CONSTRAINT "statutory_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "statutory_challans_obligation_idx" ON "statutory_challans" USING btree ("org_id","obligation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "statutory_challans_live_uq" ON "statutory_challans" USING btree ("obligation_id","kind") WHERE "statutory_challans"."status" in ('pending', 'confirmed');--> statement-breakpoint
CREATE INDEX "statutory_filing_files_filing_idx" ON "statutory_filing_files" USING btree ("org_id","filing_id");--> statement-breakpoint
CREATE INDEX "statutory_filings_entity_idx" ON "statutory_filings" USING btree ("org_id","legal_entity_id","period_from");--> statement-breakpoint
CREATE UNIQUE INDEX "statutory_obligations_uq" ON "statutory_obligations" USING btree ("org_id","legal_entity_id","kind",coalesce("state_code", ''),"period_from");--> statement-breakpoint
CREATE INDEX "statutory_obligations_entity_idx" ON "statutory_obligations" USING btree ("org_id","legal_entity_id","period_from");--> statement-breakpoint
CREATE UNIQUE INDEX "statutory_owners_uq" ON "statutory_owners" USING btree ("org_id","legal_entity_id",coalesce("kind", ''));--> statement-breakpoint
CREATE INDEX "statutory_register_files_entity_idx" ON "statutory_register_files" USING btree ("org_id","legal_entity_id","month");--> statement-breakpoint
CREATE INDEX "statutory_register_files_status_idx" ON "statutory_register_files" USING btree ("org_id","status");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "statutory_challans" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("statutory_challans"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("statutory_challans"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "statutory_filing_files" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("statutory_filing_files"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("statutory_filing_files"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "statutory_filing_runs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("statutory_filing_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("statutory_filing_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "statutory_filings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("statutory_filings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("statutory_filings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "statutory_layouts" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("statutory_layouts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("statutory_layouts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "statutory_obligations" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("statutory_obligations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("statutory_obligations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "statutory_owners" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("statutory_owners"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("statutory_owners"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "statutory_register_files" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("statutory_register_files"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("statutory_register_files"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "statutory_register_templates" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("statutory_register_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("statutory_register_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "statutory_reminders" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("statutory_reminders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("statutory_reminders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "statutory_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("statutory_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("statutory_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- An obligation's identity never changes; it is never deleted.
CREATE FUNCTION statutory_obligations_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'obligations are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.org_id, NEW.legal_entity_id, NEW.kind, NEW.state_code, NEW.period_from)
     IS DISTINCT FROM
     (OLD.org_id, OLD.legal_entity_id, OLD.kind, OLD.state_code, OLD.period_from) THEN
    RAISE EXCEPTION 'an obligation cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER statutory_obligations_guard_ck
  BEFORE UPDATE OR DELETE ON statutory_obligations
  FOR EACH ROW EXECUTE FUNCTION statutory_obligations_guard();
--> statement-breakpoint
-- A filing moves forward only (open, prepared, filed, paid); once filed its figures are fixed.
CREATE FUNCTION statutory_filings_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'filings are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.org_id, NEW.obligation_id, NEW.legal_entity_id, NEW.kind, NEW.state_code, NEW.period_from, NEW.period_to)
     IS DISTINCT FROM
     (OLD.org_id, OLD.obligation_id, OLD.legal_entity_id, OLD.kind, OLD.state_code, OLD.period_from, OLD.period_to) THEN
    RAISE EXCEPTION 'a filing cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'open' AND NEW.status = 'prepared')
    OR (OLD.status = 'prepared' AND NEW.status IN ('filed', 'paid'))
    OR (OLD.status = 'filed' AND NEW.status = 'paid')
  ) THEN
    RAISE EXCEPTION 'a filing cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('filed', 'paid') AND
     (NEW.payload_enc, NEW.totals_enc, NEW.payload_hash, NEW.member_count)
     IS DISTINCT FROM
     (OLD.payload_enc, OLD.totals_enc, OLD.payload_hash, OLD.member_count) THEN
    RAISE EXCEPTION 'a filed return cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER statutory_filings_guard_ck
  BEFORE UPDATE OR DELETE ON statutory_filings
  FOR EACH ROW EXECUTE FUNCTION statutory_filings_guard();
--> statement-breakpoint
-- A layout version is fixed: a change is a new version. Only closing it (end date, active) may change.
CREATE FUNCTION statutory_layouts_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'layouts are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.org_id, NEW.key, NEW.kind, NEW.name, NEW.state_code, NEW.version, NEW.definition,
      NEW.effective_from, NEW.verified)
     IS DISTINCT FROM
     (OLD.org_id, OLD.key, OLD.kind, OLD.name, OLD.state_code, OLD.version, OLD.definition,
      OLD.effective_from, OLD.verified) THEN
    RAISE EXCEPTION 'a layout version cannot be edited: add a new version' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER statutory_layouts_guard_ck
  BEFORE UPDATE OR DELETE ON statutory_layouts
  FOR EACH ROW EXECUTE FUNCTION statutory_layouts_guard();
--> statement-breakpoint
CREATE FUNCTION statutory_register_templates_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'register templates are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.org_id, NEW.key, NEW.kind, NEW.name, NEW.state_code, NEW.version, NEW.definition,
      NEW.effective_from, NEW.verified)
     IS DISTINCT FROM
     (OLD.org_id, OLD.key, OLD.kind, OLD.name, OLD.state_code, OLD.version, OLD.definition,
      OLD.effective_from, OLD.verified) THEN
    RAISE EXCEPTION 'a template version cannot be edited: add a new version' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER statutory_register_templates_guard_ck
  BEFORE UPDATE OR DELETE ON statutory_register_templates
  FOR EACH ROW EXECUTE FUNCTION statutory_register_templates_guard();
--> statement-breakpoint
-- A generated file is fixed; it can only be marked void when the filing is prepared again.
CREATE FUNCTION statutory_filing_files_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'filing files are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.org_id, NEW.filing_id, NEW.layout_id, NEW.layout_snapshot, NEW.layout_version, NEW.document_id,
      NEW.file_name, NEW.file_sha256, NEW.control_hash, NEW.member_count, NEW.totals_enc, NEW.made_by, NEW.made_at)
     IS DISTINCT FROM
     (OLD.org_id, OLD.filing_id, OLD.layout_id, OLD.layout_snapshot, OLD.layout_version, OLD.document_id,
      OLD.file_name, OLD.file_sha256, OLD.control_hash, OLD.member_count, OLD.totals_enc, OLD.made_by, OLD.made_at) THEN
    RAISE EXCEPTION 'a generated file cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (OLD.status = 'generated' AND NEW.status = 'void') THEN
    RAISE EXCEPTION 'a file cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER statutory_filing_files_guard_ck
  BEFORE UPDATE OR DELETE ON statutory_filing_files
  FOR EACH ROW EXECUTE FUNCTION statutory_filing_files_guard();
--> statement-breakpoint
-- A challan record keeps what was recorded; only its decision (pending to confirmed, rejected or withdrawn) changes.
CREATE FUNCTION statutory_challans_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'challan records are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.org_id, NEW.obligation_id, NEW.legal_entity_id, NEW.kind, NEW.event_date, NEW.reference_no,
      NEW.bank_reference, NEW.amount_paise, NEW.due_amount_paise, NEW.difference_reason,
      NEW.proof_document_id, NEW.recorded_by, NEW.recorded_at)
     IS DISTINCT FROM
     (OLD.org_id, OLD.obligation_id, OLD.legal_entity_id, OLD.kind, OLD.event_date, OLD.reference_no,
      OLD.bank_reference, OLD.amount_paise, OLD.due_amount_paise, OLD.difference_reason,
      OLD.proof_document_id, OLD.recorded_by, OLD.recorded_at) THEN
    RAISE EXCEPTION 'a challan record cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'a decided challan record cannot be decided again' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER statutory_challans_guard_ck
  BEFORE UPDATE OR DELETE ON statutory_challans
  FOR EACH ROW EXECUTE FUNCTION statutory_challans_guard();
--> statement-breakpoint
-- Nothing here is hard-deleted by the application; reminders, runs and register files are append-only.
REVOKE UPDATE, DELETE, TRUNCATE ON statutory_reminders, statutory_filing_runs FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON statutory_obligations, statutory_filings, statutory_layouts, statutory_filing_files, statutory_challans, statutory_settings, statutory_register_templates, statutory_register_files FROM solarhr_app;
