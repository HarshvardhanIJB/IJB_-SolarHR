CREATE TABLE "bonus_run_people" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"employment_id" uuid,
	"department_id" uuid,
	"outcome" text NOT NULL,
	"exclusion" text,
	"result_enc" text,
	"settled_elsewhere" boolean DEFAULT false NOT NULL,
	"paid_run_id" uuid,
	"claim_run_person_id" uuid,
	"claim_settlement_id" uuid,
	"claimed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bonus_run_people_uq" UNIQUE("run_id","person_id"),
	CONSTRAINT "bonus_run_people_one_claim_ck" CHECK (num_nonnulls("bonus_run_people"."claim_run_person_id", "bonus_run_people"."claim_settlement_id") <= 1),
	CONSTRAINT "bonus_run_people_outcome_ck" CHECK ("bonus_run_people"."outcome" in ('eligible', 'ex_gratia', 'excluded'))
);
--> statement-breakpoint
ALTER TABLE "bonus_run_people" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "bonus_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"year_from" date NOT NULL,
	"year_to" date NOT NULL,
	"rate_percent" text NOT NULL,
	"ex_gratia" boolean DEFAULT true NOT NULL,
	"pay_month" date NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"computed_at" timestamp with time zone,
	"computed_by" uuid,
	"fingerprint" jsonb,
	"totals_enc" text,
	"person_count" integer DEFAULT 0 NOT NULL,
	"eligible_count" integer DEFAULT 0 NOT NULL,
	"prepared_by" uuid,
	"prepared_at" timestamp with time zone,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"approved_digest" text,
	"sent_back_comment" text,
	"paid_run_id" uuid,
	"paid_on" date,
	"due_on" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bonus_runs_status_ck" CHECK ("bonus_runs"."status" in ('draft', 'approving', 'approved', 'paid', 'cancelled')),
	CONSTRAINT "bonus_runs_year_ck" CHECK ("bonus_runs"."year_to" > "bonus_runs"."year_from")
);
--> statement-breakpoint
ALTER TABLE "bonus_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "gratuity_accruals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"month" date NOT NULL,
	"person_count" integer DEFAULT 0 NOT NULL,
	"figures_enc" text NOT NULL,
	"version_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"computed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gratuity_accruals_month_uq" UNIQUE("org_id","legal_entity_id","month")
);
--> statement-breakpoint
ALTER TABLE "gratuity_accruals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "settlement_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"settlement_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"action" text NOT NULL,
	"from_status" text,
	"to_status" text,
	"actor_id" uuid,
	"comment" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "settlement_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "settlement_recoveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"settlement_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"code" text NOT NULL,
	"label" text NOT NULL,
	"recovery_type" text DEFAULT 'other' NOT NULL,
	"amount_enc" text NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settlement_recoveries_code_uq" UNIQUE("settlement_id","code")
);
--> statement-breakpoint
ALTER TABLE "settlement_recoveries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"department_id" uuid,
	"pay_group_id" uuid,
	"person_user_id" uuid,
	"reason" text NOT NULL,
	"last_working_day" date NOT NULL,
	"notice_required_days" integer DEFAULT 0 NOT NULL,
	"notice_served_days" integer DEFAULT 0 NOT NULL,
	"fixed_term" boolean DEFAULT false NOT NULL,
	"due_on" date,
	"due_rule" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"on_hold" boolean DEFAULT false NOT NULL,
	"hold_reason" text,
	"input_enc" text,
	"result_enc" text,
	"result_status" text,
	"fingerprint" jsonb,
	"recoverable" boolean DEFAULT false NOT NULL,
	"computed_at" timestamp with time zone,
	"computed_by" uuid,
	"opened_by" uuid NOT NULL,
	"prepared_by" uuid,
	"prepared_at" timestamp with time zone,
	"verified_by" uuid,
	"verified_at" timestamp with time zone,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"approved_digest" text,
	"sent_back_comment" text,
	"paid_run_id" uuid,
	"paid_on" date,
	"recovered_on" date,
	"recovery_reference" text,
	"recovery_recorded_by" uuid,
	"ended_employment" boolean DEFAULT false NOT NULL,
	"statement_state" text DEFAULT 'none' NOT NULL,
	"statement_document_id" uuid,
	"statement_error" text,
	"cancelled_reason" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settlements_status_ck" CHECK ("settlements"."status" in ('draft', 'verifying', 'verified', 'approved', 'paid', 'cancelled')),
	CONSTRAINT "settlements_reason_ck" CHECK ("settlements"."reason" in ('resignation', 'termination', 'retrenchment', 'dismissal', 'retirement', 'end_of_contract', 'death', 'disablement')),
	CONSTRAINT "settlements_statement_ck" CHECK ("settlements"."statement_state" in ('none', 'queued', 'ready', 'failed')),
	CONSTRAINT "settlements_notice_ck" CHECK ("settlements"."notice_required_days" >= 0 and "settlements"."notice_served_days" >= 0)
);
--> statement-breakpoint
ALTER TABLE "settlements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bonus_run_people" ADD CONSTRAINT "bonus_run_people_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bonus_run_people" ADD CONSTRAINT "bonus_run_people_run_id_bonus_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."bonus_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bonus_run_people" ADD CONSTRAINT "bonus_run_people_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bonus_runs" ADD CONSTRAINT "bonus_runs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gratuity_accruals" ADD CONSTRAINT "gratuity_accruals_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_events" ADD CONSTRAINT "settlement_events_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_events" ADD CONSTRAINT "settlement_events_settlement_id_settlements_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."settlements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_events" ADD CONSTRAINT "settlement_events_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_recoveries" ADD CONSTRAINT "settlement_recoveries_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_recoveries" ADD CONSTRAINT "settlement_recoveries_settlement_id_settlements_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."settlements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_recoveries" ADD CONSTRAINT "settlement_recoveries_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bonus_run_people_claim_run_person_idx" ON "bonus_run_people" USING btree ("claim_run_person_id");--> statement-breakpoint
CREATE INDEX "bonus_run_people_claim_settlement_idx" ON "bonus_run_people" USING btree ("claim_settlement_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bonus_runs_year_uq" ON "bonus_runs" USING btree ("org_id","legal_entity_id","year_from") WHERE "bonus_runs"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "settlement_events_idx" ON "settlement_events" USING btree ("settlement_id","at");--> statement-breakpoint
CREATE INDEX "settlements_person_idx" ON "settlements" USING btree ("org_id","person_id");--> statement-breakpoint
CREATE INDEX "settlements_status_idx" ON "settlements" USING btree ("org_id","status","due_on");--> statement-breakpoint
CREATE UNIQUE INDEX "settlements_open_uq" ON "settlements" USING btree ("employment_id") WHERE "settlements"."status" <> 'cancelled';--> statement-breakpoint
CREATE POLICY "org_isolation" ON "bonus_run_people" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("bonus_run_people"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("bonus_run_people"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "bonus_runs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("bonus_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("bonus_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "gratuity_accruals" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("gratuity_accruals"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("gratuity_accruals"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "settlement_events" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("settlement_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("settlement_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "settlement_recoveries" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("settlement_recoveries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("settlement_recoveries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "settlements" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("settlements"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("settlements"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- Guards (WP-37). A settlement moves forward only, or back to draft before payment (an approved one is
-- reopened with a reason when its payout run disagrees); the preparer,
-- the verifier and the approver are three different people and none of them is the leaver; its
-- figures change only in draft and never after approval; the trail is append-only.
CREATE FUNCTION settlements_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  allowed boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'A settlement starts as a draft' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.person_id <> OLD.person_id OR NEW.employment_id <> OLD.employment_id
     OR NEW.legal_entity_id <> OLD.legal_entity_id THEN
    RAISE EXCEPTION 'A settlement keeps its person, employment and legal entity' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status THEN
    allowed := CASE OLD.status
      WHEN 'draft' THEN NEW.status IN ('verifying', 'cancelled')
      WHEN 'verifying' THEN NEW.status IN ('verified', 'draft')
      WHEN 'verified' THEN NEW.status IN ('approved', 'draft')
      WHEN 'approved' THEN NEW.status IN ('paid', 'draft')
      ELSE false
    END;
    IF NOT allowed THEN
      RAISE EXCEPTION 'A settlement cannot move from % to %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF OLD.status <> 'draft' AND (
       NEW.input_enc IS DISTINCT FROM OLD.input_enc
    OR NEW.result_enc IS DISTINCT FROM OLD.result_enc
    OR NEW.result_status IS DISTINCT FROM OLD.result_status
    OR NEW.fingerprint IS DISTINCT FROM OLD.fingerprint
    OR NEW.recoverable IS DISTINCT FROM OLD.recoverable
    OR NEW.last_working_day <> OLD.last_working_day
    OR NEW.reason <> OLD.reason
    OR NEW.notice_required_days <> OLD.notice_required_days
    OR NEW.notice_served_days <> OLD.notice_served_days
    OR NEW.fixed_term <> OLD.fixed_term) THEN
    RAISE EXCEPTION 'The figures of a settlement change only in draft' USING ERRCODE = 'check_violation';
  END IF;
  -- Reopening (approved -> draft) clears the approvals; nothing else may touch them once approved.
  IF OLD.status IN ('approved', 'paid') AND NOT (OLD.status = 'approved' AND NEW.status = 'draft') AND (
       NEW.approved_digest IS DISTINCT FROM OLD.approved_digest
    OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
    OR NEW.verified_by IS DISTINCT FROM OLD.verified_by
    OR NEW.prepared_by IS DISTINCT FROM OLD.prepared_by) THEN
    RAISE EXCEPTION 'An approved settlement cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'paid' AND (
       NEW.paid_run_id IS DISTINCT FROM OLD.paid_run_id
    OR NEW.paid_on IS DISTINCT FROM OLD.paid_on
    OR NEW.on_hold IS DISTINCT FROM OLD.on_hold) THEN
    RAISE EXCEPTION 'A paid settlement cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.prepared_by IS NOT NULL AND NEW.prepared_by IS DISTINCT FROM OLD.prepared_by
     AND NEW.prepared_by = NEW.person_user_id THEN
    RAISE EXCEPTION 'Nobody prepares their own settlement' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.verified_by IS NOT NULL AND NEW.verified_by IS DISTINCT FROM OLD.verified_by
     AND (NEW.verified_by = NEW.prepared_by OR NEW.verified_by = NEW.person_user_id) THEN
    RAISE EXCEPTION 'The verifier of a settlement is not its preparer or the leaver' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.approved_by IS NOT NULL AND NEW.approved_by IS DISTINCT FROM OLD.approved_by
     AND (NEW.approved_by = NEW.prepared_by OR NEW.approved_by = NEW.verified_by
          OR NEW.approved_by = NEW.person_user_id) THEN
    RAISE EXCEPTION 'The approver of a settlement did not prepare or verify it and is not the leaver' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'verified' AND NEW.verified_by IS NULL THEN
    RAISE EXCEPTION 'A verified settlement names its verifier' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'approved' AND (NEW.approved_by IS NULL OR NEW.approved_digest IS NULL) THEN
    RAISE EXCEPTION 'An approved settlement names its approver and its figures' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'paid' AND (NEW.paid_run_id IS NULL OR NEW.paid_on IS NULL) THEN
    RAISE EXCEPTION 'A paid settlement names the run that paid it and the date' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER settlements_guard_ck
  BEFORE INSERT OR UPDATE ON settlements
  FOR EACH ROW EXECUTE FUNCTION settlements_guard();
--> statement-breakpoint
-- Recoveries are typed while the settlement is a draft.
CREATE FUNCTION settlement_recoveries_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  s_status text;
BEGIN
  SELECT status INTO s_status FROM settlements WHERE id = COALESCE(NEW.settlement_id, OLD.settlement_id);
  IF s_status <> 'draft' THEN
    RAISE EXCEPTION 'Recoveries change only while the settlement is a draft' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER settlement_recoveries_guard_ck
  BEFORE INSERT OR UPDATE OR DELETE ON settlement_recoveries
  FOR EACH ROW EXECUTE FUNCTION settlement_recoveries_guard();
--> statement-breakpoint
CREATE FUNCTION bonus_runs_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  allowed boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'A bonus run starts as a draft' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.legal_entity_id <> OLD.legal_entity_id OR NEW.year_from <> OLD.year_from OR NEW.year_to <> OLD.year_to THEN
    RAISE EXCEPTION 'A bonus run keeps its legal entity and year' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status THEN
    allowed := CASE OLD.status
      WHEN 'draft' THEN NEW.status IN ('approving', 'cancelled')
      WHEN 'approving' THEN NEW.status IN ('approved', 'draft')
      WHEN 'approved' THEN NEW.status IN ('paid')
      ELSE false
    END;
    IF NOT allowed THEN
      RAISE EXCEPTION 'A bonus run cannot move from % to %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
    -- Paid only when every payable person in it is paid (or was paid in a final settlement).
    IF NEW.status = 'paid' AND EXISTS (
         SELECT 1 FROM bonus_run_people p
          WHERE p.run_id = NEW.id AND p.outcome <> 'excluded'
            AND NOT p.settled_elsewhere AND p.paid_run_id IS NULL) THEN
      RAISE EXCEPTION 'A bonus run is paid only when every payable person in it is paid'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF OLD.status <> 'draft' AND (
       NEW.totals_enc IS DISTINCT FROM OLD.totals_enc
    OR NEW.rate_percent <> OLD.rate_percent
    OR NEW.ex_gratia <> OLD.ex_gratia
    OR NEW.pay_month <> OLD.pay_month
    OR NEW.fingerprint IS DISTINCT FROM OLD.fingerprint) THEN
    RAISE EXCEPTION 'The figures of a bonus run change only in draft' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('approved', 'paid') AND NEW.approved_digest IS DISTINCT FROM OLD.approved_digest THEN
    RAISE EXCEPTION 'An approved bonus run cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.approved_by IS NOT NULL AND NEW.approved_by IS DISTINCT FROM OLD.approved_by
     AND NEW.approved_by = NEW.prepared_by THEN
    RAISE EXCEPTION 'Nobody approves a bonus run they prepared' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'approved' AND (NEW.approved_by IS NULL OR NEW.approved_digest IS NULL) THEN
    RAISE EXCEPTION 'An approved bonus run names its approver and its figures' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'paid' AND (NEW.paid_run_id IS NULL OR NEW.paid_on IS NULL) THEN
    RAISE EXCEPTION 'A paid bonus run names the run that paid it' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER bonus_runs_guard_ck
  BEFORE INSERT OR UPDATE ON bonus_runs
  FOR EACH ROW EXECUTE FUNCTION bonus_runs_guard();
--> statement-breakpoint
-- A bonus run's people change only in draft; once approved only the paying run is written.
CREATE FUNCTION bonus_run_people_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  r_status text;
BEGIN
  SELECT status INTO r_status FROM bonus_runs WHERE id = COALESCE(NEW.run_id, OLD.run_id);
  IF r_status = 'draft' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND r_status IN ('approved', 'paid')
     AND NEW.result_enc IS NOT DISTINCT FROM OLD.result_enc
     AND NEW.outcome = OLD.outcome AND NEW.exclusion IS NOT DISTINCT FROM OLD.exclusion
     AND NEW.person_id = OLD.person_id AND NEW.run_id = OLD.run_id
     AND NEW.settled_elsewhere = OLD.settled_elsewhere
     AND OLD.paid_run_id IS NULL THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'The people of a bonus run change only in draft' USING ERRCODE = 'check_violation';
END
$$;
--> statement-breakpoint
CREATE TRIGGER bonus_run_people_guard_ck
  BEFORE INSERT OR UPDATE OR DELETE ON bonus_run_people
  FOR EACH ROW EXECUTE FUNCTION bonus_run_people_guard();
--> statement-breakpoint
CREATE FUNCTION settlement_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER settlement_events_no_change
  BEFORE UPDATE OR DELETE ON settlement_events
  FOR EACH ROW EXECUTE FUNCTION settlement_append_only();
--> statement-breakpoint
CREATE TRIGGER settlement_events_no_truncate
  BEFORE TRUNCATE ON settlement_events
  FOR EACH STATEMENT EXECUTE FUNCTION settlement_append_only();
--> statement-breakpoint
-- Nothing of settlements, bonus runs or accruals is hard-deleted by the application.
REVOKE DELETE, TRUNCATE ON settlements, bonus_runs, gratuity_accruals FROM solarhr_app;
--> statement-breakpoint
REVOKE TRUNCATE ON settlement_recoveries, bonus_run_people FROM solarhr_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON settlement_events FROM solarhr_app;
--> statement-breakpoint
-- Bonus claims (review 3 of WP-37). A payable bonus row has at most one claimant (the check above):
-- a payroll run person row or a settlement. A claim is never handed from one claimant to another
-- without being released first, it does not change once the row is paid, and the row is marked paid
-- only by its claimant's payment: the run of the claiming run person row, the run that releases
-- that row's held pay, or the run that paid the claiming settlement.
CREATE FUNCTION bonus_run_people_claim_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.claim_run_person_id IS NOT NULL OR NEW.claim_settlement_id IS NOT NULL
       OR NEW.claimed_at IS NOT NULL OR NEW.paid_run_id IS NOT NULL THEN
      RAISE EXCEPTION 'A bonus row starts unclaimed and unpaid' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.claim_settlement_id IS NOT NULL
     AND NEW.claim_settlement_id IS DISTINCT FROM OLD.claim_settlement_id
     AND NOT EXISTS (
       SELECT 1 FROM settlements s
        WHERE s.id = NEW.claim_settlement_id AND s.org_id = NEW.org_id
          AND s.person_id = NEW.person_id) THEN
    RAISE EXCEPTION 'A bonus row is claimed only by a settlement of the same person'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.claim_run_person_id IS NOT NULL
     AND NEW.claim_run_person_id IS DISTINCT FROM OLD.claim_run_person_id
     AND NOT EXISTS (
       SELECT 1 FROM payroll_run_people p
        WHERE p.id = NEW.claim_run_person_id AND p.org_id = NEW.org_id
          AND p.person_id = NEW.person_id) THEN
    RAISE EXCEPTION 'A bonus row is claimed only by the same person in a payroll run'
      USING ERRCODE = 'check_violation';
  END IF;
  IF (OLD.claim_run_person_id IS NOT NULL OR OLD.claim_settlement_id IS NOT NULL)
     AND (NEW.claim_run_person_id IS NOT NULL OR NEW.claim_settlement_id IS NOT NULL)
     AND (NEW.claim_run_person_id IS DISTINCT FROM OLD.claim_run_person_id
          OR NEW.claim_settlement_id IS DISTINCT FROM OLD.claim_settlement_id) THEN
    RAISE EXCEPTION 'A bonus row has one claimant: release the claim before another takes it'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.paid_run_id IS NOT NULL AND OLD.paid_run_id IS NULL THEN
    IF NEW.claim_run_person_id IS DISTINCT FROM OLD.claim_run_person_id
       OR NEW.claim_settlement_id IS DISTINCT FROM OLD.claim_settlement_id
       OR (NEW.claim_run_person_id IS NULL AND NEW.claim_settlement_id IS NULL) THEN
      RAISE EXCEPTION 'A bonus row is paid only by its claimant' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.claim_settlement_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM settlements s
          WHERE s.id = NEW.claim_settlement_id AND s.paid_run_id = NEW.paid_run_id) THEN
      RAISE EXCEPTION 'A bonus row claimed by a settlement is paid by the run that paid it'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.claim_run_person_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM payroll_run_people p
          WHERE p.run_id = NEW.paid_run_id
            AND (p.id = NEW.claim_run_person_id OR p.releases_row_id = NEW.claim_run_person_id)) THEN
      RAISE EXCEPTION 'A bonus row claimed in a payroll run is paid by that run or by the run releasing its hold'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER bonus_run_people_claim_ck
  BEFORE INSERT OR UPDATE ON bonus_run_people
  FOR EACH ROW EXECUTE FUNCTION bonus_run_people_claim_guard();
--> statement-breakpoint
-- A row that releases held pay is always paid in its run (WP-37 reviews 7 and 8): never excluded or
-- held. Every writer refuses first with its own message; under READ COMMITTED a racing update is
-- re-checked against the committed row, so the race cannot leave such a row either.
ALTER TABLE "payroll_run_people" ADD CONSTRAINT "payroll_rp_release_included_ck"
  CHECK ("releases_row_id" IS NULL OR "state" = 'included');
