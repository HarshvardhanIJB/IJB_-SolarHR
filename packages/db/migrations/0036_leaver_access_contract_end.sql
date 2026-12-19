ALTER TABLE "employment_details" ADD COLUMN "contract_end_date" date;--> statement-breakpoint
ALTER TABLE "payroll_output_settings" ADD COLUMN "release_access_days" integer DEFAULT 14 NOT NULL;--> statement-breakpoint
ALTER TABLE "employment_details" ADD CONSTRAINT "employment_details_contract_ck" CHECK ("employment_details"."contract_end_date" is null or ("employment_details"."employment_type" = 'fixed_term' and ("employment_details"."date_of_joining" is null or "employment_details"."contract_end_date" >= "employment_details"."date_of_joining")));--> statement-breakpoint
ALTER TABLE "payroll_output_settings" ADD CONSTRAINT "payroll_output_settings_release_access_ck" CHECK ("payroll_output_settings"."release_access_days" between 1 and 90);--> statement-breakpoint
-- Contract ends were kept on the joining conversion only; the daily job now reads them from the
-- employment's details (hand-written). Copied once for those already converted, and only where the
-- details have none, are still fixed-term and the date fits the joining date (the check above).
-- Nothing to do on an empty database or a second time.
UPDATE "employment_details" AS d SET "contract_end_date" = c."contract_end_date"
  FROM "joining_conversions" AS c
 WHERE c."employment_id" = d."employment_id" AND c."org_id" = d."org_id"
   AND c."status" = 'converted' AND c."contract_end_date" IS NOT NULL
   AND d."contract_end_date" IS NULL AND d."employment_type" = 'fixed_term'
   AND (d."date_of_joining" IS NULL OR c."contract_end_date" >= d."date_of_joining");
