CREATE TABLE "tax_declaration_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"joiner_days" integer DEFAULT 30 NOT NULL,
	"onboarding_heads" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_declaration_settings_org_uq" UNIQUE("org_id"),
	CONSTRAINT "tax_declaration_settings_days_ck" CHECK ("tax_declaration_settings"."joiner_days" between 0 and 366)
);
--> statement-breakpoint
ALTER TABLE "tax_declaration_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tax_declarations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"tax_year" text NOT NULL,
	"version_no" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"regime" text,
	"data_enc" text,
	"reopen_id" uuid,
	"submitted_at" timestamp with time zone,
	"submitted_by" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_declarations_version_uq" UNIQUE("org_id","person_id","tax_year","version_no"),
	CONSTRAINT "tax_declarations_status_ck" CHECK ("tax_declarations"."status" in ('draft', 'submitted')),
	CONSTRAINT "tax_declarations_regime_ck" CHECK ("tax_declarations"."regime" is null or "tax_declarations"."regime" in ('new', 'old')),
	CONSTRAINT "tax_declarations_submitted_ck" CHECK (("tax_declarations"."status" = 'submitted') = ("tax_declarations"."submitted_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "tax_declarations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tax_proof_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"tax_year" text NOT NULL,
	"item_key" text NOT NULL,
	"decision_no" integer NOT NULL,
	"outcome" text NOT NULL,
	"amount_enc" text,
	"reason" text,
	"proof_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"decided_by" uuid NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_proof_decisions_no_uq" UNIQUE("org_id","person_id","tax_year","item_key","decision_no"),
	CONSTRAINT "tax_proof_decisions_outcome_ck" CHECK ("tax_proof_decisions"."outcome" in ('accepted', 'rejected')),
	CONSTRAINT "tax_proof_decisions_shape_ck" CHECK (("tax_proof_decisions"."outcome" = 'accepted' and "tax_proof_decisions"."amount_enc" is not null) or ("tax_proof_decisions"."outcome" = 'rejected' and "tax_proof_decisions"."reason" is not null and "tax_proof_decisions"."amount_enc" is null))
);
--> statement-breakpoint
ALTER TABLE "tax_proof_decisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tax_proofs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"tax_year" text NOT NULL,
	"item_key" text NOT NULL,
	"document_id" uuid NOT NULL,
	"uploaded_by" uuid NOT NULL,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_proofs_document_uq" UNIQUE("org_id","document_id")
);
--> statement-breakpoint
ALTER TABLE "tax_proofs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tax_regime_reopens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"tax_year" text NOT NULL,
	"reason" text NOT NULL,
	"requested_by" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_regime_reopens_status_ck" CHECK ("tax_regime_reopens"."status" in ('pending', 'approved', 'rejected', 'withdrawn', 'used'))
);
--> statement-breakpoint
ALTER TABLE "tax_regime_reopens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tax_windows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"tax_year" text NOT NULL,
	"year_start" date NOT NULL,
	"year_end" date NOT NULL,
	"declare_opens" date NOT NULL,
	"declare_closes" date NOT NULL,
	"proof_opens" date NOT NULL,
	"proof_closes" date NOT NULL,
	"verified_only_from" date NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_windows_status_ck" CHECK ("tax_windows"."status" in ('pending', 'active', 'rejected', 'superseded')),
	CONSTRAINT "tax_windows_declare_ck" CHECK ("tax_windows"."declare_opens" <= "tax_windows"."declare_closes"),
	CONSTRAINT "tax_windows_proof_ck" CHECK ("tax_windows"."proof_opens" <= "tax_windows"."proof_closes"),
	CONSTRAINT "tax_windows_cutoff_ck" CHECK (extract(day from "tax_windows"."verified_only_from") = 1 and "tax_windows"."verified_only_from" between "tax_windows"."year_start" and "tax_windows"."year_end")
);
--> statement-breakpoint
ALTER TABLE "tax_windows" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tax_declaration_settings" ADD CONSTRAINT "tax_declaration_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_declarations" ADD CONSTRAINT "tax_declarations_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_declarations" ADD CONSTRAINT "tax_declarations_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_proof_decisions" ADD CONSTRAINT "tax_proof_decisions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_proof_decisions" ADD CONSTRAINT "tax_proof_decisions_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_proofs" ADD CONSTRAINT "tax_proofs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_proofs" ADD CONSTRAINT "tax_proofs_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_proofs" ADD CONSTRAINT "tax_proofs_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_regime_reopens" ADD CONSTRAINT "tax_regime_reopens_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_regime_reopens" ADD CONSTRAINT "tax_regime_reopens_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_windows" ADD CONSTRAINT "tax_windows_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tax_declarations_draft_uq" ON "tax_declarations" USING btree ("org_id","person_id","tax_year") WHERE "tax_declarations"."status" = 'draft';--> statement-breakpoint
CREATE INDEX "tax_declarations_year_idx" ON "tax_declarations" USING btree ("org_id","tax_year","status");--> statement-breakpoint
CREATE INDEX "tax_proofs_person_idx" ON "tax_proofs" USING btree ("org_id","person_id","tax_year");--> statement-breakpoint
CREATE UNIQUE INDEX "tax_regime_reopens_open_uq" ON "tax_regime_reopens" USING btree ("org_id","person_id","tax_year") WHERE "tax_regime_reopens"."status" in ('pending', 'approved');--> statement-breakpoint
CREATE UNIQUE INDEX "tax_windows_active_uq" ON "tax_windows" USING btree ("org_id","tax_year") WHERE "tax_windows"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "tax_windows_pending_uq" ON "tax_windows" USING btree ("org_id","tax_year") WHERE "tax_windows"."status" = 'pending';--> statement-breakpoint
CREATE POLICY "org_isolation" ON "tax_declaration_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("tax_declaration_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("tax_declaration_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "tax_declarations" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("tax_declarations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("tax_declarations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "tax_proof_decisions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("tax_proof_decisions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("tax_proof_decisions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "tax_proofs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("tax_proofs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("tax_proofs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "tax_regime_reopens" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("tax_regime_reopens"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("tax_regime_reopens"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "tax_windows" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("tax_windows"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("tax_windows"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- Tax declaration guards (hand-written; one block after the generated statements, keep it on a renumber).
-- A declaration shows rent, loans, insurance, medical spending and donations. On top of org isolation, its rows are
-- shown only to the person or to a payroll verifier (`tax.declaration.verify`). A pay run reads through two functions
-- below that check the signed-in user themselves (helpdesk's way): no setting switches anything on. They read only
-- `app.user_id` and the organisation, which withScope sets. A submitted version and a verification decision are never
-- changed, by any connection.
-- What a user holds: the role assignments in force today, of an active login, that carry a permission. The checks
-- below judge their scope.
CREATE FUNCTION tax_user_grants(p_org uuid, p_permission text)
RETURNS TABLE (kind text, ref uuid, narrowed boolean, today date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.scope_type::text, a.scope_ref, rp.scope_limit IS NOT NULL, d.today
  FROM public.role_assignments a
  JOIN public.role_permissions rp ON rp.role_id = a.role_id AND rp.org_id = a.org_id
  JOIN public.orgs o ON o.id = a.org_id
  JOIN public.users u ON u.id = a.user_id AND u.org_id = a.org_id AND u.status = 'active'
  CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE o.timezone)::date AS today) d
  WHERE p_org = nullif(current_setting('app.org_id', true), '')::uuid AND a.org_id = p_org
    AND a.user_id = nullif(current_setting('app.user_id', true), '')::uuid
    AND a.effective_from <= d.today
    AND (a.effective_to IS NULL OR a.effective_to >= d.today)
    AND (rp.permission = p_permission OR rp.permission = '*'
      OR (right(rp.permission, 2) = '.*' AND starts_with(p_permission, left(rp.permission, -1))))
$$;
--> statement-breakpoint
CREATE FUNCTION tax_user_holds(p_org uuid, p_permission text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.tax_user_grants(p_org, p_permission))
$$;
--> statement-breakpoint
-- For one person's rows: the assignment's scope reaches them, as the application judges it for an entity or a
-- department. A grant for a team or for oneself, or narrowed to either, reaches nobody here: the reporting line is
-- not followed in SQL.
CREATE FUNCTION tax_user_reaches(p_org uuid, p_permission text, p_person uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tax_user_grants(p_org, p_permission) g
    WHERE NOT g.narrowed
      AND (g.kind = 'all' OR (g.kind IN ('entity', 'department') AND EXISTS (
        -- The seat of the person's latest employment: today's, the last day's or the first day's.
        SELECT 1 FROM public.employments e
        JOIN public.position_versions v ON v.org_id = e.org_id AND v.position_id = e.position_id
        CROSS JOIN LATERAL (SELECT CASE WHEN e.start_date > g.today THEN e.start_date
          ELSE least(coalesce(e.end_date, g.today), g.today) END AS day) seat
        WHERE e.org_id = p_org AND e.person_id = p_person
          AND e.start_date = (SELECT max(e2.start_date) FROM public.employments e2
            WHERE e2.org_id = p_org AND e2.person_id = p_person)
          AND v.effective_from <= seat.day AND (v.effective_to IS NULL OR v.effective_to >= seat.day)
          AND ((g.kind = 'entity' AND v.legal_entity_id = g.ref)
            OR (g.kind = 'department' AND v.department_id IN (
              WITH RECURSIVE tree(id) AS (
                SELECT g.ref
                UNION
                SELECT c.id FROM public.departments c JOIN tree ON c.parent_id = tree.id WHERE c.org_id = p_org
              )
              SELECT id FROM tree)))
      )))
  )
$$;
--> statement-breakpoint
-- Whether the user may prepare a draft run (the only state a run is computed in) that pays this person, as the
-- application judges it (payroll-run `queueCompute`): `payroll.run.prepare`, and sight of the run (`payroll.run.read`)
-- for the run's own legal entity, which is its pay group's. The application puts no scope on the right to prepare
-- beyond that, so neither does this, save that a grant for another legal entity never counts. A member is not asked
-- where they are employed now: a rehire or a transfer changes nothing about who may compute the run that owes them.
CREATE FUNCTION tax_prepares_run_of(p_org uuid, p_person uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.payroll_run_people m
    JOIN public.payroll_runs r ON r.id = m.run_id AND r.org_id = m.org_id
    WHERE m.org_id = p_org AND m.person_id = p_person AND m.state <> 'excluded' AND m.mode <> 'release'
      AND r.status = 'draft'
      AND EXISTS (SELECT 1 FROM public.tax_user_grants(p_org, 'payroll.run.prepare') g
        WHERE g.kind <> 'entity' OR g.ref = r.legal_entity_id)
      AND EXISTS (SELECT 1 FROM public.tax_user_grants(p_org, 'payroll.run.read') g
        WHERE NOT g.narrowed AND (g.kind = 'all' OR (g.kind = 'entity' AND g.ref = r.legal_entity_id)))
  )
$$;
--> statement-breakpoint
CREATE FUNCTION tax_row_own(p_org uuid, p_person uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p_org = nullif(current_setting('app.org_id', true), '')::uuid AND EXISTS (
    SELECT 1 FROM public.people p
    WHERE p.org_id = p_org AND p.id = p_person
      AND p.user_id = nullif(current_setting('app.user_id', true), '')::uuid
  )
$$;
--> statement-breakpoint
-- What a run compares to tell it is stale: identifiers only, no amounts. For a holder of `payroll.run.read`.
CREATE FUNCTION tax_run_markers(p_org uuid, p_year text, p_people uuid[])
RETURNS TABLE (person_id uuid, kind text, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT v.person_id, 'version'::text, v.id FROM (
    SELECT DISTINCT ON (d.person_id) d.person_id, d.id FROM public.tax_declarations d
    WHERE d.org_id = p_org AND d.tax_year = p_year AND d.status = 'submitted' AND d.person_id = ANY (p_people)
    ORDER BY d.person_id, d.version_no DESC
  ) v
  WHERE public.tax_user_holds(p_org, 'payroll.run.read')
  UNION ALL
  SELECT c.person_id, 'decision'::text, c.id FROM public.tax_proof_decisions c
  WHERE c.org_id = p_org AND c.tax_year = p_year AND c.person_id = ANY (p_people)
    AND public.tax_user_holds(p_org, 'payroll.run.read')
$$;
--> statement-breakpoint
-- The sealed rows a pay calculation needs for one person and year. For who may prepare a draft run paying them, who
-- may prepare a final settlement that reaches them, the person themselves, or a verifier who does. A first row
-- 'allowed' says the caller may read; no row at all is a refusal, which is not the same as nothing declared.
CREATE FUNCTION tax_pay_rows(p_org uuid, p_person uuid, p_year text)
RETURNS TABLE (kind text, id uuid, seq integer, item_key text, label text, sealed text, reopen_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH may AS (
    SELECT 1 WHERE public.tax_prepares_run_of(p_org, p_person)
      OR public.tax_user_reaches(p_org, 'settlements.settlement.prepare', p_person)
      OR public.tax_row_own(p_org, p_person)
      OR public.tax_user_reaches(p_org, 'tax.declaration.verify', p_person)
  )
  SELECT 'allowed'::text, NULL::uuid, 0, NULL::text, NULL::text, NULL::text, NULL::uuid FROM may
  UNION ALL
  SELECT 'version'::text, d.id, d.version_no, NULL::text, d.regime, d.data_enc, d.reopen_id
  FROM may, public.tax_declarations d
  WHERE d.org_id = p_org AND d.person_id = p_person AND d.tax_year = p_year AND d.status = 'submitted'
  UNION ALL
  SELECT 'decision'::text, c.id, c.decision_no, c.item_key, c.outcome, c.amount_enc, NULL::uuid
  FROM may, public.tax_proof_decisions c
  WHERE c.org_id = p_org AND c.person_id = p_person AND c.tax_year = p_year
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION tax_user_grants(uuid, text), tax_prepares_run_of(uuid, uuid), tax_user_holds(uuid, text), tax_user_reaches(uuid, text, uuid), tax_row_own(uuid, uuid), tax_run_markers(uuid, text, uuid[]), tax_pay_rows(uuid, uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION tax_user_holds(uuid, text), tax_user_reaches(uuid, text, uuid), tax_row_own(uuid, uuid), tax_run_markers(uuid, text, uuid[]), tax_pay_rows(uuid, uuid, text) TO solarhr_app;
--> statement-breakpoint
CREATE POLICY "tax_declarations_read" ON "tax_declarations" AS RESTRICTIVE FOR SELECT TO "solarhr_app"
  USING (tax_row_own(org_id, person_id) OR tax_user_reaches(org_id, 'tax.declaration.verify', person_id));
--> statement-breakpoint
CREATE POLICY "tax_declarations_add" ON "tax_declarations" AS RESTRICTIVE FOR INSERT TO "solarhr_app"
  WITH CHECK (tax_row_own(org_id, person_id));
--> statement-breakpoint
CREATE POLICY "tax_declarations_change" ON "tax_declarations" AS RESTRICTIVE FOR UPDATE TO "solarhr_app"
  USING (tax_row_own(org_id, person_id)) WITH CHECK (tax_row_own(org_id, person_id));
--> statement-breakpoint
CREATE POLICY "tax_proofs_read" ON "tax_proofs" AS RESTRICTIVE FOR SELECT TO "solarhr_app"
  USING (tax_row_own(org_id, person_id) OR tax_user_reaches(org_id, 'tax.declaration.verify', person_id));
--> statement-breakpoint
CREATE POLICY "tax_proofs_add" ON "tax_proofs" AS RESTRICTIVE FOR INSERT TO "solarhr_app"
  WITH CHECK (tax_row_own(org_id, person_id));
--> statement-breakpoint
CREATE POLICY "tax_proofs_change" ON "tax_proofs" AS RESTRICTIVE FOR UPDATE TO "solarhr_app"
  USING (tax_row_own(org_id, person_id)) WITH CHECK (tax_row_own(org_id, person_id));
--> statement-breakpoint
CREATE POLICY "tax_proof_decisions_read" ON "tax_proof_decisions" AS RESTRICTIVE FOR SELECT TO "solarhr_app"
  USING (tax_row_own(org_id, person_id) OR tax_user_reaches(org_id, 'tax.declaration.verify', person_id));
--> statement-breakpoint
CREATE POLICY "tax_proof_decisions_add" ON "tax_proof_decisions" AS RESTRICTIVE FOR INSERT TO "solarhr_app"
  WITH CHECK (tax_user_reaches(org_id, 'tax.declaration.verify', person_id) AND NOT tax_row_own(org_id, person_id));
--> statement-breakpoint
CREATE POLICY "tax_regime_reopens_read" ON "tax_regime_reopens" AS RESTRICTIVE FOR SELECT TO "solarhr_app"
  USING (tax_row_own(org_id, person_id) OR tax_user_reaches(org_id, 'tax.declaration.verify', person_id));
--> statement-breakpoint
CREATE POLICY "tax_regime_reopens_add" ON "tax_regime_reopens" AS RESTRICTIVE FOR INSERT TO "solarhr_app"
  WITH CHECK (tax_user_reaches(org_id, 'tax.declaration.verify', person_id) AND NOT tax_row_own(org_id, person_id));
--> statement-breakpoint
-- Payroll or the administrator decides one; the person only marks an approved one as used.
CREATE POLICY "tax_regime_reopens_change" ON "tax_regime_reopens" AS RESTRICTIVE FOR UPDATE TO "solarhr_app"
  USING ((tax_user_reaches(org_id, 'tax.declaration.verify', person_id) AND NOT tax_row_own(org_id, person_id))
    OR (tax_row_own(org_id, person_id) AND status = 'approved'))
  WITH CHECK ((tax_user_reaches(org_id, 'tax.declaration.verify', person_id) AND NOT tax_row_own(org_id, person_id))
    OR (tax_row_own(org_id, person_id) AND status = 'used'));
--> statement-breakpoint
CREATE FUNCTION tax_declarations_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'a declaration starts as a draft' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'submitted' THEN
    RAISE EXCEPTION 'a submitted declaration is never changed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF NEW.org_id <> OLD.org_id OR NEW.person_id <> OLD.person_id OR NEW.tax_year <> OLD.tax_year
     OR NEW.version_no <> OLD.version_no THEN
    RAISE EXCEPTION 'a declaration keeps its person, year and version' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER tax_declarations_guard_tg BEFORE INSERT OR UPDATE OR DELETE ON tax_declarations
  FOR EACH ROW EXECUTE FUNCTION tax_declarations_guard();
--> statement-breakpoint
CREATE FUNCTION tax_proof_decisions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_user uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'a verification decision is never changed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT p.user_id INTO v_user FROM public.people p WHERE p.org_id = NEW.org_id AND p.id = NEW.person_id;
  IF v_user IS NOT DISTINCT FROM NEW.decided_by THEN
    RAISE EXCEPTION 'nobody verifies their own declaration' USING ERRCODE = 'check_violation';
  END IF;
  IF current_user = 'solarhr_app'
     AND NEW.decided_by IS DISTINCT FROM nullif(current_setting('app.user_id', true), '')::uuid THEN
    RAISE EXCEPTION 'a decision is recorded in the name of the user making it' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER tax_proof_decisions_guard_tg BEFORE INSERT OR UPDATE OR DELETE ON tax_proof_decisions
  FOR EACH ROW EXECUTE FUNCTION tax_proof_decisions_guard();
--> statement-breakpoint
CREATE FUNCTION tax_regime_reopens_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_user uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a reopening is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' OR NEW.decided_by IS NOT NULL THEN
      RAISE EXCEPTION 'a reopening is requested, not decided' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.org_id <> OLD.org_id OR NEW.person_id <> OLD.person_id OR NEW.tax_year <> OLD.tax_year
     OR NEW.requested_by <> OLD.requested_by OR NEW.reason <> OLD.reason THEN
    RAISE EXCEPTION 'a reopening keeps what was asked' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT ((OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected', 'withdrawn'))
       OR (OLD.status = 'approved' AND NEW.status = 'used' AND NEW.decided_by IS NOT DISTINCT FROM OLD.decided_by)) THEN
    RAISE EXCEPTION 'a reopening cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF current_user = 'solarhr_app' AND NEW.status IN ('approved', 'rejected')
     AND NEW.decided_by IS DISTINCT FROM nullif(current_setting('app.user_id', true), '')::uuid THEN
    RAISE EXCEPTION 'a reopening is decided in the name of the user deciding it' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'approved' THEN
    SELECT p.user_id INTO v_user FROM public.people p WHERE p.org_id = NEW.org_id AND p.id = NEW.person_id;
    IF NEW.decided_by IS NULL OR NEW.decided_by = NEW.requested_by OR NEW.decided_by IS NOT DISTINCT FROM v_user THEN
      RAISE EXCEPTION 'a reopening is approved by a second person' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER tax_regime_reopens_guard_tg BEFORE INSERT OR UPDATE OR DELETE ON tax_regime_reopens
  FOR EACH ROW EXECUTE FUNCTION tax_regime_reopens_guard();
--> statement-breakpoint
CREATE FUNCTION tax_windows_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a window is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'solarhr_app' AND NEW.status <> 'pending' THEN
      RAISE EXCEPTION 'a window change is proposed first' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.tax_year <> OLD.tax_year OR NEW.year_start <> OLD.year_start OR NEW.year_end <> OLD.year_end
     OR NEW.declare_opens <> OLD.declare_opens OR NEW.declare_closes <> OLD.declare_closes
     OR NEW.proof_opens <> OLD.proof_opens OR NEW.proof_closes <> OLD.proof_closes
     OR NEW.verified_only_from <> OLD.verified_only_from OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'a proposed window is not edited' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT ((OLD.status = 'pending' AND NEW.status IN ('active', 'rejected'))
       OR (OLD.status = 'active' AND NEW.status = 'superseded')) THEN
    RAISE EXCEPTION 'a window cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF current_user = 'solarhr_app' AND NEW.status = 'active' AND NEW.updated_by IS NOT DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'a window is approved by a second person' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER tax_windows_guard_tg BEFORE INSERT OR UPDATE OR DELETE ON tax_windows
  FOR EACH ROW EXECUTE FUNCTION tax_windows_guard();
--> statement-breakpoint
CREATE FUNCTION tax_proofs_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a proof is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.org_id <> OLD.org_id OR NEW.person_id <> OLD.person_id OR NEW.tax_year <> OLD.tax_year
     OR NEW.item_key <> OLD.item_key OR NEW.document_id <> OLD.document_id
     OR (OLD.removed_at IS NOT NULL AND NEW.removed_at IS DISTINCT FROM OLD.removed_at) THEN
    RAISE EXCEPTION 'a proof can only be withdrawn' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER tax_proofs_guard_tg BEFORE UPDATE OR DELETE ON tax_proofs
  FOR EACH ROW EXECUTE FUNCTION tax_proofs_guard();
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON tax_declaration_settings, tax_windows, tax_declarations, tax_proofs, tax_regime_reopens FROM solarhr_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON tax_proof_decisions FROM solarhr_app;
--> statement-breakpoint
-- A run computed before this migration read no yearly declaration and only the joining declaration's matching keys,
-- and nothing it recorded would show that. Every computed run not yet locked is told to compute again, once.
UPDATE payroll_runs r SET fingerprint = jsonb_set(r.fingerprint, '{declarations}', (
  SELECT coalesce(jsonb_object_agg(p.person_id::text, 'computed-before-tax-declarations'), '{}'::jsonb)
  FROM payroll_run_people p
  WHERE p.org_id = r.org_id AND p.run_id = r.id AND p.state <> 'excluded' AND p.mode <> 'release'
))
WHERE r.status IN ('draft', 'verifying', 'approving', 'approved') AND r.fingerprint ? 'v';
