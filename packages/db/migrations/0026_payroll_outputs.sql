CREATE TABLE "payroll_bank_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"layout_id" uuid NOT NULL,
	"layout_snapshot" jsonb NOT NULL,
	"debit_account_id" uuid NOT NULL,
	"batch_no" integer NOT NULL,
	"part" integer DEFAULT 1 NOT NULL,
	"kind" text DEFAULT 'original' NOT NULL,
	"status" text DEFAULT 'generated' NOT NULL,
	"person_count" integer NOT NULL,
	"total_enc" text NOT NULL,
	"control_hash" text NOT NULL,
	"file_sha256" text NOT NULL,
	"document_id" uuid NOT NULL,
	"value_date" date NOT NULL,
	"made_by" uuid NOT NULL,
	"made_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_by" uuid,
	"released_at" timestamp with time zone,
	"void_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_bank_files_batch_uq" UNIQUE("run_id","batch_no","part"),
	CONSTRAINT "payroll_bank_files_status_ck" CHECK ("payroll_bank_files"."status" in ('generated', 'released', 'void')),
	CONSTRAINT "payroll_bank_files_kind_ck" CHECK ("payroll_bank_files"."kind" in ('original', 'reissue')),
	CONSTRAINT "payroll_bank_files_release_ck" CHECK ("payroll_bank_files"."status" <> 'released' or ("payroll_bank_files"."released_by" is not null and "payroll_bank_files"."released_by" <> "payroll_bank_files"."made_by"))
);
--> statement-breakpoint
ALTER TABLE "payroll_bank_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_bank_layouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"definition" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_bank_layouts_key_uq" UNIQUE("org_id","key")
);
--> statement-breakpoint
ALTER TABLE "payroll_bank_layouts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_ledger_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"label" text,
	"ledger_name" text NOT NULL,
	"split_department" boolean DEFAULT false NOT NULL,
	"split_cost_centre" boolean DEFAULT false NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_ledger_mappings_uq" UNIQUE("org_id","key","effective_from"),
	CONSTRAINT "payroll_ledger_mappings_dates_ck" CHECK ("payroll_ledger_mappings"."effective_to" is null or "payroll_ledger_mappings"."effective_to" >= "payroll_ledger_mappings"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "payroll_ledger_mappings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_output_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"document_id" uuid NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_output_files_kind_ck" CHECK ("payroll_output_files"."kind" in ('register_xlsx', 'register_pdf', 'journal_xlsx', 'journal_tally'))
);
--> statement-breakpoint
ALTER TABLE "payroll_output_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_output_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"cost_min_group" integer NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_output_settings_org_uq" UNIQUE("org_id"),
	CONSTRAINT "payroll_output_settings_min_ck" CHECK ("payroll_output_settings"."cost_min_group" between 1 and 50)
);
--> statement-breakpoint
ALTER TABLE "payroll_output_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_outputs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"error_code" text,
	"people_count" integer DEFAULT 0 NOT NULL,
	"generated_at" timestamp with time zone,
	"slips_pending" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_outputs_run_uq" UNIQUE("run_id"),
	CONSTRAINT "payroll_outputs_status_ck" CHECK ("payroll_outputs"."status" in ('queued', 'running', 'ready', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "payroll_outputs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_payment_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"event_date" date,
	"source" text NOT NULL,
	"actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_payment_events_source_ck" CHECK ("payroll_payment_events"."source" in ('system', 'manual', 'import'))
);
--> statement-breakpoint
ALTER TABLE "payroll_payment_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"bank_file_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"amount_enc" text NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'prepared' NOT NULL,
	"reason" text,
	"status_date" date,
	"bank_reference" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_payments_attempt_uq" UNIQUE("run_id","person_id","attempt"),
	CONSTRAINT "payroll_payments_status_ck" CHECK ("payroll_payments"."status" in ('prepared', 'sent', 'paid', 'failed', 'returned', 'void'))
);
--> statement-breakpoint
ALTER TABLE "payroll_payments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_payslips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"user_id" uuid,
	"legal_entity_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"locked_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"layout_version" integer NOT NULL,
	"data_enc" text NOT NULL,
	"document_id" uuid,
	"error_code" text,
	"ready_at" timestamp with time zone,
	"notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_payslips_uq" UNIQUE("run_id","person_id"),
	CONSTRAINT "payroll_payslips_status_ck" CHECK ("payroll_payslips"."status" in ('queued', 'ready', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "payroll_payslips" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_register_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"state" text NOT NULL,
	"mode" text NOT NULL,
	"department_id" uuid,
	"cost_centre_id" uuid,
	"grade_id" uuid,
	"legal_entity_id" uuid,
	"location_id" uuid,
	"row_enc" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_register_rows_uq" UNIQUE("run_id","person_id"),
	CONSTRAINT "payroll_register_rows_state_ck" CHECK ("payroll_register_rows"."state" in ('included', 'held'))
);
--> statement-breakpoint
ALTER TABLE "payroll_register_rows" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payroll_bank_files" ADD CONSTRAINT "payroll_bank_files_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_bank_files" ADD CONSTRAINT "payroll_bank_files_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_bank_files" ADD CONSTRAINT "payroll_bank_files_layout_id_payroll_bank_layouts_id_fk" FOREIGN KEY ("layout_id") REFERENCES "public"."payroll_bank_layouts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_bank_layouts" ADD CONSTRAINT "payroll_bank_layouts_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_ledger_mappings" ADD CONSTRAINT "payroll_ledger_mappings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_output_files" ADD CONSTRAINT "payroll_output_files_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_output_files" ADD CONSTRAINT "payroll_output_files_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_output_settings" ADD CONSTRAINT "payroll_output_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_outputs" ADD CONSTRAINT "payroll_outputs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_outputs" ADD CONSTRAINT "payroll_outputs_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payment_events" ADD CONSTRAINT "payroll_payment_events_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payment_events" ADD CONSTRAINT "payroll_payment_events_payment_id_payroll_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payroll_payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payments" ADD CONSTRAINT "payroll_payments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payments" ADD CONSTRAINT "payroll_payments_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payments" ADD CONSTRAINT "payroll_payments_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payments" ADD CONSTRAINT "payroll_payments_bank_file_id_payroll_bank_files_id_fk" FOREIGN KEY ("bank_file_id") REFERENCES "public"."payroll_bank_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payslips" ADD CONSTRAINT "payroll_payslips_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payslips" ADD CONSTRAINT "payroll_payslips_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payslips" ADD CONSTRAINT "payroll_payslips_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_register_rows" ADD CONSTRAINT "payroll_register_rows_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_register_rows" ADD CONSTRAINT "payroll_register_rows_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_register_rows" ADD CONSTRAINT "payroll_register_rows_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payroll_bank_files_run_idx" ON "payroll_bank_files" USING btree ("org_id","run_id");--> statement-breakpoint
CREATE INDEX "payroll_ledger_mappings_key_idx" ON "payroll_ledger_mappings" USING btree ("org_id","key","effective_from");--> statement-breakpoint
CREATE INDEX "payroll_output_files_run_idx" ON "payroll_output_files" USING btree ("org_id","run_id","kind");--> statement-breakpoint
CREATE INDEX "payroll_outputs_status_idx" ON "payroll_outputs" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "payroll_payment_events_idx" ON "payroll_payment_events" USING btree ("org_id","payment_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_payments_ref_uq" ON "payroll_payments" USING btree ("org_id","reference");--> statement-breakpoint
CREATE INDEX "payroll_payments_file_idx" ON "payroll_payments" USING btree ("org_id","bank_file_id");--> statement-breakpoint
CREATE INDEX "payroll_payslips_user_idx" ON "payroll_payslips" USING btree ("org_id","user_id","period_from");--> statement-breakpoint
CREATE INDEX "payroll_payslips_status_idx" ON "payroll_payslips" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "payroll_register_rows_run_idx" ON "payroll_register_rows" USING btree ("org_id","run_id");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_bank_files" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_bank_files"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_bank_files"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_bank_layouts" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_bank_layouts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_bank_layouts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_ledger_mappings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_ledger_mappings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_ledger_mappings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_output_files" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_output_files"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_output_files"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_output_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_output_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_output_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_outputs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_outputs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_outputs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_payment_events" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_payment_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_payment_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_payments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_payments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_payments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_payslips" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_payslips"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_payslips"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_register_rows" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_register_rows"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_register_rows"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- Guards (WP-34). Output figures are written once; the people and amounts of a locked run never change.
CREATE FUNCTION payroll_outputs_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER payroll_register_rows_no_change
  BEFORE UPDATE OR DELETE ON payroll_register_rows
  FOR EACH ROW EXECUTE FUNCTION payroll_outputs_append_only();
--> statement-breakpoint
CREATE TRIGGER payroll_output_files_no_change
  BEFORE UPDATE OR DELETE ON payroll_output_files
  FOR EACH ROW EXECUTE FUNCTION payroll_outputs_append_only();
--> statement-breakpoint
CREATE TRIGGER payroll_payment_events_no_change
  BEFORE UPDATE OR DELETE ON payroll_payment_events
  FOR EACH ROW EXECUTE FUNCTION payroll_outputs_append_only();
--> statement-breakpoint
CREATE TRIGGER payroll_register_rows_no_truncate
  BEFORE TRUNCATE ON payroll_register_rows
  FOR EACH STATEMENT EXECUTE FUNCTION payroll_outputs_append_only();
--> statement-breakpoint
CREATE TRIGGER payroll_payment_events_no_truncate
  BEFORE TRUNCATE ON payroll_payment_events
  FOR EACH STATEMENT EXECUTE FUNCTION payroll_outputs_append_only();
--> statement-breakpoint
-- Outputs exist only for a locked or paid run.
CREATE FUNCTION payroll_outputs_run_locked() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_status text;
BEGIN
  SELECT status INTO current_status FROM payroll_runs WHERE id = NEW.run_id;
  IF current_status IS NULL OR current_status NOT IN ('locked', 'paid') THEN
    RAISE EXCEPTION 'payroll run % is not locked: no outputs can be made for it', NEW.run_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payroll_register_rows_locked_ck
  BEFORE INSERT ON payroll_register_rows
  FOR EACH ROW EXECUTE FUNCTION payroll_outputs_run_locked();
--> statement-breakpoint
CREATE TRIGGER payroll_payslips_locked_ck
  BEFORE INSERT ON payroll_payslips
  FOR EACH ROW EXECUTE FUNCTION payroll_outputs_run_locked();
--> statement-breakpoint
CREATE TRIGGER payroll_bank_files_locked_ck
  BEFORE INSERT ON payroll_bank_files
  FOR EACH ROW EXECUTE FUNCTION payroll_outputs_run_locked();
--> statement-breakpoint
CREATE TRIGGER payroll_output_files_locked_ck
  BEFORE INSERT ON payroll_output_files
  FOR EACH ROW EXECUTE FUNCTION payroll_outputs_run_locked();
--> statement-breakpoint
-- A payslip's figures never change; only its file, state and notice stamps do.
CREATE FUNCTION payroll_payslips_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payslips are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.org_id, NEW.run_id, NEW.person_id, NEW.legal_entity_id, NEW.kind, NEW.period_from,
      NEW.period_to, NEW.locked_at, NEW.data_enc)
     IS DISTINCT FROM
     (OLD.org_id, OLD.run_id, OLD.person_id, OLD.legal_entity_id, OLD.kind, OLD.period_from,
      OLD.period_to, OLD.locked_at, OLD.data_enc) THEN
    RAISE EXCEPTION 'the figures of a payslip cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payroll_payslips_guard_ck
  BEFORE UPDATE OR DELETE ON payroll_payslips
  FOR EACH ROW EXECUTE FUNCTION payroll_payslips_guard();
--> statement-breakpoint
-- A bank file is released by someone else, once, and never edited.
CREATE FUNCTION payroll_bank_files_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'bank files are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.org_id, NEW.run_id, NEW.layout_id, NEW.layout_snapshot, NEW.debit_account_id, NEW.batch_no,
      NEW.part, NEW.kind, NEW.person_count, NEW.total_enc, NEW.control_hash, NEW.file_sha256,
      NEW.document_id, NEW.value_date, NEW.made_by, NEW.made_at)
     IS DISTINCT FROM
     (OLD.org_id, OLD.run_id, OLD.layout_id, OLD.layout_snapshot, OLD.debit_account_id, OLD.batch_no,
      OLD.part, OLD.kind, OLD.person_count, OLD.total_enc, OLD.control_hash, OLD.file_sha256,
      OLD.document_id, OLD.value_date, OLD.made_by, OLD.made_at) THEN
    RAISE EXCEPTION 'a bank file cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (OLD.status = 'generated' AND NEW.status IN ('released', 'void')) THEN
    RAISE EXCEPTION 'a bank file cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payroll_bank_files_guard_ck
  BEFORE UPDATE OR DELETE ON payroll_bank_files
  FOR EACH ROW EXECUTE FUNCTION payroll_bank_files_guard();
--> statement-breakpoint
-- A payment's file, person, reference and amount are fixed; its status moves as the bank answers.
CREATE FUNCTION payroll_payments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payments are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.org_id, NEW.run_id, NEW.person_id, NEW.bank_file_id, NEW.reference, NEW.amount_enc,
      NEW.bank_account_id, NEW.attempt)
     IS DISTINCT FROM
     (OLD.org_id, OLD.run_id, OLD.person_id, OLD.bank_file_id, OLD.reference, OLD.amount_enc,
      OLD.bank_account_id, OLD.attempt) THEN
    RAISE EXCEPTION 'a payment cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'prepared' AND NEW.status IN ('sent', 'void'))
    OR (OLD.status IN ('sent', 'paid', 'failed', 'returned') AND NEW.status IN ('sent', 'paid', 'failed', 'returned'))
  ) THEN
    RAISE EXCEPTION 'a payment cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payroll_payments_guard_ck
  BEFORE UPDATE OR DELETE ON payroll_payments
  FOR EACH ROW EXECUTE FUNCTION payroll_payments_guard();
--> statement-breakpoint
-- A ledger mapping row is closed, never edited or removed.
CREATE FUNCTION payroll_ledger_mappings_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ledger mappings are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.org_id, NEW.key, NEW.ledger_name, NEW.split_department, NEW.split_cost_centre, NEW.effective_from)
     IS DISTINCT FROM
     (OLD.org_id, OLD.key, OLD.ledger_name, OLD.split_department, OLD.split_cost_centre, OLD.effective_from) THEN
    RAISE EXCEPTION 'a ledger mapping cannot be edited: add a new one from a date' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payroll_ledger_mappings_guard_ck
  BEFORE UPDATE OR DELETE ON payroll_ledger_mappings
  FOR EACH ROW EXECUTE FUNCTION payroll_ledger_mappings_guard();
--> statement-breakpoint
-- Nothing of the outputs is hard-deleted by the application.
REVOKE UPDATE, DELETE, TRUNCATE ON payroll_register_rows, payroll_output_files, payroll_payment_events FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON payroll_outputs, payroll_payslips, payroll_bank_layouts, payroll_bank_files, payroll_payments, payroll_ledger_mappings, payroll_output_settings FROM solarhr_app;
