CREATE TABLE "travel_bill_facts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"trip_id" uuid NOT NULL,
	"bill_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"mode" text,
	"travel_class" text,
	"city" text,
	"stay_from" date,
	"stay_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "travel_bill_facts_bill_uq" UNIQUE("bill_id"),
	CONSTRAINT "travel_bill_facts_kind_ck" CHECK ("travel_bill_facts"."kind" in ('fare', 'stay', 'other')),
	CONSTRAINT "travel_bill_facts_shape_ck" CHECK (("travel_bill_facts"."kind" = 'fare' and "travel_bill_facts"."mode" is not null and "travel_bill_facts"."travel_class" is not null)
        or ("travel_bill_facts"."kind" = 'stay' and "travel_bill_facts"."city" is not null and "travel_bill_facts"."stay_from" is not null and "travel_bill_facts"."stay_to" > "travel_bill_facts"."stay_from")
        or "travel_bill_facts"."kind" = 'other')
);
--> statement-breakpoint
ALTER TABLE "travel_bill_facts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "travel_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"trip_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"action" text NOT NULL,
	"from_status" text,
	"to_status" text,
	"actor_user_id" uuid,
	"actor_name" text,
	"note" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "travel_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "travel_legs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"trip_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"department_id" uuid,
	"leg_no" integer NOT NULL,
	"from_city" text NOT NULL,
	"to_city" text NOT NULL,
	"depart_on" date NOT NULL,
	"mode" text NOT NULL,
	"travel_class" text NOT NULL,
	"is_return" boolean DEFAULT false NOT NULL,
	"fare_estimate_paise" bigint DEFAULT 0 NOT NULL,
	"hotel_per_night_paise" bigint DEFAULT 0 NOT NULL,
	"city_class" text NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "travel_legs_no_uq" UNIQUE("trip_id","leg_no"),
	CONSTRAINT "travel_legs_amounts_ck" CHECK ("travel_legs"."fare_estimate_paise" >= 0 and "travel_legs"."hotel_per_night_paise" >= 0)
);
--> statement-breakpoint
ALTER TABLE "travel_legs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "travel_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"trip_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"department_id" uuid,
	"kind" text NOT NULL,
	"mode" text NOT NULL,
	"reference" text NOT NULL,
	"paid_on" date NOT NULL,
	"amount_paise" bigint NOT NULL,
	"recorded_by" uuid,
	"payroll_run_id" uuid,
	"voucher_number" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "travel_payments_kind_ck" CHECK ("travel_payments"."kind" in ('advance', 'balance', 'repayment', 'payroll')),
	CONSTRAINT "travel_payments_mode_ck" CHECK ("travel_payments"."mode" in ('bank_transfer', 'upi', 'cheque', 'cash', 'salary')),
	CONSTRAINT "travel_payments_amount_ck" CHECK ("travel_payments"."amount_paise" > 0)
);
--> statement-breakpoint
ALTER TABLE "travel_payments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "travel_payroll_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"trip_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	"done" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "travel_payroll_links_run_uq" UNIQUE("trip_id","run_id"),
	CONSTRAINT "travel_payroll_links_amount_ck" CHECK ("travel_payroll_links"."amount_paise" > 0)
);
--> statement-breakpoint
ALTER TABLE "travel_payroll_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "travel_settlement_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"trip_id" uuid NOT NULL,
	"settlement_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"kind" text NOT NULL,
	"bill_id" uuid,
	"result" text NOT NULL,
	"claimed_paise" bigint DEFAULT 0 NOT NULL,
	"accepted_paise" bigint DEFAULT 0 NOT NULL,
	"limit_paise" bigint,
	"payable_paise" bigint NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "travel_settlement_lines_no_uq" UNIQUE("settlement_id","line_no"),
	CONSTRAINT "travel_settlement_lines_kind_ck" CHECK ("travel_settlement_lines"."kind" in ('bill', 'allowance')),
	CONSTRAINT "travel_settlement_lines_amount_ck" CHECK ("travel_settlement_lines"."payable_paise" >= 0)
);
--> statement-breakpoint
ALTER TABLE "travel_settlement_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "travel_settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"trip_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"department_id" uuid,
	"bills_paise" bigint NOT NULL,
	"allowance_paise" bigint NOT NULL,
	"actuals_paise" bigint NOT NULL,
	"advance_paise" bigint NOT NULL,
	"balance_paise" bigint NOT NULL,
	"recovery_route" text,
	"payroll_carried_paise" bigint DEFAULT 0 NOT NULL,
	"claim_id" uuid,
	"confirmed_by" uuid NOT NULL,
	"confirmed_on" date NOT NULL,
	"policy_version_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "travel_settlements_trip_uq" UNIQUE("trip_id"),
	CONSTRAINT "travel_settlements_sum_ck" CHECK ("travel_settlements"."actuals_paise" = "travel_settlements"."bills_paise" + "travel_settlements"."allowance_paise" and "travel_settlements"."balance_paise" = "travel_settlements"."actuals_paise" - "travel_settlements"."advance_paise"),
	CONSTRAINT "travel_settlements_carried_ck" CHECK ("travel_settlements"."payroll_carried_paise" >= 0),
	CONSTRAINT "travel_settlements_route_ck" CHECK ("travel_settlements"."recovery_route" is null or "travel_settlements"."recovery_route" in ('salary', 'repayment'))
);
--> statement-breakpoint
ALTER TABLE "travel_settlements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "travel_trips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"claimant_user_id" uuid,
	"legal_entity_id" uuid NOT NULL,
	"department_id" uuid,
	"grade_code" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"purpose" text NOT NULL,
	"visit_kind" text DEFAULT 'site' NOT NULL,
	"serial" text,
	"starts_on" date,
	"ends_on" date,
	"estimate_paise" bigint DEFAULT 0 NOT NULL,
	"advance_requested_paise" bigint DEFAULT 0 NOT NULL,
	"flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"has_exception" boolean DEFAULT false NOT NULL,
	"exception_reason" text,
	"submitted_at" timestamp with time zone,
	"submitted_on" date,
	"approval_request_id" uuid,
	"approver_id" uuid,
	"approved_at" timestamp with time zone,
	"advance_paid_paise" bigint,
	"advance_paid_on" date,
	"actual_start_on" date,
	"actual_return_on" date,
	"cancelled_on" date,
	"cancel_reason" text,
	"actuals_submitted_on" date,
	"actuals_reason" text,
	"actuals_review" text[] DEFAULT '{}'::text[] NOT NULL,
	"actuals_request_id" uuid,
	"actuals_approved_on" date,
	"settled_on" date,
	"policy_version_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "travel_trips_status_ck" CHECK ("travel_trips"."status" in ('draft', 'submitted', 'approved', 'advance_paid', 'travelled', 'settled', 'sent_back', 'rejected', 'cancelled')),
	CONSTRAINT "travel_trips_visit_ck" CHECK ("travel_trips"."visit_kind" in ('site', 'client', 'other')),
	CONSTRAINT "travel_trips_advance_ck" CHECK ("travel_trips"."advance_requested_paise" >= 0 and "travel_trips"."advance_requested_paise" <= "travel_trips"."estimate_paise"),
	CONSTRAINT "travel_trips_advance_paid_ck" CHECK ("travel_trips"."advance_paid_paise" is null or ("travel_trips"."advance_paid_paise" > 0 and "travel_trips"."advance_paid_paise" <= "travel_trips"."advance_requested_paise")),
	CONSTRAINT "travel_trips_dates_ck" CHECK ("travel_trips"."starts_on" is null or "travel_trips"."ends_on" is null or "travel_trips"."ends_on" >= "travel_trips"."starts_on")
);
--> statement-breakpoint
ALTER TABLE "travel_trips" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "expense_claims" ADD COLUMN "trip_id" uuid;--> statement-breakpoint
ALTER TABLE "travel_bill_facts" ADD CONSTRAINT "travel_bill_facts_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_bill_facts" ADD CONSTRAINT "travel_bill_facts_trip_id_travel_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."travel_trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_bill_facts" ADD CONSTRAINT "travel_bill_facts_bill_id_expense_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."expense_bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_bill_facts" ADD CONSTRAINT "travel_bill_facts_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_events" ADD CONSTRAINT "travel_events_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_events" ADD CONSTRAINT "travel_events_trip_id_travel_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."travel_trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_events" ADD CONSTRAINT "travel_events_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_legs" ADD CONSTRAINT "travel_legs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_legs" ADD CONSTRAINT "travel_legs_trip_id_travel_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."travel_trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_legs" ADD CONSTRAINT "travel_legs_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_payments" ADD CONSTRAINT "travel_payments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_payments" ADD CONSTRAINT "travel_payments_trip_id_travel_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."travel_trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_payments" ADD CONSTRAINT "travel_payments_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_payroll_links" ADD CONSTRAINT "travel_payroll_links_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_payroll_links" ADD CONSTRAINT "travel_payroll_links_trip_id_travel_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."travel_trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_payroll_links" ADD CONSTRAINT "travel_payroll_links_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_settlement_lines" ADD CONSTRAINT "travel_settlement_lines_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_settlement_lines" ADD CONSTRAINT "travel_settlement_lines_trip_id_travel_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."travel_trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_settlement_lines" ADD CONSTRAINT "travel_settlement_lines_settlement_id_travel_settlements_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."travel_settlements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_settlements" ADD CONSTRAINT "travel_settlements_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_settlements" ADD CONSTRAINT "travel_settlements_trip_id_travel_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."travel_trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_settlements" ADD CONSTRAINT "travel_settlements_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_trips" ADD CONSTRAINT "travel_trips_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_trips" ADD CONSTRAINT "travel_trips_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "travel_bill_facts_trip_idx" ON "travel_bill_facts" USING btree ("org_id","trip_id");--> statement-breakpoint
CREATE INDEX "travel_events_trip_idx" ON "travel_events" USING btree ("org_id","trip_id","at");--> statement-breakpoint
CREATE INDEX "travel_legs_trip_idx" ON "travel_legs" USING btree ("org_id","trip_id");--> statement-breakpoint
CREATE UNIQUE INDEX "travel_payments_run_uq" ON "travel_payments" USING btree ("trip_id","payroll_run_id") WHERE "travel_payments"."kind" = 'payroll';--> statement-breakpoint
CREATE UNIQUE INDEX "travel_payments_voucher_uq" ON "travel_payments" USING btree ("trip_id","voucher_number");--> statement-breakpoint
CREATE UNIQUE INDEX "travel_payments_advance_uq" ON "travel_payments" USING btree ("trip_id") WHERE "travel_payments"."kind" = 'advance';--> statement-breakpoint
CREATE INDEX "travel_payments_trip_idx" ON "travel_payments" USING btree ("org_id","trip_id","paid_on");--> statement-breakpoint
CREATE UNIQUE INDEX "travel_payroll_links_open_uq" ON "travel_payroll_links" USING btree ("trip_id") WHERE not "travel_payroll_links"."done";--> statement-breakpoint
CREATE INDEX "travel_payroll_links_run_idx" ON "travel_payroll_links" USING btree ("org_id","run_id");--> statement-breakpoint
CREATE INDEX "travel_trips_person_idx" ON "travel_trips" USING btree ("org_id","person_id","status");--> statement-breakpoint
CREATE INDEX "travel_trips_status_idx" ON "travel_trips" USING btree ("org_id","status","submitted_on");--> statement-breakpoint
CREATE UNIQUE INDEX "travel_trips_serial_uq" ON "travel_trips" USING btree ("org_id","legal_entity_id","serial") WHERE "travel_trips"."serial" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "expense_claims_trip_uq" ON "expense_claims" USING btree ("org_id","trip_id") WHERE "expense_claims"."trip_id" is not null;--> statement-breakpoint
CREATE POLICY "org_isolation" ON "travel_bill_facts" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("travel_bill_facts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("travel_bill_facts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "travel_events" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("travel_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("travel_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "travel_legs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("travel_legs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("travel_legs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "travel_payments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("travel_payments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("travel_payments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "travel_payroll_links" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("travel_payroll_links"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("travel_payroll_links"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "travel_settlement_lines" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("travel_settlement_lines"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("travel_settlement_lines"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "travel_settlements" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("travel_settlements"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("travel_settlements"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "travel_trips" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("travel_trips"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("travel_trips"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- Guards (WP-42). A trip moves forward only, nobody approves or pays their own trip, an advance is never
-- more than was asked for, a settlement's figures are fixed, payments are append-only and add up: a trip
-- is settled only when what was paid to the traveller and recovered from them brings the balance to zero.
CREATE FUNCTION travel_trips_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  allowed boolean;
  bal bigint;
  outstanding bigint;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'A trip starts as a draft' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.serial IS NOT NULL AND NEW.serial IS DISTINCT FROM OLD.serial THEN
    RAISE EXCEPTION 'A trip serial never changes' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.person_id <> OLD.person_id OR NEW.legal_entity_id <> OLD.legal_entity_id THEN
    RAISE EXCEPTION 'A trip keeps its person and legal entity' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('settled', 'rejected') THEN
    RAISE EXCEPTION 'A closed trip cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status THEN
    allowed := CASE OLD.status
      WHEN 'draft' THEN NEW.status IN ('submitted', 'cancelled')
      WHEN 'sent_back' THEN NEW.status IN ('submitted', 'cancelled')
      WHEN 'submitted' THEN NEW.status IN ('approved', 'sent_back', 'rejected', 'cancelled')
      WHEN 'approved' THEN NEW.status IN ('advance_paid', 'travelled', 'cancelled')
      WHEN 'advance_paid' THEN NEW.status IN ('travelled', 'cancelled')
      WHEN 'travelled' THEN NEW.status IN ('settled')
      ELSE false
    END;
    IF NOT allowed THEN
      RAISE EXCEPTION 'A trip cannot move from % to %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.approver_id IS NOT NULL AND NEW.approver_id IS DISTINCT FROM OLD.approver_id
     AND NEW.approver_id = NEW.claimant_user_id THEN
    RAISE EXCEPTION 'Nobody approves their own trip' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'approved' AND NEW.approver_id IS NULL THEN
    RAISE EXCEPTION 'An approved trip names its approver' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'advance_paid' AND (NEW.advance_paid_paise IS NULL OR NEW.advance_paid_on IS NULL) THEN
    RAISE EXCEPTION 'A trip with its advance paid has the amount and the date' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.advance_paid_paise IS NOT NULL
     AND (NEW.advance_paid_paise IS DISTINCT FROM OLD.advance_paid_paise
          OR NEW.advance_paid_on IS DISTINCT FROM OLD.advance_paid_on) THEN
    RAISE EXCEPTION 'A paid advance cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'travelled' AND OLD.status <> 'travelled'
     AND NEW.advance_requested_paise > 0 AND NEW.advance_paid_paise IS NULL THEN
    RAISE EXCEPTION 'The advance is paid before the trip' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status NOT IN ('draft', 'sent_back')
     AND (NEW.estimate_paise <> OLD.estimate_paise
          OR NEW.advance_requested_paise <> OLD.advance_requested_paise
          OR NEW.starts_on IS DISTINCT FROM OLD.starts_on
          OR NEW.ends_on IS DISTINCT FROM OLD.ends_on) THEN
    RAISE EXCEPTION 'A submitted trip keeps its estimate, dates and advance request' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.settled_on IS DISTINCT FROM OLD.settled_on THEN
    IF OLD.settled_on IS NOT NULL THEN
      RAISE EXCEPTION 'A settled trip stays settled' USING ERRCODE = 'check_violation';
    END IF;
    SELECT balance_paise INTO bal FROM travel_settlements WHERE trip_id = NEW.id;
    IF bal IS NULL THEN
      RAISE EXCEPTION 'A trip is settled only after its settlement is confirmed' USING ERRCODE = 'check_violation';
    END IF;
    outstanding := bal
      - COALESCE((SELECT SUM(amount_paise) FROM travel_payments WHERE trip_id = NEW.id AND kind = 'balance'), 0)
      + COALESCE((SELECT SUM(amount_paise) FROM travel_payments WHERE trip_id = NEW.id AND kind IN ('repayment', 'payroll')), 0);
    IF outstanding <> 0 THEN
      RAISE EXCEPTION 'A trip is settled only when its balance is zero' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.status = 'settled' AND NEW.settled_on IS NULL THEN
    RAISE EXCEPTION 'A settled trip has its settlement date' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER travel_trips_guard_ck
  BEFORE INSERT OR UPDATE ON travel_trips
  FOR EACH ROW EXECUTE FUNCTION travel_trips_guard();
--> statement-breakpoint
-- The route changes only while the trip is with the traveller.
CREATE FUNCTION travel_legs_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  trip_status text;
BEGIN
  SELECT status INTO trip_status FROM travel_trips WHERE id = COALESCE(NEW.trip_id, OLD.trip_id);
  IF trip_status NOT IN ('draft', 'sent_back') THEN
    RAISE EXCEPTION 'The route of a trip in status % cannot be changed', trip_status
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER travel_legs_guard_ck
  BEFORE INSERT OR UPDATE OR DELETE ON travel_legs
  FOR EACH ROW EXECUTE FUNCTION travel_legs_guard();
--> statement-breakpoint
-- What kind of cost a bill is changes only while its claim is with the traveller.
CREATE FUNCTION travel_bill_facts_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  claim_status text;
BEGIN
  SELECT c.status INTO claim_status
    FROM expense_bills b JOIN expense_claims c ON c.id = b.claim_id
    WHERE b.id = COALESCE(NEW.bill_id, OLD.bill_id);
  IF claim_status NOT IN ('draft', 'sent_back') THEN
    RAISE EXCEPTION 'The facts of a bill of a claim in status % cannot be changed', claim_status
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER travel_bill_facts_guard_ck
  BEFORE INSERT OR UPDATE OR DELETE ON travel_bill_facts
  FOR EACH ROW EXECUTE FUNCTION travel_bill_facts_guard();
--> statement-breakpoint
CREATE FUNCTION travel_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER travel_events_no_change
  BEFORE UPDATE OR DELETE ON travel_events
  FOR EACH ROW EXECUTE FUNCTION travel_append_only();
--> statement-breakpoint
CREATE TRIGGER travel_payments_no_change
  BEFORE UPDATE OR DELETE ON travel_payments
  FOR EACH ROW EXECUTE FUNCTION travel_append_only();
--> statement-breakpoint
CREATE TRIGGER travel_settlement_lines_no_change
  BEFORE UPDATE OR DELETE ON travel_settlement_lines
  FOR EACH ROW EXECUTE FUNCTION travel_append_only();
--> statement-breakpoint
CREATE TRIGGER travel_events_no_truncate
  BEFORE TRUNCATE ON travel_events
  FOR EACH STATEMENT EXECUTE FUNCTION travel_append_only();
--> statement-breakpoint
CREATE TRIGGER travel_payments_no_truncate
  BEFORE TRUNCATE ON travel_payments
  FOR EACH STATEMENT EXECUTE FUNCTION travel_append_only();
--> statement-breakpoint
-- Whether someone approved anything of a trip: a step of the trip, of its actuals or of its claim,
-- themselves or through someone acting for them. The same people the service refuses as confirmer or payer.
CREATE FUNCTION travel_approved_it(trip uuid, who uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM travel_trips t WHERE t.id = trip AND t.approver_id = who)
    OR EXISTS (SELECT 1 FROM expense_claims c WHERE c.trip_id = trip AND c.approver_id = who)
    OR EXISTS (
      SELECT 1 FROM approval_requests r JOIN approval_actions a ON a.request_id = r.id
      WHERE a.action = 'approve' AND (a.actor_id = who OR a.on_behalf_of_id = who)
        AND ((r.entity_type IN ('travel.trip', 'travel.actuals') AND r.entity_id = trip)
          OR (r.entity_type LIKE 'expenses.%'
              AND r.entity_id IN (SELECT c.id FROM expense_claims c WHERE c.trip_id = trip))))
$$;
--> statement-breakpoint
-- A payment of a trip: who may record it, and that it fits what is owed, to the paisa.
CREATE FUNCTION travel_payments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  trip travel_trips%ROWTYPE;
  bal bigint;
  outstanding bigint;
BEGIN
  SELECT * INTO trip FROM travel_trips WHERE id = NEW.trip_id;
  IF NEW.kind IN ('advance', 'balance') THEN
    IF NEW.recorded_by IS NULL THEN
      RAISE EXCEPTION 'A payment to the traveller names who recorded it' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.recorded_by = trip.claimant_user_id THEN
      RAISE EXCEPTION 'Nobody pays their own trip' USING ERRCODE = 'check_violation';
    END IF;
    IF travel_approved_it(NEW.trip_id, NEW.recorded_by) THEN
      RAISE EXCEPTION 'The approver of a trip does not pay it' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.kind = 'repayment' THEN
    IF NEW.recorded_by IS NULL OR NEW.recorded_by = trip.claimant_user_id THEN
      RAISE EXCEPTION 'A repayment is recorded by someone other than the traveller' USING ERRCODE = 'check_violation';
    END IF;
    IF travel_approved_it(NEW.trip_id, NEW.recorded_by) THEN
      RAISE EXCEPTION 'The approver of a trip does not pay it' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.kind = 'advance' THEN
    IF trip.status <> 'approved' THEN
      RAISE EXCEPTION 'An advance is paid on an approved trip' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.amount_paise > trip.advance_requested_paise THEN
      RAISE EXCEPTION 'An advance is never more than was asked for' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  SELECT balance_paise INTO bal FROM travel_settlements WHERE trip_id = NEW.trip_id;
  IF bal IS NULL THEN
    RAISE EXCEPTION 'No payment before the settlement is confirmed' USING ERRCODE = 'check_violation';
  END IF;
  outstanding := bal
    - COALESCE((SELECT SUM(amount_paise) FROM travel_payments WHERE trip_id = NEW.trip_id AND kind = 'balance'), 0)
    + COALESCE((SELECT SUM(amount_paise) FROM travel_payments WHERE trip_id = NEW.trip_id AND kind IN ('repayment', 'payroll')), 0);
  IF NEW.kind = 'balance' AND (outstanding <= 0 OR NEW.amount_paise > outstanding) THEN
    RAISE EXCEPTION 'A balance payment is never more than is owed to the traveller' USING ERRCODE = 'check_violation';
  END IF;
  -- A payroll deduction has already happened: it is recorded as it was, even above what is owed (the
  -- difference is then owed back). Only a repayment someone types is held to the amount owed.
  IF NEW.kind = 'repayment' AND (outstanding >= 0 OR NEW.amount_paise > -outstanding) THEN
    RAISE EXCEPTION 'A recovery is never more than is owed by the traveller' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER travel_payments_guard_ck
  BEFORE INSERT ON travel_payments
  FOR EACH ROW EXECUTE FUNCTION travel_payments_guard();
--> statement-breakpoint
-- Who confirms the figures: never the traveller, an approver, or whoever took a step for the traveller.
CREATE FUNCTION travel_settlements_insert_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM travel_trips WHERE id = NEW.trip_id AND claimant_user_id = NEW.confirmed_by) THEN
    RAISE EXCEPTION 'Nobody confirms their own trip' USING ERRCODE = 'check_violation';
  END IF;
  IF travel_approved_it(NEW.trip_id, NEW.confirmed_by) THEN
    RAISE EXCEPTION 'The approver of a trip does not confirm it' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM travel_events
             WHERE trip_id = NEW.trip_id AND actor_user_id = NEW.confirmed_by
               AND detail->>'onBehalf' = 'true') THEN
    RAISE EXCEPTION 'Whoever acted for the traveller does not confirm the trip' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER travel_settlements_insert_guard_ck
  BEFORE INSERT ON travel_settlements
  FOR EACH ROW EXECUTE FUNCTION travel_settlements_insert_guard();
--> statement-breakpoint
-- A claim is a trip's from the start or never: moving it on or off a trip would let its bills be paid twice.
CREATE FUNCTION travel_claim_trip_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.trip_id IS DISTINCT FROM OLD.trip_id THEN
    RAISE EXCEPTION 'A claim keeps its trip' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER travel_claim_trip_ck
  BEFORE UPDATE OF trip_id ON expense_claims
  FOR EACH ROW EXECUTE FUNCTION travel_claim_trip_guard();
--> statement-breakpoint
-- A confirmed settlement keeps its figures; only the way a balance owed by the traveller is recovered may change.
CREATE FUNCTION travel_settlements_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A settlement is never removed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.trip_id <> OLD.trip_id OR NEW.bills_paise <> OLD.bills_paise
     OR NEW.allowance_paise <> OLD.allowance_paise OR NEW.actuals_paise <> OLD.actuals_paise
     OR NEW.advance_paise <> OLD.advance_paise OR NEW.balance_paise <> OLD.balance_paise
     OR NEW.confirmed_by <> OLD.confirmed_by OR NEW.confirmed_on <> OLD.confirmed_on
     OR NEW.claim_id IS DISTINCT FROM OLD.claim_id THEN
    RAISE EXCEPTION 'A confirmed settlement cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER travel_settlements_guard_ck
  BEFORE UPDATE OR DELETE ON travel_settlements
  FOR EACH ROW EXECUTE FUNCTION travel_settlements_guard();
--> statement-breakpoint
-- Nothing of the trips is hard-deleted by the application.
REVOKE DELETE, TRUNCATE ON travel_trips, travel_settlements FROM solarhr_app;
--> statement-breakpoint
REVOKE TRUNCATE ON travel_legs, travel_bill_facts, travel_payroll_links FROM solarhr_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON travel_events, travel_payments, travel_settlement_lines FROM solarhr_app;
