CREATE TABLE "demo_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"page_path" text NOT NULL,
	"role_key" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"noted_at" timestamp with time zone,
	"noted_by" uuid,
	"created_by" uuid,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "demo_suggestions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "demo_suggestions" ADD CONSTRAINT "demo_suggestions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "demo_suggestions_org_created_idx" ON "demo_suggestions" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "demo_suggestions_org_page_idx" ON "demo_suggestions" USING btree ("org_id","page_path");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "demo_suggestions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("demo_suggestions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("demo_suggestions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);