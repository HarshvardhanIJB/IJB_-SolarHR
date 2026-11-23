CREATE TABLE "payroll_adjustment_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"kind" text NOT NULL,
	"category" text,
	"taxable" boolean DEFAULT true NOT NULL,
	"recovery_type" text,
	"cooperative" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_adjustment_types_key_uq" UNIQUE("org_id","key"),
	CONSTRAINT "payroll_at_kind_ck" CHECK ("payroll_adjustment_types"."kind" in ('earning', 'deduction', 'recovery')),
	CONSTRAINT "payroll_at_shape_ck" CHECK (("payroll_adjustment_types"."kind" = 'earning' and "payroll_adjustment_types"."category" is not null) or ("payroll_adjustment_types"."kind" <> 'earning' and "payroll_adjustment_types"."recovery_type" is not null))
);
--> statement-breakpoint
ALTER TABLE "payroll_adjustment_types" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_adjustments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"type_id" uuid NOT NULL,
	"amount_enc" text NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_adj_status_ck" CHECK ("payroll_adjustments"."status" in ('pending', 'approved', 'rejected', 'withdrawn', 'sent_back')),
	CONSTRAINT "payroll_adj_reason_ck" CHECK (length(btrim("payroll_adjustments"."reason")) >= 5)
);
--> statement-breakpoint
ALTER TABLE "payroll_adjustments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_at" timestamp with time zone,
	"released_in_run_id" uuid,
	"released_at" timestamp with time zone,
	"released_by" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_holds_status_ck" CHECK ("payroll_holds"."status" in ('pending', 'approved', 'rejected', 'withdrawn', 'sent_back', 'released')),
	CONSTRAINT "payroll_holds_reason_ck" CHECK (length(btrim("payroll_holds"."reason")) >= 5)
);
--> statement-breakpoint
ALTER TABLE "payroll_holds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_pay_group_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"pay_group_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"narrowing" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"pay_period" text DEFAULT 'monthly' NOT NULL,
	"pay_date_kind" text NOT NULL,
	"pay_date_value" integer,
	"attendance_rule" text NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_pgv_period_ck" CHECK ("payroll_pay_group_versions"."pay_period" = 'monthly'),
	CONSTRAINT "payroll_pgv_pay_date_kind_ck" CHECK ("payroll_pay_group_versions"."pay_date_kind" in ('last_day', 'day_of_month', 'days_after_end')),
	CONSTRAINT "payroll_pgv_pay_date_value_ck" CHECK (("payroll_pay_group_versions"."pay_date_kind" = 'last_day' and "payroll_pay_group_versions"."pay_date_value" is null)
          or ("payroll_pay_group_versions"."pay_date_kind" = 'day_of_month' and "payroll_pay_group_versions"."pay_date_value" between 1 and 28)
          or ("payroll_pay_group_versions"."pay_date_kind" = 'days_after_end' and "payroll_pay_group_versions"."pay_date_value" between 0 and 60)),
	CONSTRAINT "payroll_pgv_attendance_rule_ck" CHECK ("payroll_pay_group_versions"."attendance_rule" in ('period_ending_in_month', 'period_starting_in_month')),
	CONSTRAINT "payroll_pgv_dates_ck" CHECK ("payroll_pay_group_versions"."effective_to" is null or "payroll_pay_group_versions"."effective_to" >= "payroll_pay_group_versions"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "payroll_pay_group_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_pay_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_pay_groups_code_uq" UNIQUE("org_id","code")
);
--> statement-breakpoint
ALTER TABLE "payroll_pay_groups" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_run_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"action" text NOT NULL,
	"from_status" text,
	"to_status" text,
	"actor_id" uuid,
	"comment" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "payroll_run_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_run_people" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"state" text DEFAULT 'included' NOT NULL,
	"reason" text,
	"mode" text DEFAULT 'full' NOT NULL,
	"releases_row_id" uuid,
	"input_enc" text,
	"result_enc" text,
	"extras_enc" text,
	"pin_version_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"result_status" text,
	"issue_codes" text[] DEFAULT '{}'::text[] NOT NULL,
	"computed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_run_people_uq" UNIQUE("run_id","person_id"),
	CONSTRAINT "payroll_rp_state_ck" CHECK ("payroll_run_people"."state" in ('included', 'excluded', 'held')),
	CONSTRAINT "payroll_rp_mode_ck" CHECK ("payroll_run_people"."mode" in ('full', 'one_off', 'release')),
	CONSTRAINT "payroll_rp_reason_ck" CHECK ("payroll_run_people"."state" = 'included' or ("payroll_run_people"."reason" is not null and length(btrim("payroll_run_people"."reason")) >= 5))
);
--> statement-breakpoint
ALTER TABLE "payroll_run_people" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"pay_group_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"kind" text DEFAULT 'regular' NOT NULL,
	"label" text,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"pay_date" date NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"attendance_period_id" uuid,
	"snapshot_version" integer,
	"compute_state" text DEFAULT 'idle' NOT NULL,
	"compute_done" integer DEFAULT 0 NOT NULL,
	"compute_total" integer DEFAULT 0 NOT NULL,
	"computed_at" timestamp with time zone,
	"computed_by" uuid,
	"compute_error" text,
	"fingerprint" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"totals_enc" text,
	"person_count" integer DEFAULT 0 NOT NULL,
	"sent_by" uuid,
	"sent_at" timestamp with time zone,
	"verified_by" uuid,
	"verified_at" timestamp with time zone,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"locked_by" uuid,
	"locked_at" timestamp with time zone,
	"locked_digest" text,
	"paid_by" uuid,
	"paid_on" date,
	"paid_at" timestamp with time zone,
	"bank_reference" text,
	"sent_back_comment" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_runs_kind_ck" CHECK ("payroll_runs"."kind" in ('regular', 'supplementary', 'off_cycle')),
	CONSTRAINT "payroll_runs_status_ck" CHECK ("payroll_runs"."status" in ('draft', 'verifying', 'approving', 'approved', 'locked', 'paid', 'cancelled')),
	CONSTRAINT "payroll_runs_compute_ck" CHECK ("payroll_runs"."compute_state" in ('idle', 'queued', 'running', 'done', 'failed')),
	CONSTRAINT "payroll_runs_dates_ck" CHECK ("payroll_runs"."period_to" >= "payroll_runs"."period_from"),
	CONSTRAINT "payroll_runs_paid_ck" CHECK ("payroll_runs"."status" <> 'paid' or ("payroll_runs"."paid_by" is not null and "payroll_runs"."paid_on" is not null))
);
--> statement-breakpoint
ALTER TABLE "payroll_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payroll_variance_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"reviewed_by" uuid NOT NULL,
	"note" text,
	"reviewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_variance_reviews_uq" UNIQUE("run_id","person_id")
);
--> statement-breakpoint
ALTER TABLE "payroll_variance_reviews" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payroll_adjustment_types" ADD CONSTRAINT "payroll_adjustment_types_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_adjustments" ADD CONSTRAINT "payroll_adjustments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_adjustments" ADD CONSTRAINT "payroll_adjustments_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_adjustments" ADD CONSTRAINT "payroll_adjustments_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_adjustments" ADD CONSTRAINT "payroll_adjustments_type_id_payroll_adjustment_types_id_fk" FOREIGN KEY ("type_id") REFERENCES "public"."payroll_adjustment_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_holds" ADD CONSTRAINT "payroll_holds_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_holds" ADD CONSTRAINT "payroll_holds_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_holds" ADD CONSTRAINT "payroll_holds_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_pay_group_versions" ADD CONSTRAINT "payroll_pay_group_versions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_pay_group_versions" ADD CONSTRAINT "payroll_pay_group_versions_pay_group_id_payroll_pay_groups_id_fk" FOREIGN KEY ("pay_group_id") REFERENCES "public"."payroll_pay_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_pay_groups" ADD CONSTRAINT "payroll_pay_groups_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_pay_groups" ADD CONSTRAINT "payroll_pay_groups_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_run_events" ADD CONSTRAINT "payroll_run_events_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_run_events" ADD CONSTRAINT "payroll_run_events_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_run_people" ADD CONSTRAINT "payroll_run_people_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_run_people" ADD CONSTRAINT "payroll_run_people_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_run_people" ADD CONSTRAINT "payroll_run_people_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_pay_group_id_payroll_pay_groups_id_fk" FOREIGN KEY ("pay_group_id") REFERENCES "public"."payroll_pay_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_variance_reviews" ADD CONSTRAINT "payroll_variance_reviews_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_variance_reviews" ADD CONSTRAINT "payroll_variance_reviews_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_variance_reviews" ADD CONSTRAINT "payroll_variance_reviews_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payroll_adjustments_run_idx" ON "payroll_adjustments" USING btree ("org_id","run_id","person_id");--> statement-breakpoint
CREATE INDEX "payroll_holds_run_idx" ON "payroll_holds" USING btree ("org_id","run_id");--> statement-breakpoint
CREATE INDEX "payroll_holds_person_idx" ON "payroll_holds" USING btree ("org_id","person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_holds_open_uq" ON "payroll_holds" USING btree ("run_id","person_id") WHERE "payroll_holds"."status" in ('pending', 'approved');--> statement-breakpoint
CREATE INDEX "payroll_pay_group_versions_idx" ON "payroll_pay_group_versions" USING btree ("org_id","pay_group_id","effective_from");--> statement-breakpoint
CREATE INDEX "payroll_pay_groups_entity_idx" ON "payroll_pay_groups" USING btree ("org_id","legal_entity_id");--> statement-breakpoint
CREATE INDEX "payroll_run_events_idx" ON "payroll_run_events" USING btree ("org_id","run_id","at");--> statement-breakpoint
CREATE INDEX "payroll_run_people_person_idx" ON "payroll_run_people" USING btree ("org_id","person_id");--> statement-breakpoint
CREATE INDEX "payroll_run_people_run_idx" ON "payroll_run_people" USING btree ("org_id","run_id");--> statement-breakpoint
CREATE INDEX "payroll_runs_group_idx" ON "payroll_runs" USING btree ("org_id","pay_group_id","period_from");--> statement-breakpoint
CREATE INDEX "payroll_runs_status_idx" ON "payroll_runs" USING btree ("org_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_runs_one_regular_uq" ON "payroll_runs" USING btree ("org_id","pay_group_id","period_from") WHERE "payroll_runs"."kind" = 'regular' and "payroll_runs"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "payroll_variance_reviews_idx" ON "payroll_variance_reviews" USING btree ("org_id","run_id");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_adjustment_types" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_adjustment_types"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_adjustment_types"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_adjustments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_adjustments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_adjustments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_holds" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_holds"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_holds"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_pay_group_versions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_pay_group_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_pay_group_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_pay_groups" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_pay_groups"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_pay_groups"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_run_events" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_run_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_run_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_run_people" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_run_people"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_run_people"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_runs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payroll_variance_reviews" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("payroll_variance_reviews"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("payroll_variance_reviews"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- Guards of the payroll run (WP-33). Renumbering: regenerate the migration, then re-append this block.
-- A pay group's settings never have two versions covering the same day.
CREATE FUNCTION payroll_pgv_no_overlap() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM payroll_pay_group_versions v
     WHERE v.pay_group_id = NEW.pay_group_id
       AND v.id <> NEW.id
       AND daterange(v.effective_from, v.effective_to, '[]') && daterange(NEW.effective_from, NEW.effective_to, '[]')
  ) THEN
    RAISE EXCEPTION 'pay group % already has settings covering these dates', NEW.pay_group_id
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payroll_pgv_no_overlap_ck
  BEFORE INSERT OR UPDATE ON payroll_pay_group_versions
  FOR EACH ROW EXECUTE FUNCTION payroll_pgv_no_overlap();
--> statement-breakpoint
-- A run moves forward one stage at a time (or back to draft, or is cancelled from draft).
-- A locked or paid run's figures, dates and stage stamps never change: only the payment is recorded.
CREATE FUNCTION payroll_runs_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('locked', 'paid', 'cancelled') THEN
    IF OLD.status = 'locked' AND NEW.status = 'paid'
       AND (NEW.org_id, NEW.pay_group_id, NEW.legal_entity_id, NEW.kind, NEW.period_from, NEW.period_to, NEW.pay_date,
            NEW.attendance_period_id, NEW.snapshot_version, NEW.totals_enc, NEW.person_count, NEW.fingerprint,
            NEW.sent_by, NEW.verified_by, NEW.approved_by, NEW.locked_by, NEW.locked_at, NEW.locked_digest,
            NEW.compute_state, NEW.computed_at)
          IS NOT DISTINCT FROM
          (OLD.org_id, OLD.pay_group_id, OLD.legal_entity_id, OLD.kind, OLD.period_from, OLD.period_to, OLD.pay_date,
            OLD.attendance_period_id, OLD.snapshot_version, OLD.totals_enc, OLD.person_count, OLD.fingerprint,
            OLD.sent_by, OLD.verified_by, OLD.approved_by, OLD.locked_by, OLD.locked_at, OLD.locked_digest,
            OLD.compute_state, OLD.computed_at) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'payroll run % is % and cannot be changed', OLD.id, OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status IN ('verifying', 'cancelled'))
    OR (OLD.status = 'verifying' AND NEW.status IN ('approving', 'draft'))
    OR (OLD.status = 'approving' AND NEW.status IN ('approved', 'draft'))
    OR (OLD.status = 'approved' AND NEW.status IN ('locked', 'draft'))
  ) THEN
    RAISE EXCEPTION 'payroll run cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.period_from <> OLD.period_from OR NEW.period_to <> OLD.period_to
     OR NEW.pay_group_id <> OLD.pay_group_id OR NEW.kind <> OLD.kind THEN
    RAISE EXCEPTION 'the period, group and kind of a run cannot be changed'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payroll_runs_guard_ck
  BEFORE UPDATE ON payroll_runs
  FOR EACH ROW EXECUTE FUNCTION payroll_runs_guard();
--> statement-breakpoint
-- What a run holds about its people (inputs, results, decisions) is frozen from the lock on.
CREATE FUNCTION payroll_run_rows_frozen() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target uuid;
  current_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN target := OLD.run_id; ELSE target := NEW.run_id; END IF;
  SELECT status INTO current_status FROM payroll_runs WHERE id = target;
  IF current_status IN ('locked', 'paid') THEN
    RAISE EXCEPTION 'payroll run % is % and its % cannot be changed', target, current_status, TG_TABLE_NAME
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payroll_run_people_frozen_ck
  BEFORE INSERT OR UPDATE OR DELETE ON payroll_run_people
  FOR EACH ROW EXECUTE FUNCTION payroll_run_rows_frozen();
--> statement-breakpoint
CREATE TRIGGER payroll_adjustments_frozen_ck
  BEFORE INSERT OR UPDATE OR DELETE ON payroll_adjustments
  FOR EACH ROW EXECUTE FUNCTION payroll_run_rows_frozen();
--> statement-breakpoint
-- A hold of a locked run changes only when it is released.
CREATE FUNCTION payroll_holds_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_status text;
BEGIN
  SELECT status INTO current_status FROM payroll_runs WHERE id = NEW.run_id;
  IF TG_OP = 'INSERT' THEN
    IF current_status IN ('locked', 'paid') THEN
      RAISE EXCEPTION 'payroll run % is % and takes no new holds', NEW.run_id, current_status
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF current_status IN ('locked', 'paid') THEN
    IF (NEW.status = 'released' AND OLD.status = 'approved'
        AND (NEW.run_id, NEW.person_id, NEW.reason) IS NOT DISTINCT FROM (OLD.run_id, OLD.person_id, OLD.reason)) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'payroll run % is % and its holds can only be released', NEW.run_id, current_status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payroll_holds_guard_ck
  BEFORE INSERT OR UPDATE ON payroll_holds
  FOR EACH ROW EXECUTE FUNCTION payroll_holds_guard();
--> statement-breakpoint
CREATE FUNCTION payroll_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER payroll_run_events_no_update_delete
  BEFORE UPDATE OR DELETE ON payroll_run_events
  FOR EACH ROW EXECUTE FUNCTION payroll_append_only();
--> statement-breakpoint
CREATE TRIGGER payroll_variance_reviews_no_update_delete
  BEFORE UPDATE OR DELETE ON payroll_variance_reviews
  FOR EACH ROW EXECUTE FUNCTION payroll_append_only();
--> statement-breakpoint
CREATE TRIGGER payroll_run_events_no_truncate
  BEFORE TRUNCATE ON payroll_run_events
  FOR EACH STATEMENT EXECUTE FUNCTION payroll_append_only();
--> statement-breakpoint
CREATE TRIGGER payroll_variance_reviews_no_truncate
  BEFORE TRUNCATE ON payroll_variance_reviews
  FOR EACH STATEMENT EXECUTE FUNCTION payroll_append_only();
--> statement-breakpoint
-- Nothing of payroll is hard-deleted by the application.
REVOKE UPDATE, DELETE, TRUNCATE ON payroll_run_events, payroll_variance_reviews FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON payroll_pay_groups, payroll_pay_group_versions, payroll_runs, payroll_adjustment_types, payroll_holds FROM solarhr_app;
