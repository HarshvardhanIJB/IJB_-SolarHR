CREATE TABLE "leave_adjustments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"leave_type_id" uuid NOT NULL,
	"milli_days" integer NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_adjustments_status_ck" CHECK ("leave_adjustments"."status" in ('pending', 'approved', 'rejected', 'withdrawn', 'sent_back')),
	CONSTRAINT "leave_adjustments_days_ck" CHECK ("leave_adjustments"."milli_days" <> 0)
);
--> statement-breakpoint
ALTER TABLE "leave_adjustments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_cancellations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"cancel_from" date NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_cancellations_status_ck" CHECK ("leave_cancellations"."status" in ('pending', 'approved', 'rejected', 'withdrawn', 'sent_back'))
);
--> statement-breakpoint
ALTER TABLE "leave_cancellations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_credit_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"credit_entry_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"notice_on" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_credit_notices_credit_uq" UNIQUE("credit_entry_id")
);
--> statement-breakpoint
ALTER TABLE "leave_credit_notices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_holiday_calendar_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"calendar_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"note" text,
	"submitted_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_holiday_calendar_versions_no_uq" UNIQUE("calendar_id","version_no"),
	CONSTRAINT "leave_holiday_calendar_versions_status_ck" CHECK ("leave_holiday_calendar_versions"."status" in ('draft', 'pending', 'published', 'superseded', 'rejected', 'withdrawn'))
);
--> statement-breakpoint
ALTER TABLE "leave_holiday_calendar_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_holiday_calendars" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"year" integer NOT NULL,
	"name" text NOT NULL,
	"scope_type" text NOT NULL,
	"scope_ref" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_holiday_calendars_scope_ck" CHECK ("leave_holiday_calendars"."scope_type" in ('all', 'legal_entity', 'state', 'location')),
	CONSTRAINT "leave_holiday_calendars_ref_ck" CHECK (("leave_holiday_calendars"."scope_type" = 'all' and "leave_holiday_calendars"."scope_ref" is null) or ("leave_holiday_calendars"."scope_type" <> 'all' and "leave_holiday_calendars"."scope_ref" is not null))
);
--> statement-breakpoint
ALTER TABLE "leave_holiday_calendars" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_holidays" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"date" date NOT NULL,
	"label" text NOT NULL,
	"kind" text DEFAULT 'fixed' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_holidays_version_date_uq" UNIQUE("version_id","date"),
	CONSTRAINT "leave_holidays_kind_ck" CHECK ("leave_holidays"."kind" in ('fixed', 'optional'))
);
--> statement-breakpoint
ALTER TABLE "leave_holidays" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_ledger_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"leave_type_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"milli_days" integer NOT NULL,
	"effective_on" date NOT NULL,
	"expires_on" date,
	"source_type" text NOT NULL,
	"source_id" uuid,
	"idempotency_key" text NOT NULL,
	"explanation" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"version_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_ledger_entries_key_uq" UNIQUE("org_id","idempotency_key"),
	CONSTRAINT "leave_ledger_entries_kind_ck" CHECK ("leave_ledger_entries"."kind" in ('credit', 'debit', 'adjustment', 'expiry')),
	CONSTRAINT "leave_ledger_entries_source_ck" CHECK ("leave_ledger_entries"."source_type" in ('accrual', 'comp_off', 'request', 'request_release', 'adjustment', 'expiry')),
	CONSTRAINT "leave_ledger_entries_sign_ck" CHECK (("leave_ledger_entries"."kind" = 'credit' and "leave_ledger_entries"."milli_days" > 0)
        or ("leave_ledger_entries"."kind" in ('debit', 'expiry') and "leave_ledger_entries"."milli_days" < 0)
        or ("leave_ledger_entries"."kind" = 'adjustment' and "leave_ledger_entries"."milli_days" <> 0))
);
--> statement-breakpoint
ALTER TABLE "leave_ledger_entries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_loss_of_pay" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"source" text NOT NULL,
	"work_date" date NOT NULL,
	"milli_days" integer NOT NULL,
	"effective_on" date NOT NULL,
	"request_id" uuid,
	"reverses_id" uuid,
	"reason" text,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_loss_of_pay_kind_ck" CHECK ("leave_loss_of_pay"."kind" in ('entry', 'reversal')),
	CONSTRAINT "leave_loss_of_pay_source_ck" CHECK ("leave_loss_of_pay"."source" in ('unpaid_leave', 'absence')),
	CONSTRAINT "leave_loss_of_pay_days_ck" CHECK ("leave_loss_of_pay"."milli_days" > 0 and "leave_loss_of_pay"."milli_days" <= 1000),
	CONSTRAINT "leave_loss_of_pay_reversal_ck" CHECK (("leave_loss_of_pay"."kind" = 'reversal' and "leave_loss_of_pay"."reverses_id" is not null) or ("leave_loss_of_pay"."kind" = 'entry' and "leave_loss_of_pay"."reverses_id" is null))
);
--> statement-breakpoint
ALTER TABLE "leave_loss_of_pay" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"leave_type_id" uuid NOT NULL,
	"leave_type_version_id" uuid NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"start_portion" text DEFAULT 'full' NOT NULL,
	"end_portion" text DEFAULT 'full' NOT NULL,
	"milli_days" integer NOT NULL,
	"breakdown" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"effective_to" date,
	"extends_request_id" uuid,
	"document_required" boolean DEFAULT false NOT NULL,
	"policy_version_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_requests_status_ck" CHECK ("leave_requests"."status" in ('pending', 'approved', 'rejected', 'withdrawn', 'sent_back', 'cancelled')),
	CONSTRAINT "leave_requests_dates_ck" CHECK ("leave_requests"."to_date" >= "leave_requests"."from_date"),
	CONSTRAINT "leave_requests_start_ck" CHECK ("leave_requests"."start_portion" in ('full', 'first_half', 'second_half')),
	CONSTRAINT "leave_requests_end_ck" CHECK ("leave_requests"."end_portion" in ('full', 'first_half', 'second_half')),
	CONSTRAINT "leave_requests_days_ck" CHECK ("leave_requests"."milli_days" >= 0)
);
--> statement-breakpoint
ALTER TABLE "leave_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_type_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"leave_type_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"paid" boolean NOT NULL,
	"half_days_allowed" boolean NOT NULL,
	"document_after_days" integer,
	"accrues" boolean NOT NULL,
	"eligible_gender" text,
	"eligible_employment_types" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_type_versions_dates_ck" CHECK ("leave_type_versions"."effective_to" is null or "leave_type_versions"."effective_to" >= "leave_type_versions"."effective_from"),
	CONSTRAINT "leave_type_versions_doc_ck" CHECK ("leave_type_versions"."document_after_days" is null or "leave_type_versions"."document_after_days" >= 0)
);
--> statement-breakpoint
ALTER TABLE "leave_type_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leave_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"category" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 100 NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_types_org_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "leave_types_category_ck" CHECK ("leave_types"."category" in ('earned', 'casual', 'sick', 'comp_off', 'unpaid', 'maternity', 'paternity', 'bereavement', 'optional_holiday', 'custom'))
);
--> statement-breakpoint
ALTER TABLE "leave_types" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "leave_adjustments" ADD CONSTRAINT "leave_adjustments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_adjustments" ADD CONSTRAINT "leave_adjustments_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_adjustments" ADD CONSTRAINT "leave_adjustments_leave_type_id_leave_types_id_fk" FOREIGN KEY ("leave_type_id") REFERENCES "public"."leave_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_cancellations" ADD CONSTRAINT "leave_cancellations_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_cancellations" ADD CONSTRAINT "leave_cancellations_request_id_leave_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."leave_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_cancellations" ADD CONSTRAINT "leave_cancellations_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_credit_notices" ADD CONSTRAINT "leave_credit_notices_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_credit_notices" ADD CONSTRAINT "leave_credit_notices_credit_entry_id_leave_ledger_entries_id_fk" FOREIGN KEY ("credit_entry_id") REFERENCES "public"."leave_ledger_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_credit_notices" ADD CONSTRAINT "leave_credit_notices_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_holiday_calendar_versions" ADD CONSTRAINT "leave_holiday_calendar_versions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_holiday_calendar_versions" ADD CONSTRAINT "leave_holiday_calendar_versions_calendar_id_leave_holiday_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."leave_holiday_calendars"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_holiday_calendars" ADD CONSTRAINT "leave_holiday_calendars_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_holidays" ADD CONSTRAINT "leave_holidays_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_holidays" ADD CONSTRAINT "leave_holidays_version_id_leave_holiday_calendar_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."leave_holiday_calendar_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_ledger_entries" ADD CONSTRAINT "leave_ledger_entries_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_ledger_entries" ADD CONSTRAINT "leave_ledger_entries_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_ledger_entries" ADD CONSTRAINT "leave_ledger_entries_leave_type_id_leave_types_id_fk" FOREIGN KEY ("leave_type_id") REFERENCES "public"."leave_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_loss_of_pay" ADD CONSTRAINT "leave_loss_of_pay_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_loss_of_pay" ADD CONSTRAINT "leave_loss_of_pay_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_loss_of_pay" ADD CONSTRAINT "leave_loss_of_pay_request_id_leave_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."leave_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_leave_type_id_leave_types_id_fk" FOREIGN KEY ("leave_type_id") REFERENCES "public"."leave_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_leave_type_version_id_leave_type_versions_id_fk" FOREIGN KEY ("leave_type_version_id") REFERENCES "public"."leave_type_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_type_versions" ADD CONSTRAINT "leave_type_versions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_type_versions" ADD CONSTRAINT "leave_type_versions_leave_type_id_leave_types_id_fk" FOREIGN KEY ("leave_type_id") REFERENCES "public"."leave_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_types" ADD CONSTRAINT "leave_types_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "leave_adjustments_person_idx" ON "leave_adjustments" USING btree ("org_id","person_id");--> statement-breakpoint
CREATE INDEX "leave_cancellations_request_idx" ON "leave_cancellations" USING btree ("org_id","request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "leave_cancellations_open_uq" ON "leave_cancellations" USING btree ("request_id") WHERE "leave_cancellations"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "leave_holiday_calendar_versions_published_uq" ON "leave_holiday_calendar_versions" USING btree ("calendar_id") WHERE "leave_holiday_calendar_versions"."status" = 'published';--> statement-breakpoint
CREATE UNIQUE INDEX "leave_holiday_calendar_versions_open_uq" ON "leave_holiday_calendar_versions" USING btree ("calendar_id") WHERE "leave_holiday_calendar_versions"."status" in ('draft', 'pending');--> statement-breakpoint
CREATE UNIQUE INDEX "leave_holiday_calendars_scope_uq" ON "leave_holiday_calendars" USING btree ("org_id","year","scope_type",coalesce("scope_ref", ''));--> statement-breakpoint
CREATE INDEX "leave_holidays_date_idx" ON "leave_holidays" USING btree ("org_id","date");--> statement-breakpoint
CREATE INDEX "leave_ledger_entries_person_idx" ON "leave_ledger_entries" USING btree ("org_id","person_id","leave_type_id","effective_on");--> statement-breakpoint
CREATE INDEX "leave_ledger_entries_expiry_idx" ON "leave_ledger_entries" USING btree ("org_id","expires_on") WHERE "leave_ledger_entries"."expires_on" is not null;--> statement-breakpoint
CREATE INDEX "leave_loss_of_pay_person_idx" ON "leave_loss_of_pay" USING btree ("org_id","person_id","work_date");--> statement-breakpoint
CREATE INDEX "leave_loss_of_pay_effective_idx" ON "leave_loss_of_pay" USING btree ("org_id","effective_on");--> statement-breakpoint
CREATE UNIQUE INDEX "leave_loss_of_pay_reversal_uq" ON "leave_loss_of_pay" USING btree ("reverses_id") WHERE "leave_loss_of_pay"."reverses_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "leave_loss_of_pay_request_day_uq" ON "leave_loss_of_pay" USING btree ("request_id","work_date") WHERE "leave_loss_of_pay"."kind" = 'entry' and "leave_loss_of_pay"."request_id" is not null;--> statement-breakpoint
CREATE INDEX "leave_requests_person_idx" ON "leave_requests" USING btree ("org_id","person_id","from_date");--> statement-breakpoint
CREATE INDEX "leave_requests_status_idx" ON "leave_requests" USING btree ("org_id","status","from_date");--> statement-breakpoint
CREATE INDEX "leave_requests_range_idx" ON "leave_requests" USING btree ("org_id","from_date","to_date");--> statement-breakpoint
CREATE INDEX "leave_type_versions_type_idx" ON "leave_type_versions" USING btree ("org_id","leave_type_id","effective_from");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_adjustments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_adjustments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_adjustments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_cancellations" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_cancellations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_cancellations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_credit_notices" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_credit_notices"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_credit_notices"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_holiday_calendar_versions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_holiday_calendar_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_holiday_calendar_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_holiday_calendars" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_holiday_calendars"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_holiday_calendars"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_holidays" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_holidays"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_holidays"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_ledger_entries" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_ledger_entries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_ledger_entries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_loss_of_pay" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_loss_of_pay"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_loss_of_pay"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_requests" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_type_versions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_type_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_type_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "leave_types" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("leave_types"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("leave_types"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- The balance ledger and the loss-of-pay register are append-only: a correction is a new row.
CREATE FUNCTION leave_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER leave_ledger_entries_no_update_delete
  BEFORE UPDATE OR DELETE ON leave_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION leave_append_only();
--> statement-breakpoint
CREATE TRIGGER leave_ledger_entries_no_truncate
  BEFORE TRUNCATE ON leave_ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION leave_append_only();
--> statement-breakpoint
CREATE TRIGGER leave_loss_of_pay_no_update_delete
  BEFORE UPDATE OR DELETE ON leave_loss_of_pay
  FOR EACH ROW EXECUTE FUNCTION leave_append_only();
--> statement-breakpoint
CREATE TRIGGER leave_loss_of_pay_no_truncate
  BEFORE TRUNCATE ON leave_loss_of_pay
  FOR EACH STATEMENT EXECUTE FUNCTION leave_append_only();
--> statement-breakpoint
-- A reversal points at an entry of the same person and cannot be reversed itself.
CREATE FUNCTION leave_loss_of_pay_reversal_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE original leave_loss_of_pay%ROWTYPE;
BEGIN
  IF NEW.kind = 'reversal' THEN
    SELECT * INTO original FROM leave_loss_of_pay WHERE id = NEW.reverses_id;
    IF NOT FOUND OR original.kind <> 'entry' OR original.person_id <> NEW.person_id OR original.org_id <> NEW.org_id THEN
      RAISE EXCEPTION 'a reversal must point at a loss-of-pay entry of the same person'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.milli_days <> original.milli_days OR NEW.work_date <> original.work_date THEN
      RAISE EXCEPTION 'a reversal undoes its entry exactly'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER leave_loss_of_pay_reversal_ck
  BEFORE INSERT ON leave_loss_of_pay
  FOR EACH ROW EXECUTE FUNCTION leave_loss_of_pay_reversal_check();
--> statement-breakpoint
-- A leave type never has two versions covering the same day.
CREATE FUNCTION leave_type_versions_no_overlap() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM leave_type_versions v
     WHERE v.leave_type_id = NEW.leave_type_id
       AND v.id <> NEW.id
       AND daterange(v.effective_from, v.effective_to, '[]') && daterange(NEW.effective_from, NEW.effective_to, '[]')
  ) THEN
    RAISE EXCEPTION 'leave type % already has a version covering these dates', NEW.leave_type_id
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER leave_type_versions_no_overlap_ck
  BEFORE INSERT OR UPDATE ON leave_type_versions
  FOR EACH ROW EXECUTE FUNCTION leave_type_versions_no_overlap();
--> statement-breakpoint
-- Holidays can be added, changed and removed only while their calendar version is a draft.
CREATE FUNCTION leave_holidays_draft_only() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE target uuid; current_status text;
BEGIN
  target := CASE WHEN TG_OP = 'DELETE' THEN OLD.version_id ELSE NEW.version_id END;
  SELECT status INTO current_status FROM leave_holiday_calendar_versions WHERE id = target;
  IF current_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'holidays of a calendar version that is not a draft cannot change'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.version_id <> OLD.version_id THEN
    RAISE EXCEPTION 'a holiday cannot move to another calendar version'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
--> statement-breakpoint
CREATE TRIGGER leave_holidays_draft_only_ck
  BEFORE INSERT OR UPDATE OR DELETE ON leave_holidays
  FOR EACH ROW EXECUTE FUNCTION leave_holidays_draft_only();
--> statement-breakpoint
-- Calendar versions move through legal statuses only.
CREATE FUNCTION leave_calendar_version_status() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.calendar_id <> OLD.calendar_id OR NEW.version_no <> OLD.version_no THEN
    RAISE EXCEPTION 'a calendar version keeps its calendar and number' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status IN ('pending', 'withdrawn'))
    OR (OLD.status = 'pending' AND NEW.status IN ('published', 'rejected', 'withdrawn', 'draft'))
    OR (OLD.status = 'published' AND NEW.status = 'superseded')
  ) THEN
    RAISE EXCEPTION 'calendar version cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER leave_calendar_version_status_ck
  BEFORE UPDATE ON leave_holiday_calendar_versions
  FOR EACH ROW EXECUTE FUNCTION leave_calendar_version_status();
--> statement-breakpoint
-- A request keeps what was asked for; only its status, end date and decision can change, in legal moves.
CREATE FUNCTION leave_request_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.person_id <> OLD.person_id OR NEW.leave_type_id <> OLD.leave_type_id
     OR NEW.leave_type_version_id <> OLD.leave_type_version_id
     OR NEW.from_date <> OLD.from_date OR NEW.to_date <> OLD.to_date
     OR NEW.start_portion <> OLD.start_portion OR NEW.end_portion <> OLD.end_portion
     OR NEW.milli_days <> OLD.milli_days OR NEW.reason <> OLD.reason THEN
    RAISE EXCEPTION 'what a leave request asked for cannot be edited' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected', 'withdrawn', 'sent_back', 'cancelled'))
    OR (OLD.status = 'sent_back' AND NEW.status IN ('pending', 'withdrawn'))
    OR (OLD.status = 'approved' AND NEW.status = 'cancelled')
  ) THEN
    RAISE EXCEPTION 'leave request cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.effective_to IS DISTINCT FROM OLD.effective_to AND OLD.status NOT IN ('approved') THEN
    RAISE EXCEPTION 'only approved leave can be cut short' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER leave_requests_guard_ck
  BEFORE UPDATE ON leave_requests
  FOR EACH ROW EXECUTE FUNCTION leave_request_guard();
--> statement-breakpoint
-- Cancellations and adjustments: content is fixed, status moves legally.
CREATE FUNCTION leave_adjustment_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.person_id <> OLD.person_id OR NEW.milli_days <> OLD.milli_days OR NEW.leave_type_id <> OLD.leave_type_id THEN
    RAISE EXCEPTION 'an adjustment cannot be edited' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected', 'withdrawn', 'sent_back'))
    OR (OLD.status = 'sent_back' AND NEW.status IN ('pending', 'withdrawn'))
  ) THEN
    RAISE EXCEPTION 'adjustment cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE FUNCTION leave_cancellation_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.person_id <> OLD.person_id OR NEW.cancel_from <> OLD.cancel_from OR NEW.request_id <> OLD.request_id THEN
    RAISE EXCEPTION 'a cancellation cannot be edited' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected', 'withdrawn', 'sent_back'))
    OR (OLD.status = 'sent_back' AND NEW.status IN ('pending', 'withdrawn'))
  ) THEN
    RAISE EXCEPTION 'cancellation cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER leave_cancellations_guard_ck
  BEFORE UPDATE ON leave_cancellations
  FOR EACH ROW EXECUTE FUNCTION leave_cancellation_guard();
--> statement-breakpoint
CREATE TRIGGER leave_adjustments_guard_ck
  BEFORE UPDATE ON leave_adjustments
  FOR EACH ROW EXECUTE FUNCTION leave_adjustment_guard();
--> statement-breakpoint
-- Leave history is never hard-deleted by the application.
REVOKE UPDATE, DELETE, TRUNCATE ON leave_ledger_entries, leave_loss_of_pay FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON leave_types, leave_type_versions, leave_holiday_calendars, leave_holiday_calendar_versions, leave_requests, leave_cancellations, leave_adjustments FROM solarhr_app;
--> statement-breakpoint
REVOKE TRUNCATE ON leave_holidays FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON leave_credit_notices FROM solarhr_app;
