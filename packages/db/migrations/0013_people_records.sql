CREATE TYPE "public"."person_address_kind" AS ENUM('current', 'permanent');--> statement-breakpoint
CREATE TYPE "public"."person_change_status" AS ENUM('pending', 'active', 'superseded', 'rejected', 'withdrawn');--> statement-breakpoint
CREATE TYPE "public"."employment_type" AS ENUM('permanent', 'fixed_term', 'probation', 'intern', 'consultant');--> statement-breakpoint
CREATE TYPE "public"."person_identifier_kind" AS ENUM('aadhaar', 'pan', 'uan', 'esic');--> statement-breakpoint
CREATE TYPE "public"."nomination_type" AS ENUM('pf', 'gratuity', 'insurance');--> statement-breakpoint
CREATE TABLE "education_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"level" text NOT NULL,
	"qualification" text NOT NULL,
	"institution" text NOT NULL,
	"board_or_university" text,
	"year_of_passing" integer,
	"result" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "education_records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "emergency_contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"full_name" text NOT NULL,
	"relation" text NOT NULL,
	"phone" text NOT NULL,
	"alternate_phone" text,
	"priority" integer DEFAULT 1 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "emergency_contacts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "employment_details" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"employee_code" text,
	"date_of_joining" date,
	"employment_type" "employment_type" DEFAULT 'permanent' NOT NULL,
	"confirmation_date" date,
	"exit_date" date,
	"exit_reason" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employment_details_exit_ck" CHECK ("employment_details"."exit_date" is null or "employment_details"."date_of_joining" is null or "employment_details"."exit_date" >= "employment_details"."date_of_joining")
);
--> statement-breakpoint
ALTER TABLE "employment_details" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "family_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"relation" text NOT NULL,
	"full_name" text NOT NULL,
	"date_of_birth" date,
	"is_dependent" boolean DEFAULT false NOT NULL,
	"occupation" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "family_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "person_nominees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"nomination_type" "nomination_type" NOT NULL,
	"full_name" text NOT NULL,
	"relation" text NOT NULL,
	"date_of_birth" date,
	"share_bp" integer NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "person_nominees_share_ck" CHECK ("person_nominees"."share_bp" between 1 and 10000),
	CONSTRAINT "person_nominees_dates_ck" CHECK ("person_nominees"."effective_to" is null or "person_nominees"."effective_to" >= "person_nominees"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "person_nominees" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "person_addresses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" "person_address_kind" NOT NULL,
	"line1" text NOT NULL,
	"line2" text,
	"city" text NOT NULL,
	"state_code" text NOT NULL,
	"pincode" text NOT NULL,
	"country" text DEFAULT 'IN' NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "person_addresses_dates_ck" CHECK ("person_addresses"."effective_to" is null or "person_addresses"."effective_to" >= "person_addresses"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "person_addresses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "person_bank_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"account_holder_name" text NOT NULL,
	"bank_name" text NOT NULL,
	"branch" text,
	"ifsc" text NOT NULL,
	"account_type" text DEFAULT 'savings' NOT NULL,
	"account_enc" text NOT NULL,
	"account_bidx" text NOT NULL,
	"account_last4" text NOT NULL,
	"status" "person_change_status" DEFAULT 'pending' NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "person_bank_accounts_dates_ck" CHECK ("person_bank_accounts"."effective_to" is null or "person_bank_accounts"."effective_to" >= "person_bank_accounts"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "person_bank_accounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "person_details" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"preferred_name" text,
	"date_of_birth" date,
	"gender" text,
	"marital_status" text,
	"blood_group" text,
	"nationality" text,
	"personal_email" text,
	"alternate_phone" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "person_details" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "person_identifiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" "person_identifier_kind" NOT NULL,
	"value_enc" text NOT NULL,
	"value_bidx" text NOT NULL,
	"value_last4" text NOT NULL,
	"status" "person_change_status" DEFAULT 'pending' NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"consent_id" uuid,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "person_identifiers_dates_ck" CHECK ("person_identifiers"."effective_to" is null or "person_identifiers"."effective_to" >= "person_identifiers"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "person_identifiers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "prior_experiences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"employer" text NOT NULL,
	"designation" text NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date,
	"reason_for_leaving" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prior_experiences_dates_ck" CHECK ("prior_experiences"."to_date" is null or "prior_experiences"."to_date" >= "prior_experiences"."from_date")
);
--> statement-breakpoint
ALTER TABLE "prior_experiences" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "education_records" ADD CONSTRAINT "education_records_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "education_records" ADD CONSTRAINT "education_records_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emergency_contacts" ADD CONSTRAINT "emergency_contacts_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emergency_contacts" ADD CONSTRAINT "emergency_contacts_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employment_details" ADD CONSTRAINT "employment_details_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employment_details" ADD CONSTRAINT "employment_details_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "family_members" ADD CONSTRAINT "family_members_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "family_members" ADD CONSTRAINT "family_members_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_nominees" ADD CONSTRAINT "person_nominees_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_nominees" ADD CONSTRAINT "person_nominees_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_addresses" ADD CONSTRAINT "person_addresses_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_addresses" ADD CONSTRAINT "person_addresses_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_bank_accounts" ADD CONSTRAINT "person_bank_accounts_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_bank_accounts" ADD CONSTRAINT "person_bank_accounts_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_details" ADD CONSTRAINT "person_details_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_details" ADD CONSTRAINT "person_details_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_identifiers" ADD CONSTRAINT "person_identifiers_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_identifiers" ADD CONSTRAINT "person_identifiers_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prior_experiences" ADD CONSTRAINT "prior_experiences_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prior_experiences" ADD CONSTRAINT "prior_experiences_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "education_records_person_idx" ON "education_records" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "emergency_contacts_person_idx" ON "emergency_contacts" USING btree ("person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "employment_details_employment_uq" ON "employment_details" USING btree ("employment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "employment_details_code_uq" ON "employment_details" USING btree ("org_id","employee_code") WHERE "employment_details"."employee_code" is not null;--> statement-breakpoint
CREATE INDEX "family_members_person_idx" ON "family_members" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "person_nominees_person_idx" ON "person_nominees" USING btree ("person_id","nomination_type");--> statement-breakpoint
CREATE INDEX "person_addresses_person_idx" ON "person_addresses" USING btree ("person_id","kind","effective_from");--> statement-breakpoint
CREATE INDEX "person_bank_accounts_person_idx" ON "person_bank_accounts" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "person_bank_accounts_bidx_idx" ON "person_bank_accounts" USING btree ("org_id","account_bidx");--> statement-breakpoint
CREATE UNIQUE INDEX "person_bank_accounts_active_uq" ON "person_bank_accounts" USING btree ("person_id") WHERE "person_bank_accounts"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "person_bank_accounts_pending_uq" ON "person_bank_accounts" USING btree ("person_id") WHERE "person_bank_accounts"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "person_details_person_uq" ON "person_details" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "person_identifiers_person_idx" ON "person_identifiers" USING btree ("person_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "person_identifiers_value_uq" ON "person_identifiers" USING btree ("org_id","kind","value_bidx") WHERE "person_identifiers"."status" in ('pending', 'active');--> statement-breakpoint
CREATE UNIQUE INDEX "person_identifiers_active_uq" ON "person_identifiers" USING btree ("person_id","kind") WHERE "person_identifiers"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "person_identifiers_pending_uq" ON "person_identifiers" USING btree ("person_id","kind") WHERE "person_identifiers"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "prior_experiences_person_idx" ON "prior_experiences" USING btree ("person_id");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "education_records" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("education_records"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("education_records"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "emergency_contacts" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("emergency_contacts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("emergency_contacts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "employment_details" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("employment_details"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("employment_details"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "family_members" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("family_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("family_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "person_nominees" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("person_nominees"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("person_nominees"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "person_addresses" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("person_addresses"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("person_addresses"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "person_bank_accounts" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("person_bank_accounts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("person_bank_accounts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "person_details" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("person_details"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("person_details"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "person_identifiers" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("person_identifiers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("person_identifiers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "prior_experiences" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("prior_experiences"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("prior_experiences"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
-- Guards (WP-12). An address of one kind never has two rows covering the same day.
CREATE FUNCTION person_addresses_no_overlap() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM person_addresses a
     WHERE a.person_id = NEW.person_id
       AND a.kind = NEW.kind
       AND a.id <> NEW.id
       AND daterange(a.effective_from, a.effective_to, '[]') && daterange(NEW.effective_from, NEW.effective_to, '[]')
  ) THEN
    RAISE EXCEPTION 'person % already has a % address covering these dates', NEW.person_id, NEW.kind
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER person_addresses_no_overlap_ck
  BEFORE INSERT OR UPDATE ON person_addresses
  FOR EACH ROW EXECUTE FUNCTION person_addresses_no_overlap();
--> statement-breakpoint
-- The nominees in force (no end date) of one nomination type total exactly 100 % (10 000 basis
-- points), or the person has none of that type. Checked at commit so a whole set can be replaced.
CREATE FUNCTION person_nominees_total_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  total integer;
  target_person uuid := COALESCE(NEW.person_id, OLD.person_id);
  target_type nomination_type := COALESCE(NEW.nomination_type, OLD.nomination_type);
BEGIN
  SELECT COALESCE(SUM(share_bp), 0) INTO total
    FROM person_nominees
   WHERE person_id = target_person AND nomination_type = target_type AND effective_to IS NULL;
  IF total NOT IN (0, 10000) THEN
    RAISE EXCEPTION 'nominee shares of person % (%) total % basis points, not 10000', target_person, target_type, total
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER person_nominees_total_ck
  AFTER INSERT OR UPDATE ON person_nominees
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION person_nominees_total_check();
--> statement-breakpoint
-- A stored identifier or bank account number is never overwritten: only its status and end date
-- change. A different number is a new row.
CREATE FUNCTION person_sealed_values_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'person_identifiers' THEN
    IF NEW.person_id <> OLD.person_id OR NEW.kind <> OLD.kind OR NEW.value_enc <> OLD.value_enc
       OR NEW.value_bidx <> OLD.value_bidx OR NEW.value_last4 <> OLD.value_last4 THEN
      RAISE EXCEPTION 'a stored identifier is never overwritten' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    IF NEW.person_id <> OLD.person_id OR NEW.account_enc <> OLD.account_enc
       OR NEW.account_bidx <> OLD.account_bidx OR NEW.account_last4 <> OLD.account_last4
       OR NEW.ifsc <> OLD.ifsc THEN
      RAISE EXCEPTION 'a stored bank account is never overwritten' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER person_identifiers_immutable
  BEFORE UPDATE ON person_identifiers
  FOR EACH ROW EXECUTE FUNCTION person_sealed_values_immutable();
--> statement-breakpoint
CREATE TRIGGER person_bank_accounts_immutable
  BEFORE UPDATE ON person_bank_accounts
  FOR EACH ROW EXECUTE FUNCTION person_sealed_values_immutable();
--> statement-breakpoint
-- Employee records are closed or superseded, never hard-deleted by the application.
REVOKE DELETE, TRUNCATE ON person_details, person_addresses, family_members, person_nominees, emergency_contacts, education_records, prior_experiences, person_identifiers, person_bank_accounts, employment_details FROM solarhr_app;
