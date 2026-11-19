CREATE TYPE "public"."document_reminder_kind" AS ENUM('lead', 'expired');--> statement-breakpoint
CREATE TYPE "public"."document_status" AS ENUM('active', 'deleted', 'purge_due', 'purged');--> statement-breakpoint
CREATE TYPE "public"."document_version_source" AS ENUM('upload', 'generated', 'signed');--> statement-breakpoint
CREATE TYPE "public"."document_scan_status" AS ENUM('not_scanned', 'clean', 'infected');--> statement-breakpoint
CREATE TYPE "public"."document_upload_status" AS ENUM('pending', 'completed', 'rejected', 'expired');--> statement-breakpoint
CREATE TYPE "public"."render_request_status" AS ENUM('queued', 'running', 'done', 'failed');--> statement-breakpoint
CREATE TYPE "public"."template_kind" AS ENUM('letter', 'email', 'form');--> statement-breakpoint
CREATE TYPE "public"."template_version_status" AS ENUM('draft', 'pending_approval', 'published', 'retired');--> statement-breakpoint
CREATE TYPE "public"."signature_method" AS ENUM('typed', 'drawn');--> statement-breakpoint
CREATE TYPE "public"."signer_status" AS ENUM('waiting', 'pending', 'signed', 'declined', 'expired', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."signing_request_status" AS ENUM('pending', 'completed', 'declined', 'expired', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."import_run_status" AS ENUM('committed');--> statement-breakpoint
CREATE TABLE "document_consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"subject_user_id" uuid NOT NULL,
	"document_type_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"text_version" text NOT NULL,
	"text_sha256" text NOT NULL,
	"accepted_at" timestamp with time zone NOT NULL,
	"recorded_by" uuid NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "document_consents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "document_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"kind" "document_reminder_kind" NOT NULL,
	"lead_days" integer NOT NULL,
	"for_expiry_on" date NOT NULL,
	"notified" boolean DEFAULT true NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "document_reminders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "document_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"allowed_media_types" text[] NOT NULL,
	"max_size_bytes" integer NOT NULL,
	"expires" boolean DEFAULT false NOT NULL,
	"reminder_lead_days" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"retention_days" integer,
	"sensitive" boolean DEFAULT false NOT NULL,
	"read_permission" text,
	"consent_required" boolean DEFAULT false NOT NULL,
	"consent_purpose" text,
	"consent_text_version" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_types_org_key_uq" UNIQUE("org_id","key")
);
--> statement-breakpoint
ALTER TABLE "document_types" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "document_upload_intents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_type_id" uuid NOT NULL,
	"document_id" uuid,
	"new_document_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"owner_entity_type" text NOT NULL,
	"owner_entity_id" uuid NOT NULL,
	"subject_user_id" uuid,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"title" text NOT NULL,
	"file_name" text NOT NULL,
	"declared_media_type" text NOT NULL,
	"declared_size_bytes" integer NOT NULL,
	"expires_on" date,
	"status" "document_upload_status" DEFAULT 'pending' NOT NULL,
	"rejection_code" text,
	"requested_by" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "document_upload_intents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "document_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"storage_key" text NOT NULL,
	"file_name" text NOT NULL,
	"media_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"source" "document_version_source" DEFAULT 'upload' NOT NULL,
	"scan_status" "document_scan_status" DEFAULT 'not_scanned' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"purged_at" timestamp with time zone,
	CONSTRAINT "document_versions_doc_no_uq" UNIQUE("document_id","version_no")
);
--> statement-breakpoint
ALTER TABLE "document_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_type_id" uuid NOT NULL,
	"owner_entity_type" text NOT NULL,
	"owner_entity_id" uuid NOT NULL,
	"subject_user_id" uuid,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"title" text NOT NULL,
	"status" "document_status" DEFAULT 'active' NOT NULL,
	"current_version_id" uuid,
	"expires_on" date,
	"retention_until" date,
	"correction_requested_at" timestamp with time zone,
	"correction_requested_by" uuid,
	"correction_note" text,
	"purge_marked_at" timestamp with time zone,
	"purged_at" timestamp with time zone,
	"purged_by" uuid,
	"deleted_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "document_render_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"template_version_id" uuid NOT NULL,
	"status" "render_request_status" DEFAULT 'queued' NOT NULL,
	"data_enc" text,
	"reveal_sensitive" boolean DEFAULT false NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"department_id" uuid,
	"subject_user_id" uuid,
	"owner_entity_type" text NOT NULL,
	"owner_entity_id" uuid NOT NULL,
	"document_type_id" uuid,
	"title" text NOT NULL,
	"issue_date" date NOT NULL,
	"requested_by" uuid NOT NULL,
	"result_document_id" uuid,
	"letter_number" text,
	"error_code" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "document_render_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "document_template_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"status" "template_version_status" DEFAULT 'draft' NOT NULL,
	"subject" text,
	"body_html" text NOT NULL,
	"fields" jsonb NOT NULL,
	"options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"published_at" timestamp with time zone,
	"published_by" uuid,
	"retired_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_template_versions_no_uq" UNIQUE("template_id","version_no")
);
--> statement-breakpoint
ALTER TABLE "document_template_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "document_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"kind" "template_kind" NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"number_kind" text,
	"document_type_key" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_templates_org_key_uq" UNIQUE("org_id","key")
);
--> statement-breakpoint
ALTER TABLE "document_templates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "generated_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"template_version_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"document_version_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"subject_user_id" uuid,
	"letter_number" text,
	"merge_data_hash" text NOT NULL,
	"generated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "generated_documents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "signatures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"signer_row_id" uuid NOT NULL,
	"signer_user_id" uuid NOT NULL,
	"signed_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"consent_text" text NOT NULL,
	"method" "signature_method" NOT NULL,
	"typed_name" text,
	"artefact_png" "bytea",
	"artefact_sha256" text NOT NULL,
	"version_before_id" uuid NOT NULL,
	"doc_sha256_before" text NOT NULL,
	"version_after_id" uuid NOT NULL,
	"doc_sha256_after" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "signatures_signer_uq" UNIQUE("signer_row_id")
);
--> statement-breakpoint
ALTER TABLE "signatures" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "signing_request_signers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"order_no" integer NOT NULL,
	"role_label" text NOT NULL,
	"status" "signer_status" DEFAULT 'waiting' NOT NULL,
	"decline_reason" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "signing_request_signers_order_uq" UNIQUE("request_id","order_no"),
	CONSTRAINT "signing_request_signers_user_uq" UNIQUE("request_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "signing_request_signers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "signing_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"document_id" uuid NOT NULL,
	"base_version_id" uuid NOT NULL,
	"result_version_id" uuid,
	"title" text NOT NULL,
	"status" "signing_request_status" DEFAULT 'pending' NOT NULL,
	"consent_text" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"closed_reason" text,
	"block_placement" text DEFAULT 'last_page' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "signing_requests_ref_uq" UNIQUE("org_id","reference")
);
--> statement-breakpoint
ALTER TABLE "signing_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "import_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"spec_key" text NOT NULL,
	"spec_version" integer NOT NULL,
	"file_name" text NOT NULL,
	"file_sha256" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" "import_run_status" DEFAULT 'committed' NOT NULL,
	"row_count" integer NOT NULL,
	"warning_count" integer DEFAULT 0 NOT NULL,
	"summary" jsonb,
	"committed_by" uuid,
	"committed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "import_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_consents" ADD CONSTRAINT "document_consents_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_consents" ADD CONSTRAINT "document_consents_document_type_id_document_types_id_fk" FOREIGN KEY ("document_type_id") REFERENCES "public"."document_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_reminders" ADD CONSTRAINT "document_reminders_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_reminders" ADD CONSTRAINT "document_reminders_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_types" ADD CONSTRAINT "document_types_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_upload_intents" ADD CONSTRAINT "document_upload_intents_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_upload_intents" ADD CONSTRAINT "document_upload_intents_document_type_id_document_types_id_fk" FOREIGN KEY ("document_type_id") REFERENCES "public"."document_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_document_type_id_document_types_id_fk" FOREIGN KEY ("document_type_id") REFERENCES "public"."document_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_render_requests" ADD CONSTRAINT "document_render_requests_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_render_requests" ADD CONSTRAINT "document_render_requests_template_version_id_document_template_versions_id_fk" FOREIGN KEY ("template_version_id") REFERENCES "public"."document_template_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_render_requests" ADD CONSTRAINT "document_render_requests_document_type_id_document_types_id_fk" FOREIGN KEY ("document_type_id") REFERENCES "public"."document_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_template_versions" ADD CONSTRAINT "document_template_versions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_template_versions" ADD CONSTRAINT "document_template_versions_template_id_document_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."document_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_templates" ADD CONSTRAINT "document_templates_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_template_version_id_document_template_versions_id_fk" FOREIGN KEY ("template_version_id") REFERENCES "public"."document_template_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_document_version_id_document_versions_id_fk" FOREIGN KEY ("document_version_id") REFERENCES "public"."document_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signatures" ADD CONSTRAINT "signatures_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signatures" ADD CONSTRAINT "signatures_request_id_signing_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."signing_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signatures" ADD CONSTRAINT "signatures_signer_row_id_signing_request_signers_id_fk" FOREIGN KEY ("signer_row_id") REFERENCES "public"."signing_request_signers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signatures" ADD CONSTRAINT "signatures_version_before_id_document_versions_id_fk" FOREIGN KEY ("version_before_id") REFERENCES "public"."document_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signatures" ADD CONSTRAINT "signatures_version_after_id_document_versions_id_fk" FOREIGN KEY ("version_after_id") REFERENCES "public"."document_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_request_signers" ADD CONSTRAINT "signing_request_signers_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_request_signers" ADD CONSTRAINT "signing_request_signers_request_id_signing_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."signing_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_requests" ADD CONSTRAINT "signing_requests_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_requests" ADD CONSTRAINT "signing_requests_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_requests" ADD CONSTRAINT "signing_requests_base_version_id_document_versions_id_fk" FOREIGN KEY ("base_version_id") REFERENCES "public"."document_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_requests" ADD CONSTRAINT "signing_requests_result_version_id_document_versions_id_fk" FOREIGN KEY ("result_version_id") REFERENCES "public"."document_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_consents_subject_idx" ON "document_consents" USING btree ("org_id","subject_user_id","document_type_id");--> statement-breakpoint
CREATE UNIQUE INDEX "document_reminders_once_uq" ON "document_reminders" USING btree ("document_id","kind","lead_days","for_expiry_on");--> statement-breakpoint
CREATE INDEX "document_upload_intents_status_idx" ON "document_upload_intents" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "document_versions_doc_idx" ON "document_versions" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "documents_owner_idx" ON "documents" USING btree ("org_id","owner_entity_type","owner_entity_id");--> statement-breakpoint
CREATE INDEX "documents_subject_idx" ON "documents" USING btree ("org_id","subject_user_id");--> statement-breakpoint
CREATE INDEX "documents_expiry_idx" ON "documents" USING btree ("org_id","expires_on") WHERE "documents"."expires_on" is not null;--> statement-breakpoint
CREATE INDEX "documents_retention_idx" ON "documents" USING btree ("org_id","retention_until") WHERE "documents"."retention_until" is not null;--> statement-breakpoint
CREATE INDEX "document_render_requests_status_idx" ON "document_render_requests" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "document_template_versions_status_idx" ON "document_template_versions" USING btree ("template_id","status");--> statement-breakpoint
CREATE INDEX "generated_documents_template_idx" ON "generated_documents" USING btree ("template_version_id");--> statement-breakpoint
CREATE INDEX "generated_documents_document_idx" ON "generated_documents" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "signatures_request_idx" ON "signatures" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "signing_request_signers_user_idx" ON "signing_request_signers" USING btree ("org_id","user_id","status");--> statement-breakpoint
CREATE INDEX "signing_requests_document_idx" ON "signing_requests" USING btree ("document_id");--> statement-breakpoint
CREATE UNIQUE INDEX "import_runs_idempotency_uq" ON "import_runs" USING btree ("org_id","spec_key","idempotency_key");--> statement-breakpoint
CREATE INDEX "import_runs_spec_idx" ON "import_runs" USING btree ("org_id","spec_key");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "document_consents" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("document_consents"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("document_consents"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "document_reminders" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("document_reminders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("document_reminders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "document_types" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("document_types"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("document_types"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "document_upload_intents" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("document_upload_intents"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("document_upload_intents"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "document_versions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("document_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("document_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "documents" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("documents"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("documents"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "document_render_requests" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("document_render_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("document_render_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "document_template_versions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("document_template_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("document_template_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "document_templates" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("document_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("document_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "generated_documents" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("generated_documents"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("generated_documents"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "signatures" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("signatures"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("signatures"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "signing_request_signers" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("signing_request_signers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("signing_request_signers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "signing_requests" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("signing_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("signing_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "import_runs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("import_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("import_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);