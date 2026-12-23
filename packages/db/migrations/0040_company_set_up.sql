CREATE TYPE "public"."company_change_kind" AS ENUM('create', 'update', 'close', 'delete', 'set_limit');--> statement-breakpoint
CREATE TYPE "public"."company_change_status" AS ENUM('pending', 'approved', 'rejected', 'sent_back', 'withdrawn');--> statement-breakpoint
CREATE TYPE "public"."company_change_subject" AS ENUM('entity', 'location', 'workflow_limit');--> statement-breakpoint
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
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "company_change_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "legal_entities" ADD COLUMN "closed_on" date;--> statement-breakpoint
ALTER TABLE "locations" ADD COLUMN "closed_on" date;--> statement-breakpoint
ALTER TABLE "company_change_requests" ADD CONSTRAINT "company_change_requests_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "company_change_requests_status_idx" ON "company_change_requests" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "company_change_requests_target_idx" ON "company_change_requests" USING btree ("org_id","subject","target_id");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "company_change_requests" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("company_change_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("company_change_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);