CREATE TABLE "attendance_code_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"effective_from" date NOT NULL,
	"codes" jsonb NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_code_sets_org_version_uq" UNIQUE("org_id","version")
);
--> statement-breakpoint
ALTER TABLE "attendance_code_sets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_late_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"month_from" date NOT NULL,
	"ordinal" integer NOT NULL,
	"work_date" date NOT NULL,
	"arrival_dates" text[] NOT NULL,
	"allowance_dates" text[] DEFAULT '{}'::text[] NOT NULL,
	"milli_days" integer NOT NULL,
	"leave_type_code" text,
	"leave_milli" integer DEFAULT 0 NOT NULL,
	"lop_milli" integer DEFAULT 0 NOT NULL,
	"decision" text NOT NULL,
	"reason" text,
	"leave_adjustment_id" uuid,
	"loss_of_pay_id" uuid,
	"version_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"reversal_reason" text,
	"reversed_by" uuid,
	"reversed_at" timestamp with time zone,
	"reversal_adjustment_id" uuid,
	"reversal_loss_of_pay_id" uuid,
	"loss_of_pay_refusal" text,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_late_decisions_decision_ck" CHECK ("attendance_late_decisions"."decision" in ('confirmed', 'dismissed', 'reversed', 'void')),
	CONSTRAINT "attendance_late_decisions_days_ck" CHECK ("attendance_late_decisions"."milli_days" > 0 and "attendance_late_decisions"."leave_milli" >= 0 and "attendance_late_decisions"."lop_milli" >= 0 and "attendance_late_decisions"."leave_milli" + "attendance_late_decisions"."lop_milli" <= "attendance_late_decisions"."milli_days")
);
--> statement-breakpoint
ALTER TABLE "attendance_late_decisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "statutory_muster_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"layout_id" uuid NOT NULL,
	"layout_version" integer NOT NULL,
	"provisional" boolean NOT NULL,
	"format" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"error_code" text,
	"document" jsonb NOT NULL,
	"document_id" uuid,
	"file_sha256" text,
	"row_count" integer NOT NULL,
	"person_ids" uuid[] NOT NULL,
	"made_by" uuid NOT NULL,
	"made_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ready_at" timestamp with time zone,
	CONSTRAINT "statutory_muster_files_format_ck" CHECK ("statutory_muster_files"."format" in ('xlsx', 'pdf')),
	CONSTRAINT "statutory_muster_files_status_ck" CHECK ("statutory_muster_files"."status" in ('queued', 'ready', 'failed')),
	CONSTRAINT "statutory_muster_files_ready_ck" CHECK ("statutory_muster_files"."status" <> 'ready' or "statutory_muster_files"."document_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "statutory_muster_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "statutory_muster_layouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"version" integer NOT NULL,
	"name" text NOT NULL,
	"definition" jsonb NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "statutory_muster_layouts_org_key_version_uq" UNIQUE("org_id","key","version")
);
--> statement-breakpoint
ALTER TABLE "statutory_muster_layouts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "statutory_muster_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"cycle_from" date NOT NULL,
	"field" text NOT NULL,
	"value" text NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "statutory_muster_notes_uq" UNIQUE("org_id","person_id","cycle_from","field")
);
--> statement-breakpoint
ALTER TABLE "statutory_muster_notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance_code_sets" ADD CONSTRAINT "attendance_code_sets_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_late_decisions" ADD CONSTRAINT "attendance_late_decisions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_late_decisions" ADD CONSTRAINT "attendance_late_decisions_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_muster_files" ADD CONSTRAINT "statutory_muster_files_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_muster_files" ADD CONSTRAINT "statutory_muster_files_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_muster_files" ADD CONSTRAINT "statutory_muster_files_layout_id_statutory_muster_layouts_id_fk" FOREIGN KEY ("layout_id") REFERENCES "public"."statutory_muster_layouts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_muster_layouts" ADD CONSTRAINT "statutory_muster_layouts_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_muster_notes" ADD CONSTRAINT "statutory_muster_notes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_muster_notes" ADD CONSTRAINT "statutory_muster_notes_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_late_decisions_open_uq" ON "attendance_late_decisions" USING btree ("org_id","person_id","month_from","ordinal") WHERE "attendance_late_decisions"."decision" in ('confirmed', 'dismissed');--> statement-breakpoint
CREATE INDEX "attendance_late_decisions_person_idx" ON "attendance_late_decisions" USING btree ("org_id","person_id","month_from");--> statement-breakpoint
CREATE INDEX "statutory_muster_files_entity_idx" ON "statutory_muster_files" USING btree ("org_id","legal_entity_id","period_from");--> statement-breakpoint
CREATE INDEX "statutory_muster_files_status_idx" ON "statutory_muster_files" USING btree ("org_id","status");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_code_sets" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_code_sets"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_code_sets"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "attendance_late_decisions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("attendance_late_decisions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("attendance_late_decisions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "statutory_muster_files" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("statutory_muster_files"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("statutory_muster_files"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "statutory_muster_layouts" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("statutory_muster_layouts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("statutory_muster_layouts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "statutory_muster_notes" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("statutory_muster_notes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("statutory_muster_notes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- >>> Muster and day codes (hand-written SQL: keep this block together when renumbering at a join) >>>
-- A code set and a muster layout version are never edited or removed: a change is a new version.
-- Decisions, notes and files are kept; the application role removes none of them.
REVOKE UPDATE, DELETE, TRUNCATE ON attendance_code_sets, statutory_muster_layouts FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON attendance_late_decisions, statutory_muster_notes, statutory_muster_files FROM solarhr_app;
-- <<< end of Muster and day codes <<<
