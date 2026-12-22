CREATE TYPE "public"."loan_status" AS ENUM('requested', 'approved', 'disbursed', 'repaying', 'closed', 'rejected', 'withdrawn');--> statement-breakpoint
CREATE TABLE "increment_cycles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"effective_from" date NOT NULL,
	"budget_paise" bigint NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"closed_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "increment_cycles_budget_ck" CHECK ("increment_cycles"."budget_paise" >= 0),
	CONSTRAINT "increment_cycles_status_ck" CHECK ("increment_cycles"."status" in ('open', 'closed'))
);
--> statement-breakpoint
ALTER TABLE "increment_cycles" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "increment_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"basis_points" integer NOT NULL,
	"base_annual_enc" text NOT NULL,
	"proposed_annual_enc" text NOT NULL,
	"increase_enc" text NOT NULL,
	"note" text,
	"out_of_band" boolean DEFAULT false NOT NULL,
	"exception_note" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"revision_id" uuid,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "increment_items_bp_ck" CHECK ("increment_items"."basis_points" between 0 and 10000),
	CONSTRAINT "increment_items_status_ck" CHECK ("increment_items"."status" in ('pending', 'applied', 'rejected', 'withdrawn'))
);
--> statement-breakpoint
ALTER TABLE "increment_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "loan_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"loan_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"months" integer,
	"reason" text NOT NULL,
	"reference" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"asked_paise" bigint,
	"settled_paise" bigint,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loan_changes_kind_ck" CHECK ("loan_changes"."kind" in ('pause', 'early_closure', 'write_off')),
	CONSTRAINT "loan_changes_status_ck" CHECK ("loan_changes"."status" in ('pending', 'approved', 'rejected', 'withdrawn')),
	CONSTRAINT "loan_changes_months_ck" CHECK (("loan_changes"."kind" = 'pause') = ("loan_changes"."months" is not null))
);
--> statement-breakpoint
ALTER TABLE "loan_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "loan_instalments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"loan_id" uuid NOT NULL,
	"no" integer NOT NULL,
	"due_month" date NOT NULL,
	"amount_paise" bigint NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"run_id" uuid,
	"recovered_paise" bigint DEFAULT 0 NOT NULL,
	"carried_paise" bigint DEFAULT 0 NOT NULL,
	"carried_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loan_instalments_amount_ck" CHECK ("loan_instalments"."amount_paise" > 0),
	CONSTRAINT "loan_instalments_status_ck" CHECK ("loan_instalments"."status" in ('scheduled', 'recovered', 'short', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "loan_instalments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "loan_recoveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"loan_id" uuid NOT NULL,
	"instalment_id" uuid,
	"run_id" uuid,
	"kind" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"on_date" date NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loan_recoveries_amount_ck" CHECK ("loan_recoveries"."amount_paise" > 0),
	CONSTRAINT "loan_recoveries_kind_ck" CHECK ("loan_recoveries"."kind" in ('instalment', 'carried', 'early_closure', 'write_off'))
);
--> statement-breakpoint
ALTER TABLE "loan_recoveries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "loans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"serial" text NOT NULL,
	"kind" text NOT NULL,
	"purpose" text NOT NULL,
	"principal_paise" bigint NOT NULL,
	"instalment_count" integer NOT NULL,
	"start_month" date NOT NULL,
	"status" "loan_status" DEFAULT 'requested' NOT NULL,
	"close_reason" text,
	"approved_at" timestamp with time zone,
	"approved_by" uuid,
	"approval_party_ids" jsonb,
	"disbursed_on" date,
	"disbursed_by" uuid,
	"disbursement_reference" text,
	"closed_on" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loans_principal_ck" CHECK ("loans"."principal_paise" > 0),
	CONSTRAINT "loans_count_ck" CHECK ("loans"."instalment_count" between 1 and 120),
	CONSTRAINT "loans_kind_ck" CHECK ("loans"."kind" in ('loan', 'advance')),
	CONSTRAINT "loans_start_ck" CHECK (extract(day from "loans"."start_month") = 1)
);
--> statement-breakpoint
ALTER TABLE "loans" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pay_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"assignment_id" uuid NOT NULL,
	"previous_assignment_id" uuid,
	"effective_from" date NOT NULL,
	"band_state" text NOT NULL,
	"exception_note" text,
	"corrects_revision_id" uuid,
	"increment_item_id" uuid,
	"letter_status" text DEFAULT 'waiting_approval' NOT NULL,
	"letter_document_id" uuid,
	"letter_signing_request_id" uuid,
	"letter_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pay_revisions_band_ck" CHECK ("pay_revisions"."band_state" in ('within', 'below', 'above', 'none')
        and (("pay_revisions"."band_state" in ('below', 'above')) = ("pay_revisions"."exception_note" is not null)))
);
--> statement-breakpoint
ALTER TABLE "pay_revisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "increment_cycles" ADD CONSTRAINT "increment_cycles_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "increment_items" ADD CONSTRAINT "increment_items_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "increment_items" ADD CONSTRAINT "increment_items_cycle_id_increment_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."increment_cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "increment_items" ADD CONSTRAINT "increment_items_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "increment_items" ADD CONSTRAINT "increment_items_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "increment_items" ADD CONSTRAINT "increment_items_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "increment_items" ADD CONSTRAINT "increment_items_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "increment_items" ADD CONSTRAINT "increment_items_revision_id_pay_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."pay_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_changes" ADD CONSTRAINT "loan_changes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_changes" ADD CONSTRAINT "loan_changes_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_instalments" ADD CONSTRAINT "loan_instalments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_instalments" ADD CONSTRAINT "loan_instalments_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_instalments" ADD CONSTRAINT "loan_instalments_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_recoveries" ADD CONSTRAINT "loan_recoveries_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_recoveries" ADD CONSTRAINT "loan_recoveries_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_recoveries" ADD CONSTRAINT "loan_recoveries_instalment_id_loan_instalments_id_fk" FOREIGN KEY ("instalment_id") REFERENCES "public"."loan_instalments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_recoveries" ADD CONSTRAINT "loan_recoveries_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_revisions" ADD CONSTRAINT "pay_revisions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_revisions" ADD CONSTRAINT "pay_revisions_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_revisions" ADD CONSTRAINT "pay_revisions_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_revisions" ADD CONSTRAINT "pay_revisions_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_revisions" ADD CONSTRAINT "pay_revisions_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_revisions" ADD CONSTRAINT "pay_revisions_assignment_id_pay_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."pay_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_revisions" ADD CONSTRAINT "pay_revisions_previous_assignment_id_pay_assignments_id_fk" FOREIGN KEY ("previous_assignment_id") REFERENCES "public"."pay_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pay_revisions" ADD CONSTRAINT "pay_revisions_corrects_revision_id_pay_revisions_id_fk" FOREIGN KEY ("corrects_revision_id") REFERENCES "public"."pay_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "increment_cycles_name_uq" ON "increment_cycles" USING btree ("org_id","name");--> statement-breakpoint
CREATE INDEX "increment_items_cycle_idx" ON "increment_items" USING btree ("cycle_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "increment_items_open_uq" ON "increment_items" USING btree ("cycle_id","employment_id") WHERE "increment_items"."status" in ('pending', 'applied');--> statement-breakpoint
CREATE INDEX "loan_changes_loan_idx" ON "loan_changes" USING btree ("loan_id");--> statement-breakpoint
CREATE UNIQUE INDEX "loan_changes_pending_uq" ON "loan_changes" USING btree ("loan_id") WHERE "loan_changes"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "loan_instalments_no_uq" ON "loan_instalments" USING btree ("loan_id","no");--> statement-breakpoint
CREATE INDEX "loan_instalments_due_idx" ON "loan_instalments" USING btree ("org_id","status","due_month");--> statement-breakpoint
CREATE INDEX "loan_recoveries_loan_idx" ON "loan_recoveries" USING btree ("loan_id","on_date");--> statement-breakpoint
CREATE UNIQUE INDEX "loan_recoveries_run_uq" ON "loan_recoveries" USING btree ("run_id","instalment_id","kind") WHERE "loan_recoveries"."run_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "loans_serial_uq" ON "loans" USING btree ("org_id","serial");--> statement-breakpoint
CREATE INDEX "loans_person_idx" ON "loans" USING btree ("person_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "pay_revisions_assignment_uq" ON "pay_revisions" USING btree ("assignment_id");--> statement-breakpoint
CREATE INDEX "pay_revisions_employment_idx" ON "pay_revisions" USING btree ("employment_id","effective_from");--> statement-breakpoint
CREATE INDEX "pay_revisions_letter_idx" ON "pay_revisions" USING btree ("letter_status");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "increment_cycles" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("increment_cycles"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("increment_cycles"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "increment_items" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("increment_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("increment_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "loan_changes" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("loan_changes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("loan_changes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "loan_instalments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("loan_instalments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("loan_instalments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "loan_recoveries" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("loan_recoveries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("loan_recoveries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "loans" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("loans"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("loans"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "pay_revisions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("pay_revisions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("pay_revisions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- WP-38 guards. Append to the generated 0035 migration after the CREATE statements.
CREATE FUNCTION pay_revisions_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.employment_id <> OLD.employment_id OR NEW.person_id <> OLD.person_id
     OR NEW.assignment_id <> OLD.assignment_id
     OR NEW.previous_assignment_id IS DISTINCT FROM OLD.previous_assignment_id
     OR NEW.effective_from <> OLD.effective_from OR NEW.band_state <> OLD.band_state
     OR NEW.exception_note IS DISTINCT FROM OLD.exception_note
     OR NEW.corrects_revision_id IS DISTINCT FROM OLD.corrects_revision_id
     OR NEW.increment_item_id IS DISTINCT FROM OLD.increment_item_id THEN
    RAISE EXCEPTION 'A pay revision is corrected by a new one, never edited' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER pay_revisions_guard_ck
  BEFORE UPDATE ON pay_revisions
  FOR EACH ROW EXECUTE FUNCTION pay_revisions_guard();
--> statement-breakpoint
-- A loan: terms are fixed once asked for; status moves forward only; the requester never disburses;
-- an approved loan has a schedule that adds up to the principal exactly.
CREATE FUNCTION loans_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  total numeric;
  n integer;
BEGIN
  IF NEW.person_id <> OLD.person_id OR NEW.employment_id <> OLD.employment_id
     OR NEW.principal_paise <> OLD.principal_paise OR NEW.instalment_count <> OLD.instalment_count
     OR NEW.start_month <> OLD.start_month OR NEW.kind <> OLD.kind OR NEW.serial <> OLD.serial THEN
    RAISE EXCEPTION 'The terms of a loan cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF NOT ((OLD.status = 'requested' AND NEW.status IN ('approved', 'rejected', 'withdrawn'))
         OR (OLD.status = 'approved' AND NEW.status IN ('disbursed', 'withdrawn'))
         OR (OLD.status = 'disbursed' AND NEW.status IN ('repaying', 'closed'))
         OR (OLD.status = 'repaying' AND NEW.status = 'closed')) THEN
      RAISE EXCEPTION 'A loan cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'approved' THEN
      SELECT COALESCE(SUM(amount_paise), 0), COUNT(*) INTO total, n FROM loan_instalments WHERE loan_id = NEW.id;
      IF total <> NEW.principal_paise OR n <> NEW.instalment_count THEN
        RAISE EXCEPTION 'The instalments of a loan must add up to its principal' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    IF NEW.status = 'disbursed' AND (NEW.disbursed_by IS NULL OR NEW.disbursed_by = OLD.created_by
         OR NEW.disbursed_by = OLD.approved_by OR NEW.disbursed_by = NEW.approved_by
         OR COALESCE(OLD.approval_party_ids, '[]'::jsonb) ? NEW.disbursed_by::text
         OR EXISTS (SELECT 1 FROM people p WHERE p.id = NEW.person_id AND p.user_id = NEW.disbursed_by)) THEN
      RAISE EXCEPTION 'The person who asked for a loan or approved it cannot pay it out' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'closed' AND NEW.close_reason IS NULL THEN
      RAISE EXCEPTION 'A closed loan says why' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loans_guard_ck
  BEFORE UPDATE ON loans
  FOR EACH ROW EXECUTE FUNCTION loans_guard();
--> statement-breakpoint
-- An instalment keeps its amount and place; a run's figures are set once and a locked run's
-- instalment is never changed (only a short one may be completed by later recoveries).
CREATE FUNCTION loan_instalments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.loan_id <> OLD.loan_id OR NEW.no <> OLD.no OR NEW.amount_paise <> OLD.amount_paise THEN
    RAISE EXCEPTION 'An instalment keeps its amount and number' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('recovered', 'cancelled') THEN
    RAISE EXCEPTION 'A settled instalment cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'short' AND (NEW.due_month <> OLD.due_month OR NEW.run_id IS DISTINCT FROM OLD.run_id) THEN
    RAISE EXCEPTION 'An instalment taken by a locked run keeps its month and run' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.recovered_paise + NEW.carried_paise > NEW.amount_paise THEN
    RAISE EXCEPTION 'An instalment cannot be recovered beyond its amount' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loan_instalments_guard_ck
  BEFORE UPDATE ON loan_instalments
  FOR EACH ROW EXECUTE FUNCTION loan_instalments_guard();
--> statement-breakpoint
CREATE FUNCTION loan_recoveries_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER loan_recoveries_no_change
  BEFORE UPDATE OR DELETE ON loan_recoveries
  FOR EACH ROW EXECUTE FUNCTION loan_recoveries_append_only();
--> statement-breakpoint
CREATE TRIGGER loan_recoveries_no_truncate
  BEFORE TRUNCATE ON loan_recoveries
  FOR EACH STATEMENT EXECUTE FUNCTION loan_recoveries_append_only();
--> statement-breakpoint
CREATE FUNCTION loan_changes_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.loan_id <> OLD.loan_id OR NEW.kind <> OLD.kind OR NEW.months IS DISTINCT FROM OLD.months
     OR NEW.reason <> OLD.reason OR NEW.asked_paise IS DISTINCT FROM OLD.asked_paise THEN
    RAISE EXCEPTION 'A requested change to a loan cannot be edited' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'pending' AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'A decided change cannot be decided again' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loan_changes_guard_ck
  BEFORE UPDATE ON loan_changes
  FOR EACH ROW EXECUTE FUNCTION loan_changes_guard();
--> statement-breakpoint
CREATE FUNCTION increment_items_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.cycle_id <> OLD.cycle_id OR NEW.employment_id <> OLD.employment_id OR NEW.person_id <> OLD.person_id
     OR NEW.basis_points <> OLD.basis_points OR NEW.proposed_annual_enc <> OLD.proposed_annual_enc
     OR NEW.increase_enc <> OLD.increase_enc OR NEW.base_annual_enc <> OLD.base_annual_enc OR NEW.out_of_band <> OLD.out_of_band
     OR NEW.exception_note IS DISTINCT FROM OLD.exception_note THEN
    RAISE EXCEPTION 'A proposed increment is replaced by a new one, never edited' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'pending' AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'A decided increment cannot be decided again' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER increment_items_guard_ck
  BEFORE UPDATE ON increment_items
  FOR EACH ROW EXECUTE FUNCTION increment_items_guard();
--> statement-breakpoint
CREATE FUNCTION increment_cycles_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'A closed increment cycle cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.effective_from <> OLD.effective_from AND EXISTS (SELECT 1 FROM increment_items WHERE cycle_id = OLD.id) THEN
    RAISE EXCEPTION 'The date of a cycle with proposals cannot move' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER increment_cycles_guard_ck
  BEFORE UPDATE ON increment_cycles
  FOR EACH ROW EXECUTE FUNCTION increment_cycles_guard();
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON pay_revisions, loans, loan_instalments, loan_changes, increment_cycles, increment_items FROM solarhr_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON loan_recoveries FROM solarhr_app;
