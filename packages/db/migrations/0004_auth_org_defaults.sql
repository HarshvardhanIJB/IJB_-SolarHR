ALTER TABLE "accounts" ALTER COLUMN "org_id" SET DEFAULT nullif(current_setting('app.org_id', true), '')::uuid;--> statement-breakpoint
ALTER TABLE "sessions" ALTER COLUMN "org_id" SET DEFAULT nullif(current_setting('app.org_id', true), '')::uuid;--> statement-breakpoint
ALTER TABLE "two_factors" ALTER COLUMN "org_id" SET DEFAULT nullif(current_setting('app.org_id', true), '')::uuid;