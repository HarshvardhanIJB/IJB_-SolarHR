CREATE TYPE "public"."reference_outcome" AS ENUM('applied', 'adopted');--> statement-breakpoint
CREATE TABLE "reference_ledger" (
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"module" text NOT NULL,
	"outcome" "reference_outcome" NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reference_ledger_org_id_key_pk" PRIMARY KEY("org_id","key")
);
--> statement-breakpoint
ALTER TABLE "reference_ledger" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "require_verified_rules" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "rule_field_provenance" ADD COLUMN "first_verified_by" uuid;--> statement-breakpoint
ALTER TABLE "rule_field_provenance" ADD COLUMN "first_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reference_ledger" ADD CONSTRAINT "reference_ledger_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "org_isolation" ON "reference_ledger" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("reference_ledger"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("reference_ledger"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- The ledger is only ever added to: the app role may read and insert, never change or remove.
REVOKE UPDATE, DELETE, TRUNCATE ON "reference_ledger" FROM solarhr_app;
