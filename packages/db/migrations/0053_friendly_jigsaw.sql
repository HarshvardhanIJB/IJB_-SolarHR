CREATE TABLE "report_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"report_id" text NOT NULL,
	"format" text NOT NULL,
	"filters" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"row_count" integer,
	"rights" text,
	"document_id" uuid,
	"error_code" text,
	"claimed_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_exports_format_ck" CHECK ("report_exports"."format" in ('xlsx', 'pdf')),
	CONSTRAINT "report_exports_status_ck" CHECK ("report_exports"."status" in ('queued', 'running', 'ready', 'failed', 'expired'))
);
--> statement-breakpoint
ALTER TABLE "report_exports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "report_exports" ADD CONSTRAINT "report_exports_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_exports" ADD CONSTRAINT "report_exports_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_exports" ADD CONSTRAINT "report_exports_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "report_exports_requester_idx" ON "report_exports" USING btree ("org_id","requested_by","created_at");--> statement-breakpoint
CREATE INDEX "report_exports_status_idx" ON "report_exports" USING btree ("status");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "report_exports" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("report_exports"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("report_exports"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "requester_only" ON "report_exports" AS RESTRICTIVE FOR ALL TO "solarhr_app" USING (nullif(current_setting('app.user_id', true), '')::uuid is null or "report_exports"."requested_by" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK (nullif(current_setting('app.user_id', true), '')::uuid is null or "report_exports"."requested_by" = nullif(current_setting('app.user_id', true), '')::uuid);
--> statement-breakpoint
-- WP-60 hand-written block: re-append after regenerating.
-- A report export is a record of what was taken: the application never deletes one.
REVOKE DELETE, TRUNCATE ON report_exports FROM solarhr_app;
