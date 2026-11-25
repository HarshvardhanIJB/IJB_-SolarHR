CREATE TABLE "expense_bills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"claim_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"department_id" uuid,
	"line_no" integer NOT NULL,
	"bill_date" date NOT NULL,
	"category_code" text NOT NULL,
	"vendor" text NOT NULL,
	"bill_number" text,
	"description" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"project_code" text,
	"cost_centre_code" text,
	"document_id" uuid,
	"gstin" text,
	"taxable_value_paise" bigint,
	"cgst_paise" bigint,
	"sgst_paise" bigint,
	"igst_paise" bigint,
	"cess_paise" bigint,
	"field_sources" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"late" boolean DEFAULT false NOT NULL,
	"line_status" text DEFAULT 'pending' NOT NULL,
	"verified_amount_paise" bigint,
	"verifier_note" text,
	"verified_by" uuid,
	"verified_at" timestamp with time zone,
	"taxable" boolean,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_bills_line_uq" UNIQUE("claim_id","line_no"),
	CONSTRAINT "expense_bills_amount_ck" CHECK ("expense_bills"."amount_paise" > 0),
	CONSTRAINT "expense_bills_line_ck" CHECK ("expense_bills"."line_status" in ('pending', 'accepted', 'reduced', 'rejected')),
	CONSTRAINT "expense_bills_verified_ck" CHECK ("expense_bills"."verified_amount_paise" is null or ("expense_bills"."verified_amount_paise" >= 0 and "expense_bills"."verified_amount_paise" <= "expense_bills"."amount_paise"))
);
--> statement-breakpoint
ALTER TABLE "expense_bills" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "expense_claim_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"claim_id" uuid NOT NULL,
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
ALTER TABLE "expense_claim_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "expense_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"claimant_user_id" uuid,
	"legal_entity_id" uuid NOT NULL,
	"department_id" uuid,
	"grade_code" text,
	"kind" text DEFAULT 'regular' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"purpose" text NOT NULL,
	"emergency_note" text,
	"serial" text,
	"raised_by" uuid NOT NULL,
	"on_behalf" boolean DEFAULT false NOT NULL,
	"submitted_at" timestamp with time zone,
	"submitted_on" date,
	"claimed_paise" bigint DEFAULT 0 NOT NULL,
	"verified_paise" bigint,
	"approved_paise" bigint,
	"paid_paise" bigint,
	"taxable_paise" bigint,
	"non_taxable_paise" bigint,
	"route" text,
	"verifier_id" uuid,
	"verified_at" timestamp with time zone,
	"approver_id" uuid,
	"approved_at" timestamp with time zone,
	"payer_id" uuid,
	"paid_on" date,
	"paid_mode" text,
	"paid_reference" text,
	"approval_request_id" uuid,
	"originals_required" boolean DEFAULT false NOT NULL,
	"originals_received_on" date,
	"originals_received_by" uuid,
	"bills_pending" boolean DEFAULT false NOT NULL,
	"has_exception" boolean DEFAULT false NOT NULL,
	"policy_version_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_claims_kind_ck" CHECK ("expense_claims"."kind" in ('regular', 'emergency')),
	CONSTRAINT "expense_claims_status_ck" CHECK ("expense_claims"."status" in ('draft', 'submitted', 'verified', 'approved', 'paid', 'sent_back', 'rejected', 'withdrawn')),
	CONSTRAINT "expense_claims_route_ck" CHECK ("expense_claims"."route" is null or "expense_claims"."route" in ('salary', 'separate')),
	CONSTRAINT "expense_claims_amounts_ck" CHECK ("expense_claims"."claimed_paise" >= 0)
);
--> statement-breakpoint
ALTER TABLE "expense_claims" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "expense_dimensions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"sort_order" integer DEFAULT 100 NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_dimensions_code_uq" UNIQUE("org_id","kind","code"),
	CONSTRAINT "expense_dimensions_kind_ck" CHECK ("expense_dimensions"."kind" in ('category', 'project', 'cost_centre')),
	CONSTRAINT "expense_dimensions_dates_ck" CHECK ("expense_dimensions"."effective_to" is null or "expense_dimensions"."effective_to" >= "expense_dimensions"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "expense_dimensions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "expense_ledger_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"mapping_key" text NOT NULL,
	"ledger" text NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_ledger_mappings_dates_ck" CHECK ("expense_ledger_mappings"."effective_to" is null or "expense_ledger_mappings"."effective_to" >= "expense_ledger_mappings"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "expense_ledger_mappings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "expense_payment_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"paid_on" date NOT NULL,
	"mode" text NOT NULL,
	"reference" text NOT NULL,
	"total_paise" bigint NOT NULL,
	"claim_count" integer NOT NULL,
	"paid_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_payment_batches_mode_ck" CHECK ("expense_payment_batches"."mode" in ('bank_transfer', 'upi', 'cheque', 'cash'))
);
--> statement-breakpoint
ALTER TABLE "expense_payment_batches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "expense_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"claim_id" uuid NOT NULL,
	"batch_id" uuid,
	"person_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"department_id" uuid,
	"route" text NOT NULL,
	"mode" text NOT NULL,
	"reference" text NOT NULL,
	"paid_on" date NOT NULL,
	"amount_paise" bigint NOT NULL,
	"taxable_paise" bigint DEFAULT 0 NOT NULL,
	"non_taxable_paise" bigint DEFAULT 0 NOT NULL,
	"payroll_run_id" uuid,
	"paid_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_payments_claim_uq" UNIQUE("claim_id"),
	CONSTRAINT "expense_payments_route_ck" CHECK ("expense_payments"."route" in ('salary', 'separate')),
	CONSTRAINT "expense_payments_mode_ck" CHECK ("expense_payments"."mode" in ('bank_transfer', 'upi', 'cheque', 'cash', 'salary')),
	CONSTRAINT "expense_payments_amount_ck" CHECK ("expense_payments"."amount_paise" >= 0)
);
--> statement-breakpoint
ALTER TABLE "expense_payments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "expense_payroll_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"claim_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_payroll_links_claim_uq" UNIQUE("claim_id")
);
--> statement-breakpoint
ALTER TABLE "expense_payroll_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "expense_vouchers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"claim_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"department_id" uuid,
	"state" text DEFAULT 'queued' NOT NULL,
	"document_id" uuid,
	"error" text,
	"requested_by" uuid,
	"generated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_vouchers_claim_uq" UNIQUE("claim_id"),
	CONSTRAINT "expense_vouchers_state_ck" CHECK ("expense_vouchers"."state" in ('queued', 'ready', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "expense_vouchers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "expense_bills" ADD CONSTRAINT "expense_bills_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_bills" ADD CONSTRAINT "expense_bills_claim_id_expense_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."expense_claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_bills" ADD CONSTRAINT "expense_bills_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_claim_events" ADD CONSTRAINT "expense_claim_events_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_claim_events" ADD CONSTRAINT "expense_claim_events_claim_id_expense_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."expense_claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_claim_events" ADD CONSTRAINT "expense_claim_events_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_claims" ADD CONSTRAINT "expense_claims_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_claims" ADD CONSTRAINT "expense_claims_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_dimensions" ADD CONSTRAINT "expense_dimensions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_ledger_mappings" ADD CONSTRAINT "expense_ledger_mappings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_payment_batches" ADD CONSTRAINT "expense_payment_batches_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_payments" ADD CONSTRAINT "expense_payments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_payments" ADD CONSTRAINT "expense_payments_claim_id_expense_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."expense_claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_payments" ADD CONSTRAINT "expense_payments_batch_id_expense_payment_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."expense_payment_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_payments" ADD CONSTRAINT "expense_payments_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_payroll_links" ADD CONSTRAINT "expense_payroll_links_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_payroll_links" ADD CONSTRAINT "expense_payroll_links_claim_id_expense_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."expense_claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_payroll_links" ADD CONSTRAINT "expense_payroll_links_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_vouchers" ADD CONSTRAINT "expense_vouchers_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_vouchers" ADD CONSTRAINT "expense_vouchers_claim_id_expense_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."expense_claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_vouchers" ADD CONSTRAINT "expense_vouchers_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "expense_bills_person_day_idx" ON "expense_bills" USING btree ("org_id","person_id","bill_date");--> statement-breakpoint
CREATE INDEX "expense_bills_claim_idx" ON "expense_bills" USING btree ("org_id","claim_id");--> statement-breakpoint
CREATE INDEX "expense_claim_events_claim_idx" ON "expense_claim_events" USING btree ("org_id","claim_id","at");--> statement-breakpoint
CREATE INDEX "expense_claims_person_idx" ON "expense_claims" USING btree ("org_id","person_id","status");--> statement-breakpoint
CREATE INDEX "expense_claims_status_idx" ON "expense_claims" USING btree ("org_id","status","submitted_on");--> statement-breakpoint
CREATE UNIQUE INDEX "expense_claims_serial_uq" ON "expense_claims" USING btree ("org_id","legal_entity_id","serial") WHERE "expense_claims"."serial" is not null;--> statement-breakpoint
CREATE INDEX "expense_ledger_mappings_key_idx" ON "expense_ledger_mappings" USING btree ("org_id","mapping_key","effective_from");--> statement-breakpoint
CREATE INDEX "expense_payments_date_idx" ON "expense_payments" USING btree ("org_id","paid_on");--> statement-breakpoint
CREATE INDEX "expense_payroll_links_run_idx" ON "expense_payroll_links" USING btree ("org_id","run_id");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "expense_bills" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("expense_bills"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("expense_bills"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "expense_claim_events" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("expense_claim_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("expense_claim_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "expense_claims" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("expense_claims"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("expense_claims"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "expense_dimensions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("expense_dimensions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("expense_dimensions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "expense_ledger_mappings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("expense_ledger_mappings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("expense_ledger_mappings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "expense_payment_batches" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("expense_payment_batches"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("expense_payment_batches"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "expense_payments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("expense_payments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("expense_payments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "expense_payroll_links" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("expense_payroll_links"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("expense_payroll_links"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "expense_vouchers" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("expense_vouchers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("expense_vouchers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- Guards (WP-40). A claim moves forward only, nobody verifies, approves or pays their own claim, a
-- paid claim's figures are fixed, the trail and the payments are append-only.
CREATE FUNCTION expense_claims_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  allowed boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'A claim starts as a draft' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.serial IS DISTINCT FROM OLD.serial AND OLD.serial IS NOT NULL THEN
    RAISE EXCEPTION 'A claim serial never changes' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.person_id <> OLD.person_id OR NEW.legal_entity_id <> OLD.legal_entity_id OR NEW.kind <> OLD.kind THEN
    RAISE EXCEPTION 'A claim keeps its person, legal entity and kind' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status THEN
    allowed := CASE OLD.status
      WHEN 'draft' THEN NEW.status IN ('submitted', 'withdrawn')
      WHEN 'sent_back' THEN NEW.status IN ('submitted', 'withdrawn')
      WHEN 'submitted' THEN NEW.status IN ('verified', 'sent_back', 'rejected', 'withdrawn')
        OR (NEW.kind = 'emergency' AND NEW.status = 'approved')
      WHEN 'verified' THEN NEW.status IN ('approved', 'sent_back', 'rejected', 'withdrawn')
      WHEN 'approved' THEN NEW.status IN ('paid')
      ELSE false
    END;
    IF NOT allowed THEN
      RAISE EXCEPTION 'A claim cannot move from % to %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.verifier_id IS NOT NULL AND NEW.verifier_id IS DISTINCT FROM OLD.verifier_id
     AND NEW.verifier_id = NEW.claimant_user_id THEN
    RAISE EXCEPTION 'Nobody verifies their own claim' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.approver_id IS NOT NULL AND NEW.approver_id IS DISTINCT FROM OLD.approver_id THEN
    IF NEW.approver_id = NEW.claimant_user_id THEN
      RAISE EXCEPTION 'Nobody approves their own claim' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.kind = 'regular' AND NEW.approver_id = NEW.verifier_id THEN
      RAISE EXCEPTION 'The verifier of a claim does not approve it' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.payer_id IS NOT NULL AND NEW.payer_id IS DISTINCT FROM OLD.payer_id THEN
    IF NEW.payer_id = NEW.claimant_user_id THEN
      RAISE EXCEPTION 'Nobody pays their own claim' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.payer_id = NEW.approver_id THEN
      RAISE EXCEPTION 'The approver of a claim does not pay it' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.status = 'verified' AND NEW.verifier_id IS NULL THEN
    RAISE EXCEPTION 'A verified claim names its verifier' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'approved' AND NEW.approver_id IS NULL THEN
    RAISE EXCEPTION 'An approved claim names its approver' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'paid' AND OLD.status <> 'paid' THEN
    IF NEW.paid_on IS NULL OR NEW.paid_paise IS NULL OR NEW.route IS NULL THEN
      RAISE EXCEPTION 'A paid claim has a date, an amount and a route' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.route = 'separate' AND NEW.payer_id IS NULL THEN
      RAISE EXCEPTION 'A claim paid separately names who paid it' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.kind = 'regular' AND NEW.originals_required AND NEW.originals_received_on IS NULL THEN
      RAISE EXCEPTION 'The originals are needed before this claim is paid' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF OLD.status = 'paid' THEN
    IF NEW.claimed_paise IS DISTINCT FROM OLD.claimed_paise
       OR (OLD.verified_paise IS NOT NULL AND NEW.verified_paise IS DISTINCT FROM OLD.verified_paise)
       OR NEW.approved_paise IS DISTINCT FROM OLD.approved_paise
       OR NEW.paid_paise IS DISTINCT FROM OLD.paid_paise
       OR NEW.taxable_paise IS DISTINCT FROM OLD.taxable_paise
       OR NEW.non_taxable_paise IS DISTINCT FROM OLD.non_taxable_paise
       OR NEW.route IS DISTINCT FROM OLD.route
       OR NEW.payer_id IS DISTINCT FROM OLD.payer_id
       OR NEW.paid_on IS DISTINCT FROM OLD.paid_on
       OR NEW.status <> OLD.status THEN
      RAISE EXCEPTION 'A paid claim cannot be changed' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER expense_claims_guard_ck
  BEFORE INSERT OR UPDATE ON expense_claims
  FOR EACH ROW EXECUTE FUNCTION expense_claims_guard();
--> statement-breakpoint
-- Bills change only while the claim is with the claimant; the verifier's columns change while it is being checked.
CREATE FUNCTION expense_bills_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  claim_status text;
  claim_kind text;
  claim_pending boolean;
  open_for_claimant boolean;
BEGIN
  SELECT status, kind, bills_pending INTO claim_status, claim_kind, claim_pending
    FROM expense_claims WHERE id = COALESCE(NEW.claim_id, OLD.claim_id);
  open_for_claimant := claim_status IN ('draft', 'sent_back');
  IF TG_OP = 'INSERT' THEN
    IF NOT open_for_claimant THEN
      RAISE EXCEPTION 'Bills cannot be added to a claim in status %', claim_status USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF NOT open_for_claimant THEN
      RAISE EXCEPTION 'Bills cannot be removed from a claim in status %', claim_status USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.claim_id <> OLD.claim_id OR NEW.person_id <> OLD.person_id THEN
    RAISE EXCEPTION 'A bill stays on its claim' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT open_for_claimant THEN
    IF OLD.document_id IS NOT NULL AND NEW.document_id IS DISTINCT FROM OLD.document_id THEN
      RAISE EXCEPTION 'A submitted bill keeps its file' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.bill_date <> OLD.bill_date OR NEW.category_code <> OLD.category_code
       OR NEW.vendor <> OLD.vendor OR NEW.amount_paise <> OLD.amount_paise
       OR NEW.description <> OLD.description
       OR NEW.project_code IS DISTINCT FROM OLD.project_code
       OR NEW.cost_centre_code IS DISTINCT FROM OLD.cost_centre_code
       OR NEW.gstin IS DISTINCT FROM OLD.gstin
       OR NEW.taxable_value_paise IS DISTINCT FROM OLD.taxable_value_paise
       OR NEW.cgst_paise IS DISTINCT FROM OLD.cgst_paise
       OR NEW.sgst_paise IS DISTINCT FROM OLD.sgst_paise
       OR NEW.igst_paise IS DISTINCT FROM OLD.igst_paise THEN
      RAISE EXCEPTION 'A submitted bill cannot be changed' USING ERRCODE = 'check_violation';
    END IF;
    IF claim_status IN ('approved', 'paid') AND NOT claim_pending
       AND (NEW.line_status <> OLD.line_status OR NEW.verified_amount_paise IS DISTINCT FROM OLD.verified_amount_paise) THEN
      RAISE EXCEPTION 'A decided bill cannot be changed' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER expense_bills_guard_ck
  BEFORE INSERT OR UPDATE OR DELETE ON expense_bills
  FOR EACH ROW EXECUTE FUNCTION expense_bills_guard();
--> statement-breakpoint
CREATE FUNCTION expense_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER expense_claim_events_no_change
  BEFORE UPDATE OR DELETE ON expense_claim_events
  FOR EACH ROW EXECUTE FUNCTION expense_append_only();
--> statement-breakpoint
CREATE TRIGGER expense_payments_no_change
  BEFORE UPDATE OR DELETE ON expense_payments
  FOR EACH ROW EXECUTE FUNCTION expense_append_only();
--> statement-breakpoint
CREATE TRIGGER expense_payment_batches_no_change
  BEFORE UPDATE OR DELETE ON expense_payment_batches
  FOR EACH ROW EXECUTE FUNCTION expense_append_only();
--> statement-breakpoint
CREATE TRIGGER expense_claim_events_no_truncate
  BEFORE TRUNCATE ON expense_claim_events
  FOR EACH STATEMENT EXECUTE FUNCTION expense_append_only();
--> statement-breakpoint
CREATE TRIGGER expense_payments_no_truncate
  BEFORE TRUNCATE ON expense_payments
  FOR EACH STATEMENT EXECUTE FUNCTION expense_append_only();
--> statement-breakpoint
-- A payment needs a claim that is approved (or paid in the same move); a ledger mapping is only closed.
CREATE FUNCTION expense_ledger_mappings_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A ledger mapping is closed, never removed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.mapping_key <> OLD.mapping_key OR NEW.ledger <> OLD.ledger OR NEW.effective_from <> OLD.effective_from THEN
    RAISE EXCEPTION 'A ledger mapping is closed, never edited' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER expense_ledger_mappings_guard_ck
  BEFORE UPDATE OR DELETE ON expense_ledger_mappings
  FOR EACH ROW EXECUTE FUNCTION expense_ledger_mappings_guard();
--> statement-breakpoint
CREATE FUNCTION expense_dimensions_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind <> OLD.kind OR NEW.code <> OLD.code THEN
    RAISE EXCEPTION 'A category, project or cost centre keeps its code' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER expense_dimensions_guard_ck
  BEFORE UPDATE ON expense_dimensions
  FOR EACH ROW EXECUTE FUNCTION expense_dimensions_guard();
--> statement-breakpoint
-- Nothing of the claims is hard-deleted by the application.
REVOKE DELETE, TRUNCATE ON expense_dimensions, expense_ledger_mappings, expense_claims, expense_vouchers FROM solarhr_app;
--> statement-breakpoint
REVOKE TRUNCATE ON expense_bills, expense_payroll_links FROM solarhr_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON expense_claim_events, expense_payments, expense_payment_batches FROM solarhr_app;
