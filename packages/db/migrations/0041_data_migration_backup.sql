CREATE TYPE "public"."backup_run_kind" AS ENUM('backup', 'restore_test');--> statement-breakpoint
CREATE TYPE "public"."backup_run_status" AS ENUM('running', 'ok', 'failed');--> statement-breakpoint
CREATE TABLE "backup_document_objects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"first_run_id" uuid,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"copied_at" timestamp with time zone,
	"problem" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "backup_document_objects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "backup_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" "backup_run_kind" NOT NULL,
	"status" "backup_run_status" DEFAULT 'running' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"object_key" text,
	"manifest_key" text,
	"size_bytes" bigint,
	"checksum" text,
	"key_fingerprint" text,
	"migration_level" integer,
	"manifest" jsonb,
	"second_copy" boolean DEFAULT false NOT NULL,
	"tested_run_id" uuid,
	"checks" jsonb,
	"error" text,
	"pruned_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "backup_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "backup_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"keep_daily" integer DEFAULT 7 NOT NULL,
	"keep_weekly" integer DEFAULT 4 NOT NULL,
	"keep_monthly" integer DEFAULT 12 NOT NULL,
	"last_alert_key" text,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "backup_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "migration_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"step" text NOT NULL,
	"spec_key" text NOT NULL,
	"file_name" text NOT NULL,
	"file_sha256" text NOT NULL,
	"status" text NOT NULL,
	"row_count" integer DEFAULT 0 NOT NULL,
	"warning_count" integer DEFAULT 0 NOT NULL,
	"issues" jsonb,
	"source_totals" jsonb,
	"pay_total_enc" text,
	"exception_rows" jsonb,
	"exceptions_accepted_by" uuid,
	"exceptions_accepted_at" timestamp with time zone,
	"payload_enc" text,
	"payload_purged_at" timestamp with time zone,
	"approval_request_id" uuid,
	"summary" jsonb,
	"submitted_at" timestamp with time zone,
	"committed_at" timestamp with time zone,
	"approved_by" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "migration_batches_step_ck" CHECK ("migration_batches"."step" in ('people', 'identifiers', 'leave', 'pay')),
	CONSTRAINT "migration_batches_status_ck" CHECK ("migration_batches"."status" in ('dry_run_errors', 'dry_run_clean', 'awaiting_approval', 'committed', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE "migration_batches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "leave_ledger_entries" DROP CONSTRAINT "leave_ledger_entries_kind_ck";--> statement-breakpoint
ALTER TABLE "leave_ledger_entries" DROP CONSTRAINT "leave_ledger_entries_source_ck";--> statement-breakpoint
ALTER TABLE "leave_ledger_entries" DROP CONSTRAINT "leave_ledger_entries_sign_ck";--> statement-breakpoint
ALTER TABLE "backup_document_objects" ADD CONSTRAINT "backup_document_objects_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_settings" ADD CONSTRAINT "backup_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "migration_batches" ADD CONSTRAINT "migration_batches_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "backup_document_objects_key_uq" ON "backup_document_objects" USING btree ("org_id","storage_key");--> statement-breakpoint
CREATE INDEX "backup_runs_kind_idx" ON "backup_runs" USING btree ("org_id","kind","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "backup_settings_org_uq" ON "backup_settings" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "migration_batches_file_uq" ON "migration_batches" USING btree ("org_id","spec_key","file_sha256") WHERE "migration_batches"."status" in ('dry_run_clean', 'awaiting_approval', 'committed');--> statement-breakpoint
CREATE INDEX "migration_batches_step_idx" ON "migration_batches" USING btree ("org_id","step","created_at");--> statement-breakpoint
ALTER TABLE "leave_ledger_entries" ADD CONSTRAINT "leave_ledger_entries_kind_ck" CHECK ("leave_ledger_entries"."kind" in ('credit', 'debit', 'adjustment', 'expiry', 'opening'));--> statement-breakpoint
ALTER TABLE "leave_ledger_entries" ADD CONSTRAINT "leave_ledger_entries_source_ck" CHECK ("leave_ledger_entries"."source_type" in ('accrual', 'comp_off', 'request', 'request_release', 'adjustment', 'expiry', 'opening'));--> statement-breakpoint
ALTER TABLE "leave_ledger_entries" ADD CONSTRAINT "leave_ledger_entries_sign_ck" CHECK (("leave_ledger_entries"."kind" = 'credit' and "leave_ledger_entries"."milli_days" > 0)
        or ("leave_ledger_entries"."kind" in ('debit', 'expiry') and "leave_ledger_entries"."milli_days" < 0)
        or ("leave_ledger_entries"."kind" in ('adjustment', 'opening') and "leave_ledger_entries"."milli_days" <> 0));--> statement-breakpoint
CREATE POLICY "org_isolation" ON "backup_document_objects" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("backup_document_objects"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("backup_document_objects"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "backup_runs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("backup_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("backup_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "backup_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("backup_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("backup_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "migration_batches" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("migration_batches"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("migration_batches"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);-- Backup history is never removed by the application (WP-64).
REVOKE DELETE, TRUNCATE ON backup_runs, backup_document_objects, backup_settings FROM solarhr_app;
--> statement-breakpoint
-- A batch is never removed; its sealed rows are blanked once it is committed or rejected, and not before.
REVOKE DELETE, TRUNCATE ON migration_batches FROM solarhr_app;
