CREATE TABLE "onboarding_kit_answers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"party" text NOT NULL,
	"values_enc" text NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_kit_answers_party_ck" CHECK ("party" in ('joiner', 'hr', 'manager', 'finance', 'safety', 'it', 'witness'))
);
--> statement-breakpoint
ALTER TABLE "onboarding_kit_answers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_kit_forms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"lineage" uuid DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"definition" jsonb NOT NULL,
	"fit" jsonb,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "onboarding_kit_forms" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_kit_renders" (
	"page_counts" jsonb,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"form_code" text,
	"purpose" text NOT NULL,
	"party" text,
	"slot" text,
	"signer_user_id" uuid,
	"data_hash" text NOT NULL,
	"printed" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"in_full" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"title" text NOT NULL,
	"footer" text DEFAULT '' NOT NULL,
	"html_enc" text,
	"render_state" text DEFAULT 'queued' NOT NULL,
	"render_attempts" integer DEFAULT 0 NOT NULL,
	"document_id" uuid,
	"signing_request_id" uuid,
	"sign_state" text DEFAULT 'unsigned' NOT NULL,
	"signed_at" timestamp with time zone,
	"signed_name" text,
	"recorded_by" uuid,
	"requested_by" uuid,
	"superseded" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_kit_renders_purpose_ck" CHECK ("onboarding_kit_renders"."purpose" in ('print', 'sign', 'paper')),
	CONSTRAINT "onboarding_kit_renders_render_ck" CHECK ("onboarding_kit_renders"."render_state" in ('queued', 'rendering', 'ready', 'failed')),
	CONSTRAINT "onboarding_kit_renders_sign_ck" CHECK ("onboarding_kit_renders"."sign_state" in ('unsigned', 'signed', 'paper'))
);
--> statement-breakpoint
ALTER TABLE "onboarding_kit_renders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_kit_reveals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"form_code" text NOT NULL,
	"lineage" uuid NOT NULL,
	"revision" text DEFAULT '' NOT NULL,
	"identifiers" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_kit_reveals_status_ck" CHECK ("onboarding_kit_reveals"."status" in ('pending', 'approved', 'rejected', 'withdrawn'))
);
--> statement-breakpoint
ALTER TABLE "onboarding_kit_reveals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_kit_states" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"form_code" text NOT NULL,
	"verified_at" timestamp with time zone,
	"verified_by" uuid,
	"verified_hash" text,
	"witnesses" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"checklist" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "onboarding_kit_states" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "onboarding_kits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"definition" jsonb NOT NULL,
	"fit" jsonb,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "onboarding_kits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "onboarding_settings" ADD COLUMN "confirmed_forms" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "onboarding_kit_answers" ADD CONSTRAINT "onboarding_kit_answers_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_kit_answers" ADD CONSTRAINT "onboarding_kit_answers_case_id_onboarding_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."onboarding_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_kit_forms" ADD CONSTRAINT "onboarding_kit_forms_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_kit_renders" ADD CONSTRAINT "onboarding_kit_renders_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_kit_renders" ADD CONSTRAINT "onboarding_kit_renders_case_id_onboarding_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."onboarding_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_kit_renders" ADD CONSTRAINT "onboarding_kit_renders_signer_user_id_users_id_fk" FOREIGN KEY ("signer_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_kit_renders" ADD CONSTRAINT "onboarding_kit_renders_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_kit_renders" ADD CONSTRAINT "onboarding_kit_renders_signing_request_id_signing_requests_id_fk" FOREIGN KEY ("signing_request_id") REFERENCES "public"."signing_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_kit_reveals" ADD CONSTRAINT "onboarding_kit_reveals_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_kit_states" ADD CONSTRAINT "onboarding_kit_states_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_kit_states" ADD CONSTRAINT "onboarding_kit_states_case_id_onboarding_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."onboarding_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_kits" ADD CONSTRAINT "onboarding_kits_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_kit_answers_case_party_uq" ON "onboarding_kit_answers" USING btree ("case_id","party");--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_kit_forms_open_uq" ON "onboarding_kit_forms" USING btree ("org_id","code") WHERE "onboarding_kit_forms"."effective_to" is null;--> statement-breakpoint
CREATE INDEX "onboarding_kit_forms_lookup_idx" ON "onboarding_kit_forms" USING btree ("org_id","code","effective_from");--> statement-breakpoint
CREATE INDEX "onboarding_kit_renders_case_idx" ON "onboarding_kit_renders" USING btree ("case_id","form_code");--> statement-breakpoint
CREATE INDEX "onboarding_kit_renders_queue_idx" ON "onboarding_kit_renders" USING btree ("render_state","updated_at");--> statement-breakpoint
CREATE INDEX "onboarding_kit_renders_signer_idx" ON "onboarding_kit_renders" USING btree ("org_id","signer_user_id","sign_state");--> statement-breakpoint
CREATE INDEX "onboarding_kit_reveals_form_idx" ON "onboarding_kit_reveals" USING btree ("org_id","form_code","status");--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_kit_reveals_pending_uq" ON "onboarding_kit_reveals" USING btree ("org_id","form_code","lineage","revision") WHERE "onboarding_kit_reveals"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_kit_states_case_form_uq" ON "onboarding_kit_states" USING btree ("case_id","form_code");--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_kits_open_uq" ON "onboarding_kits" USING btree ("org_id") WHERE "onboarding_kits"."effective_to" is null;--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_kit_answers" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_kit_answers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_kit_answers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_kit_forms" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_kit_forms"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_kit_forms"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_kit_renders" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_kit_renders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_kit_renders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_kit_reveals" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_kit_reveals"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_kit_reveals"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_kit_states" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_kit_states"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_kit_states"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "onboarding_kits" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("onboarding_kits"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("onboarding_kits"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- HAND-WRITTEN START (joining kit guards): re-append this block if the migration is regenerated.
REVOKE DELETE, TRUNCATE ON onboarding_kits, onboarding_kit_forms, onboarding_kit_answers, onboarding_kit_states, onboarding_kit_renders, onboarding_kit_reveals FROM solarhr_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION onboarding_kit_renders_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.case_id IS DISTINCT FROM OLD.case_id
    OR NEW.org_id IS DISTINCT FROM OLD.org_id
    OR NEW.form_code IS DISTINCT FROM OLD.form_code
    OR NEW.purpose IS DISTINCT FROM OLD.purpose
    OR NEW.party IS DISTINCT FROM OLD.party
    OR NEW.slot IS DISTINCT FROM OLD.slot
    OR NEW.signer_user_id IS DISTINCT FROM OLD.signer_user_id
    OR NEW.data_hash IS DISTINCT FROM OLD.data_hash
    OR NEW.printed IS DISTINCT FROM OLD.printed
    OR NEW.in_full IS DISTINCT FROM OLD.in_full
    OR NEW.html_enc IS DISTINCT FROM OLD.html_enc THEN
    RAISE EXCEPTION 'what a joining form was printed from never changes: make a new one' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.sign_state <> 'unsigned'
    AND (NEW.sign_state IS DISTINCT FROM OLD.sign_state
      OR NEW.signed_at IS DISTINCT FROM OLD.signed_at
      OR NEW.signed_name IS DISTINCT FROM OLD.signed_name
      OR NEW.document_id IS DISTINCT FROM OLD.document_id
      OR NEW.signing_request_id IS DISTINCT FROM OLD.signing_request_id) THEN
    RAISE EXCEPTION 'a signature on a joining form never changes' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER onboarding_kit_renders_guard BEFORE UPDATE ON onboarding_kit_renders
  FOR EACH ROW EXECUTE FUNCTION onboarding_kit_renders_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION onboarding_kit_reveals_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id
    OR NEW.form_code IS DISTINCT FROM OLD.form_code
    OR NEW.identifiers IS DISTINCT FROM OLD.identifiers
    OR NEW.lineage IS DISTINCT FROM OLD.lineage
    OR NEW.revision IS DISTINCT FROM OLD.revision
    OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'what was asked to print in full never changes: propose again' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'pending' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'a decided proposal stays decided' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER onboarding_kit_reveals_guard BEFORE UPDATE ON onboarding_kit_reveals
  FOR EACH ROW EXECUTE FUNCTION onboarding_kit_reveals_guard();
-- HAND-WRITTEN END (joining kit guards)
