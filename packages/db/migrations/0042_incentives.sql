CREATE TABLE "incentive_cycle_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"action" text NOT NULL,
	"from_status" text,
	"to_status" text,
	"actor_user_id" uuid,
	"note" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "incentive_cycle_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "incentive_cycle_inputs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"input_id" uuid NOT NULL,
	"late" boolean DEFAULT false NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "incentive_cycle_inputs_uq" UNIQUE("cycle_id","input_id")
);
--> statement-breakpoint
ALTER TABLE "incentive_cycle_inputs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "incentive_cycles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"scheme_id" uuid NOT NULL,
	"serial" text NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"days" integer NOT NULL,
	"natural_days" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"route" text DEFAULT 'next_regular' NOT NULL,
	"version_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"terms" jsonb,
	"inputs_digest" text,
	"compute_count" integer DEFAULT 0 NOT NULL,
	"prepared_by" uuid,
	"computed_at" timestamp with time zone,
	"verified_by" uuid,
	"verified_at" timestamp with time zone,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"paid_on" date,
	"sent_back_reason" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "incentive_cycles_period_uq" UNIQUE("org_id","scheme_id","period_from"),
	CONSTRAINT "incentive_cycles_serial_uq" UNIQUE("org_id","serial"),
	CONSTRAINT "incentive_cycles_status_ck" CHECK ("incentive_cycles"."status" in ('draft', 'computed', 'verified', 'approved', 'paid', 'cancelled')),
	CONSTRAINT "incentive_cycles_route_ck" CHECK ("incentive_cycles"."route" in ('next_regular', 'off_cycle')),
	CONSTRAINT "incentive_cycles_period_ck" CHECK ("incentive_cycles"."period_to" >= "incentive_cycles"."period_from" and "incentive_cycles"."days" > 0)
);
--> statement-breakpoint
ALTER TABLE "incentive_cycles" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "incentive_inputs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"scheme_id" uuid NOT NULL,
	"measure_key" text NOT NULL,
	"person_id" uuid,
	"department_id" uuid,
	"ref" text DEFAULT '' NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"occurred_on" date NOT NULL,
	"value_milli" bigint NOT NULL,
	"shares" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evidence" text NOT NULL,
	"source" text DEFAULT 'entry' NOT NULL,
	"dedupe_key" text NOT NULL,
	"entered_by" uuid NOT NULL,
	"entered_on" date NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "incentive_inputs_source_ck" CHECK ("incentive_inputs"."source" in ('entry', 'upload')),
	CONSTRAINT "incentive_inputs_period_ck" CHECK ("incentive_inputs"."period_to" >= "incentive_inputs"."period_from"),
	CONSTRAINT "incentive_inputs_value_ck" CHECK ("incentive_inputs"."value_milli" >= 0),
	CONSTRAINT "incentive_inputs_evidence_ck" CHECK (length(btrim("incentive_inputs"."evidence")) > 0),
	CONSTRAINT "incentive_inputs_target_ck" CHECK ("incentive_inputs"."person_id" is not null or "incentive_inputs"."department_id" is not null or jsonb_array_length("incentive_inputs"."shares") > 0)
);
--> statement-breakpoint
ALTER TABLE "incentive_inputs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "incentive_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" text DEFAULT 'earning' NOT NULL,
	"adjusts_cycle_id" uuid,
	"legal_entity_id" uuid,
	"amount_paise" bigint NOT NULL,
	"raw_paise" bigint DEFAULT 0 NOT NULL,
	"steps" jsonb NOT NULL,
	"facts" jsonb,
	"paid_run_id" uuid,
	"paid_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "incentive_lines_kind_ck" CHECK ("incentive_lines"."kind" in ('earning', 'adjustment', 'clawback')),
	CONSTRAINT "incentive_lines_amount_ck" CHECK ("incentive_lines"."amount_paise" >= 0)
);
--> statement-breakpoint
ALTER TABLE "incentive_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "incentive_schemes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"pack_key" text NOT NULL,
	"description" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "incentive_schemes_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "incentive_schemes_pack_uq" UNIQUE("org_id","pack_key"),
	CONSTRAINT "incentive_schemes_kind_ck" CHECK ("incentive_schemes"."kind" in ('target', 'slab', 'deal', 'milestone', 'referral', 'retention'))
);
--> statement-breakpoint
ALTER TABLE "incentive_schemes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "incentive_statements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"document_id" uuid,
	"made_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "incentive_statements_uq" UNIQUE("cycle_id","person_id"),
	CONSTRAINT "incentive_statements_status_ck" CHECK ("incentive_statements"."status" in ('queued', 'waiting_for_template', 'ready', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "incentive_statements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "incentive_cycle_events" ADD CONSTRAINT "incentive_cycle_events_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_cycle_events" ADD CONSTRAINT "incentive_cycle_events_cycle_id_incentive_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."incentive_cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_cycle_inputs" ADD CONSTRAINT "incentive_cycle_inputs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_cycle_inputs" ADD CONSTRAINT "incentive_cycle_inputs_cycle_id_incentive_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."incentive_cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_cycle_inputs" ADD CONSTRAINT "incentive_cycle_inputs_input_id_incentive_inputs_id_fk" FOREIGN KEY ("input_id") REFERENCES "public"."incentive_inputs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_cycles" ADD CONSTRAINT "incentive_cycles_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_cycles" ADD CONSTRAINT "incentive_cycles_scheme_id_incentive_schemes_id_fk" FOREIGN KEY ("scheme_id") REFERENCES "public"."incentive_schemes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_inputs" ADD CONSTRAINT "incentive_inputs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_inputs" ADD CONSTRAINT "incentive_inputs_scheme_id_incentive_schemes_id_fk" FOREIGN KEY ("scheme_id") REFERENCES "public"."incentive_schemes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_inputs" ADD CONSTRAINT "incentive_inputs_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_inputs" ADD CONSTRAINT "incentive_inputs_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_lines" ADD CONSTRAINT "incentive_lines_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_lines" ADD CONSTRAINT "incentive_lines_cycle_id_incentive_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."incentive_cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_lines" ADD CONSTRAINT "incentive_lines_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_lines" ADD CONSTRAINT "incentive_lines_adjusts_cycle_id_incentive_cycles_id_fk" FOREIGN KEY ("adjusts_cycle_id") REFERENCES "public"."incentive_cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_schemes" ADD CONSTRAINT "incentive_schemes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_statements" ADD CONSTRAINT "incentive_statements_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_statements" ADD CONSTRAINT "incentive_statements_cycle_id_incentive_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."incentive_cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_statements" ADD CONSTRAINT "incentive_statements_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "incentive_cycle_events_idx" ON "incentive_cycle_events" USING btree ("org_id","cycle_id","at");--> statement-breakpoint
CREATE INDEX "incentive_cycle_inputs_input_idx" ON "incentive_cycle_inputs" USING btree ("org_id","input_id");--> statement-breakpoint
CREATE INDEX "incentive_cycles_status_idx" ON "incentive_cycles" USING btree ("org_id","status","period_to");--> statement-breakpoint
CREATE UNIQUE INDEX "incentive_inputs_dedupe_uq" ON "incentive_inputs" USING btree ("org_id","scheme_id","dedupe_key") WHERE "incentive_inputs"."voided_at" is null;--> statement-breakpoint
CREATE INDEX "incentive_inputs_scheme_idx" ON "incentive_inputs" USING btree ("org_id","scheme_id","period_to");--> statement-breakpoint
CREATE INDEX "incentive_inputs_person_idx" ON "incentive_inputs" USING btree ("org_id","person_id");--> statement-breakpoint
CREATE INDEX "incentive_lines_cycle_idx" ON "incentive_lines" USING btree ("org_id","cycle_id");--> statement-breakpoint
CREATE INDEX "incentive_lines_person_idx" ON "incentive_lines" USING btree ("org_id","person_id","paid_on");--> statement-breakpoint
CREATE INDEX "incentive_statements_status_idx" ON "incentive_statements" USING btree ("org_id","status");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "incentive_cycle_events" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("incentive_cycle_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("incentive_cycle_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "incentive_cycle_inputs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("incentive_cycle_inputs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("incentive_cycle_inputs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "incentive_cycles" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("incentive_cycles"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("incentive_cycles"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "incentive_inputs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("incentive_inputs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("incentive_inputs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "incentive_lines" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("incentive_lines"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("incentive_lines"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "incentive_schemes" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("incentive_schemes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("incentive_schemes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "incentive_statements" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("incentive_statements"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("incentive_statements"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- Guards (WP-44). A cycle moves forward only (or back to draft), the person who computed it, the one who
-- verified it and the one who approved it are three people, and a paid cycle is never changed. Lines and
-- the inputs snapshot change only while the cycle is a draft or computed (a paid line is only marked paid);
-- an input is never edited, only voided; nobody enters an input that pays themselves; nothing is deleted.
CREATE FUNCTION incentive_cycles_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  allowed boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'An incentive cycle is never removed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'A cycle starts as a draft' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.scheme_id <> OLD.scheme_id OR NEW.period_from <> OLD.period_from
     OR NEW.period_to <> OLD.period_to OR NEW.serial <> OLD.serial THEN
    RAISE EXCEPTION 'A cycle keeps its scheme and period' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('paid', 'cancelled') THEN
    RAISE EXCEPTION 'A closed cycle cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status THEN
    allowed := CASE OLD.status
      WHEN 'draft' THEN NEW.status IN ('computed', 'cancelled')
      WHEN 'computed' THEN NEW.status IN ('verified', 'draft')
      WHEN 'verified' THEN NEW.status IN ('approved', 'draft')
      WHEN 'approved' THEN NEW.status IN ('paid', 'draft')
      ELSE false
    END;
    IF NOT allowed THEN
      RAISE EXCEPTION 'A cycle cannot move from % to %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD.status IN ('verified', 'approved')
        AND (NEW.terms IS DISTINCT FROM OLD.terms OR NEW.inputs_digest IS DISTINCT FROM OLD.inputs_digest
             OR NEW.version_ids IS DISTINCT FROM OLD.version_ids OR NEW.route <> OLD.route) THEN
    RAISE EXCEPTION 'A verified cycle keeps its terms and inputs' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'verified' AND (NEW.verified_by IS NULL OR NEW.verified_by = NEW.prepared_by) THEN
    RAISE EXCEPTION 'The verifier is not the person who computed the cycle' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'approved' AND (NEW.approved_by IS NULL OR NEW.approved_by = NEW.prepared_by
     OR NEW.approved_by = NEW.verified_by) THEN
    RAISE EXCEPTION 'The approver is neither the person who computed nor the one who verified' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'draft' AND OLD.status = 'approved'
     AND EXISTS (SELECT 1 FROM incentive_lines WHERE cycle_id = NEW.id AND paid_run_id IS NOT NULL) THEN
    RAISE EXCEPTION 'A cycle with a line already paid cannot be reopened' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'paid' AND EXISTS (
       SELECT 1 FROM incentive_lines WHERE cycle_id = NEW.id AND paid_run_id IS NULL AND amount_paise > 0) THEN
    RAISE EXCEPTION 'A cycle is paid only when every line is paid' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'paid' AND NEW.paid_on IS NULL THEN
    RAISE EXCEPTION 'A paid cycle has its date' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER incentive_cycles_guard_ck
  BEFORE INSERT OR UPDATE OR DELETE ON incentive_cycles
  FOR EACH ROW EXECUTE FUNCTION incentive_cycles_guard();
--> statement-breakpoint
CREATE FUNCTION incentive_lines_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  cycle_status text;
BEGIN
  SELECT status INTO cycle_status FROM incentive_cycles WHERE id = COALESCE(NEW.cycle_id, OLD.cycle_id);
  IF TG_OP = 'UPDATE' THEN
    IF OLD.paid_run_id IS NOT NULL THEN
      RAISE EXCEPTION 'A paid line cannot be changed' USING ERRCODE = 'check_violation';
    END IF;
    IF cycle_status NOT IN ('draft', 'computed') THEN
      IF cycle_status <> 'approved' OR NEW.cycle_id <> OLD.cycle_id OR NEW.person_id <> OLD.person_id
         OR NEW.kind <> OLD.kind OR NEW.amount_paise <> OLD.amount_paise OR NEW.raw_paise <> OLD.raw_paise
         OR NEW.steps IS DISTINCT FROM OLD.steps THEN
        RAISE EXCEPTION 'The lines of a cycle in status % cannot be changed', cycle_status
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF cycle_status NOT IN ('draft', 'computed') THEN
    RAISE EXCEPTION 'The lines of a cycle in status % cannot be added or removed', cycle_status
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER incentive_lines_guard_ck
  BEFORE INSERT OR UPDATE OR DELETE ON incentive_lines
  FOR EACH ROW EXECUTE FUNCTION incentive_lines_guard();
--> statement-breakpoint
CREATE FUNCTION incentive_cycle_inputs_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  cycle_status text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'The inputs a cycle used are never changed' USING ERRCODE = 'check_violation';
  END IF;
  SELECT status INTO cycle_status FROM incentive_cycles WHERE id = COALESCE(NEW.cycle_id, OLD.cycle_id);
  IF cycle_status NOT IN ('draft', 'computed') THEN
    RAISE EXCEPTION 'The inputs of a cycle in status % cannot be changed', cycle_status
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER incentive_cycle_inputs_guard_ck
  BEFORE INSERT OR UPDATE OR DELETE ON incentive_cycle_inputs
  FOR EACH ROW EXECUTE FUNCTION incentive_cycle_inputs_guard();
--> statement-breakpoint
CREATE FUNCTION incentive_inputs_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'An input is never removed, only voided' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF EXISTS (
      SELECT 1 FROM people p
      WHERE p.user_id = NEW.entered_by
        AND (p.id = NEW.person_id OR p.id IN (
          SELECT (e->>'personId')::uuid FROM jsonb_array_elements(NEW.shares) e))
    ) THEN
      RAISE EXCEPTION 'Nobody enters an input that pays themselves' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'A voided input stays voided' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.scheme_id <> OLD.scheme_id OR NEW.measure_key <> OLD.measure_key
     OR NEW.person_id IS DISTINCT FROM OLD.person_id OR NEW.department_id IS DISTINCT FROM OLD.department_id
     OR NEW.ref <> OLD.ref OR NEW.period_from <> OLD.period_from OR NEW.period_to <> OLD.period_to
     OR NEW.occurred_on <> OLD.occurred_on OR NEW.value_milli <> OLD.value_milli
     OR NEW.shares IS DISTINCT FROM OLD.shares OR NEW.evidence <> OLD.evidence
     OR NEW.dedupe_key <> OLD.dedupe_key OR NEW.entered_by <> OLD.entered_by THEN
    RAISE EXCEPTION 'An input is never edited: void it and enter it again' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER incentive_inputs_guard_ck
  BEFORE INSERT OR UPDATE OR DELETE ON incentive_inputs
  FOR EACH ROW EXECUTE FUNCTION incentive_inputs_guard();
--> statement-breakpoint
-- Nothing of incentives is hard-deleted by the application (lines and the inputs snapshot go only while a cycle is open, by the guards above).
REVOKE DELETE, TRUNCATE ON incentive_cycles, incentive_inputs, incentive_schemes, incentive_statements FROM solarhr_app;
--> statement-breakpoint
REVOKE TRUNCATE ON incentive_lines, incentive_cycle_inputs FROM solarhr_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON incentive_cycle_events FROM solarhr_app;
