CREATE TYPE "public"."rule_submission_state" AS ENUM('none', 'pending', 'sent_back', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."rule_verification" AS ENUM('unverified', 'verified');--> statement-breakpoint
CREATE TYPE "public"."rule_version_status" AS ENUM('draft', 'approved', 'retired');--> statement-breakpoint
CREATE TABLE "rule_field_provenance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"field" text NOT NULL,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"confidence" text DEFAULT 'assumed' NOT NULL,
	"review" text DEFAULT '' NOT NULL,
	"note" text,
	"verification" "rule_verification" DEFAULT 'unverified' NOT NULL,
	"verified_by" uuid,
	"verified_at" timestamp with time zone,
	"verification_note" text,
	"entered_by" uuid,
	"entered_at" timestamp with time zone,
	"value_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rule_field_provenance_uq" UNIQUE("version_id","field")
);
--> statement-breakpoint
ALTER TABLE "rule_field_provenance" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rule_packs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"description" text,
	"regime_aware" boolean NOT NULL,
	"definition" jsonb NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rule_packs_org_key_uq" UNIQUE("org_id","key")
);
--> statement-breakpoint
ALTER TABLE "rule_packs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rule_pins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"ref_type" text NOT NULL,
	"ref_id" text NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"version_keys" jsonb NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rule_pins_ref_uq" UNIQUE("org_id","ref_type","ref_id"),
	CONSTRAINT "rule_pins_period_ck" CHECK ("rule_pins"."period_to" >= "rule_pins"."period_from")
);
--> statement-breakpoint
ALTER TABLE "rule_pins" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rule_revisions" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rule_revisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rule_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"version_key" text NOT NULL,
	"pack_key" text NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"scope_country" text NOT NULL,
	"scope_state" text,
	"scope_entity" text,
	"scope_grade" text,
	"regime" text,
	"status" "rule_version_status" DEFAULT 'draft' NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"source" text DEFAULT '' NOT NULL,
	"change_note" text DEFAULT '' NOT NULL,
	"values" jsonb NOT NULL,
	"submission" "rule_submission_state" DEFAULT 'none' NOT NULL,
	"origin" text DEFAULT 'edit' NOT NULL,
	"based_on_id" uuid,
	"replaces_base" boolean DEFAULT false NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"approval_request_id" uuid,
	"retired_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rule_versions_org_key_uq" UNIQUE("org_id","version_key"),
	CONSTRAINT "rule_versions_dates_ck" CHECK ("rule_versions"."effective_to" is null or "rule_versions"."effective_to" >= "rule_versions"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "rule_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rule_field_provenance" ADD CONSTRAINT "rule_field_provenance_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rule_field_provenance" ADD CONSTRAINT "rule_field_provenance_version_id_rule_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."rule_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rule_packs" ADD CONSTRAINT "rule_packs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rule_pins" ADD CONSTRAINT "rule_pins_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rule_revisions" ADD CONSTRAINT "rule_revisions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rule_versions" ADD CONSTRAINT "rule_versions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rule_field_provenance_org_idx" ON "rule_field_provenance" USING btree ("org_id","verification");--> statement-breakpoint
CREATE INDEX "rule_versions_pack_idx" ON "rule_versions" USING btree ("org_id","pack_key","effective_from");--> statement-breakpoint
CREATE INDEX "rule_versions_status_idx" ON "rule_versions" USING btree ("org_id","status");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "rule_field_provenance" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("rule_field_provenance"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("rule_field_provenance"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "rule_packs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("rule_packs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("rule_packs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "rule_pins" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("rule_pins"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("rule_pins"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "rule_revisions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("rule_revisions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("rule_revisions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "rule_versions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("rule_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("rule_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);