CREATE TYPE "public"."org_import_status" AS ENUM('draft', 'submitted', 'committed', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."position_change_kind" AS ENUM('create', 'update', 'freeze', 'unfreeze', 'close', 'move', 'reporting_line');--> statement-breakpoint
CREATE TYPE "public"."position_change_status" AS ENUM('pending', 'approved', 'rejected', 'sent_back', 'withdrawn');--> statement-breakpoint
CREATE TYPE "public"."position_status" AS ENUM('active', 'frozen', 'planned', 'closed');--> statement-breakpoint
CREATE TABLE "cost_centres" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cost_centres_org_code_uq" UNIQUE("org_id","code")
);
--> statement-breakpoint
ALTER TABLE "cost_centres" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "designations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "designations_org_code_uq" UNIQUE("org_id","code")
);
--> statement-breakpoint
ALTER TABLE "designations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "employments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"position_id" uuid NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date,
	"end_reason" text,
	"source" text DEFAULT 'manual' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employments_dates_ck" CHECK ("employments"."end_date" is null or "employments"."end_date" >= "employments"."start_date")
);
--> statement-breakpoint
ALTER TABLE "employments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "grades" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"label" text NOT NULL,
	"rank" integer NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "grades_org_code_uq" UNIQUE("org_id","code")
);
--> statement-breakpoint
ALTER TABLE "grades" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "org_import_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"spec_key" text DEFAULT 'org.hierarchy' NOT NULL,
	"status" "org_import_status" DEFAULT 'draft' NOT NULL,
	"file_name" text NOT NULL,
	"file_sha256" text NOT NULL,
	"rows" jsonb NOT NULL,
	"mapping" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"decisions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"summary" jsonb,
	"submitted_at" timestamp with time zone,
	"committed_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "org_import_batches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "people" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"full_name" text NOT NULL,
	"work_email" text,
	"phone" text,
	"user_id" uuid,
	"import_ref" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "people" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "position_change_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" "position_change_kind" NOT NULL,
	"status" "position_change_status" DEFAULT 'pending' NOT NULL,
	"position_id" uuid,
	"payload" jsonb NOT NULL,
	"effective_from" date NOT NULL,
	"reason" text,
	"label" text NOT NULL,
	"department_id" uuid,
	"legal_entity_id" uuid,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "position_change_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "position_descriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"position_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"summary" text NOT NULL,
	"responsibilities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"requirements" text,
	"effective_from" date NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "position_descriptions_version_uq" UNIQUE("position_id","version")
);
--> statement-breakpoint
ALTER TABLE "position_descriptions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "position_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"position_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"status" "position_status" DEFAULT 'active' NOT NULL,
	"title" text NOT NULL,
	"designation_id" uuid,
	"department_id" uuid NOT NULL,
	"grade_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"location_id" uuid,
	"cost_centre_id" uuid,
	"reports_to_position_id" uuid,
	"reports_to_inferred" boolean DEFAULT false NOT NULL,
	"is_department_head" boolean DEFAULT false NOT NULL,
	"change_request_id" uuid,
	"change_reason" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "position_versions_start_uq" UNIQUE("position_id","effective_from"),
	CONSTRAINT "position_versions_dates_ck" CHECK ("position_versions"."effective_to" is null or "position_versions"."effective_to" >= "position_versions"."effective_from"),
	CONSTRAINT "position_versions_not_self_ck" CHECK ("position_versions"."reports_to_position_id" is null or "position_versions"."reports_to_position_id" <> "position_versions"."position_id")
);
--> statement-breakpoint
ALTER TABLE "position_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "positions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"import_ref" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "positions_org_code_uq" UNIQUE("org_id","code")
);
--> statement-breakpoint
ALTER TABLE "positions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cost_centres" ADD CONSTRAINT "cost_centres_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "designations" ADD CONSTRAINT "designations_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employments" ADD CONSTRAINT "employments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employments" ADD CONSTRAINT "employments_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employments" ADD CONSTRAINT "employments_position_id_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grades" ADD CONSTRAINT "grades_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_import_batches" ADD CONSTRAINT "org_import_batches_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_change_requests" ADD CONSTRAINT "position_change_requests_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_change_requests" ADD CONSTRAINT "position_change_requests_position_id_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_change_requests" ADD CONSTRAINT "position_change_requests_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_change_requests" ADD CONSTRAINT "position_change_requests_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_descriptions" ADD CONSTRAINT "position_descriptions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_descriptions" ADD CONSTRAINT "position_descriptions_position_id_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_versions" ADD CONSTRAINT "position_versions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_versions" ADD CONSTRAINT "position_versions_position_id_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_versions" ADD CONSTRAINT "position_versions_designation_id_designations_id_fk" FOREIGN KEY ("designation_id") REFERENCES "public"."designations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_versions" ADD CONSTRAINT "position_versions_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_versions" ADD CONSTRAINT "position_versions_grade_id_grades_id_fk" FOREIGN KEY ("grade_id") REFERENCES "public"."grades"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_versions" ADD CONSTRAINT "position_versions_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_versions" ADD CONSTRAINT "position_versions_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_versions" ADD CONSTRAINT "position_versions_cost_centre_id_cost_centres_id_fk" FOREIGN KEY ("cost_centre_id") REFERENCES "public"."cost_centres"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_versions" ADD CONSTRAINT "position_versions_reports_to_position_id_positions_id_fk" FOREIGN KEY ("reports_to_position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "positions" ADD CONSTRAINT "positions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "employments_position_idx" ON "employments" USING btree ("position_id","start_date");--> statement-breakpoint
CREATE INDEX "employments_person_idx" ON "employments" USING btree ("person_id","start_date");--> statement-breakpoint
CREATE UNIQUE INDEX "org_import_batches_committed_uq" ON "org_import_batches" USING btree ("org_id","file_sha256") WHERE "org_import_batches"."status" = 'committed';--> statement-breakpoint
CREATE INDEX "org_import_batches_status_idx" ON "org_import_batches" USING btree ("org_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "people_user_uq" ON "people" USING btree ("org_id","user_id") WHERE "people"."user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "people_import_ref_uq" ON "people" USING btree ("org_id","import_ref") WHERE "people"."import_ref" is not null;--> statement-breakpoint
CREATE INDEX "people_name_idx" ON "people" USING btree ("org_id","full_name");--> statement-breakpoint
CREATE INDEX "position_change_requests_status_idx" ON "position_change_requests" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "position_change_requests_position_idx" ON "position_change_requests" USING btree ("position_id");--> statement-breakpoint
CREATE INDEX "position_versions_position_idx" ON "position_versions" USING btree ("position_id","effective_from");--> statement-breakpoint
CREATE INDEX "position_versions_department_idx" ON "position_versions" USING btree ("org_id","department_id");--> statement-breakpoint
CREATE INDEX "position_versions_reports_to_idx" ON "position_versions" USING btree ("reports_to_position_id");--> statement-breakpoint
CREATE UNIQUE INDEX "positions_import_ref_uq" ON "positions" USING btree ("org_id","import_ref") WHERE "positions"."import_ref" is not null;--> statement-breakpoint
CREATE POLICY "org_isolation" ON "cost_centres" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("cost_centres"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("cost_centres"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "designations" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("designations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("designations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "employments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("employments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("employments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "grades" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("grades"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("grades"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "org_import_batches" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("org_import_batches"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("org_import_batches"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "people" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("people"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("people"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "position_change_requests" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("position_change_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("position_change_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "position_descriptions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("position_descriptions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("position_descriptions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "position_versions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("position_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("position_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "positions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("positions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("positions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);