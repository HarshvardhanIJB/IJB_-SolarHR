CREATE TABLE "opening_pay_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"tax_year" text NOT NULL,
	"tax_year_start" date NOT NULL,
	"tax_year_end" date NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"file_name" text,
	"file_sha256" text,
	"row_count" integer DEFAULT 0 NOT NULL,
	"people_count" integer DEFAULT 0 NOT NULL,
	"issues" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"note" text,
	"return_check_enc" text,
	"approval_request_id" uuid,
	"submitted_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"approved_by" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opening_pay_batches_kind_ck" CHECK ("opening_pay_batches"."kind" in ('figures', 'no_earlier_pay')),
	CONSTRAINT "opening_pay_batches_status_ck" CHECK ("opening_pay_batches"."status" in ('dry_run_errors', 'dry_run_clean', 'awaiting_approval', 'committed', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE "opening_pay_batches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "opening_pay_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"tax_year" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"version_no" integer,
	"months" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"removals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"data_enc" text,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opening_pay_records_batch_uq" UNIQUE("batch_id","person_id","legal_entity_id"),
	CONSTRAINT "opening_pay_records_kind_ck" CHECK ("opening_pay_records"."kind" in ('figures', 'no_earlier_pay')),
	CONSTRAINT "opening_pay_records_status_ck" CHECK ("opening_pay_records"."status" in ('pending', 'approved', 'rejected')),
	CONSTRAINT "opening_pay_records_data_ck" CHECK (("opening_pay_records"."kind" = 'figures') = ("opening_pay_records"."data_enc" is not null))
);
--> statement-breakpoint
ALTER TABLE "opening_pay_records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "opening_pay_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"tolerance_percent" integer DEFAULT 5 NOT NULL,
	"tolerance_floor_paise" bigint DEFAULT 10000 NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opening_pay_settings_org_uq" UNIQUE("org_id"),
	CONSTRAINT "opening_pay_settings_percent_ck" CHECK ("opening_pay_settings"."tolerance_percent" between 0 and 100),
	CONSTRAINT "opening_pay_settings_floor_ck" CHECK ("opening_pay_settings"."tolerance_floor_paise" >= 0)
);
--> statement-breakpoint
ALTER TABLE "opening_pay_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "opening_pay_batches" ADD CONSTRAINT "opening_pay_batches_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_pay_records" ADD CONSTRAINT "opening_pay_records_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_pay_records" ADD CONSTRAINT "opening_pay_records_batch_id_opening_pay_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."opening_pay_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_pay_records" ADD CONSTRAINT "opening_pay_records_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_pay_records" ADD CONSTRAINT "opening_pay_records_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_pay_settings" ADD CONSTRAINT "opening_pay_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "opening_pay_batches_org_idx" ON "opening_pay_batches" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "opening_pay_records_version_uq" ON "opening_pay_records" USING btree ("org_id","person_id","legal_entity_id","tax_year","version_no") WHERE "opening_pay_records"."version_no" is not null;--> statement-breakpoint
CREATE INDEX "opening_pay_records_person_idx" ON "opening_pay_records" USING btree ("org_id","person_id","tax_year");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "opening_pay_batches" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("opening_pay_batches"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("opening_pay_batches"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "opening_pay_records" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("opening_pay_records"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("opening_pay_records"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "opening_pay_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("opening_pay_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("opening_pay_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- Opening pay guards (hand-written; one block after the generated statements, keep it on a renumber).
-- A record holds a person's pay and tax for months paid outside this product. On top of org isolation its rows are
-- shown to payroll only (`opening_pay.figures.read` at its scope). A pay calculation reads through two functions below that
-- check the signed-in user themselves. An approved version is never changed or removed, by any connection, and it is
-- approved by someone other than its maker and the person it is about. These use the checks of what a user holds
-- that the tax declaration guards define (`tax_user_holds`, `tax_user_reaches`, `tax_prepares_run_of`, `tax_row_own`).
CREATE FUNCTION opening_pay_reaches(p_org uuid, p_person uuid, p_permissions text[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM unnest(p_permissions) AS w(permission)
    WHERE public.tax_user_reaches(p_org, w.permission, p_person))
$$;
--> statement-breakpoint
-- Whether the user works out an entity's bonus or settlements: its own months are theirs to read, also for
-- someone who has since moved to another entity (a bonus or a settlement would otherwise miss them unseen).
CREATE FUNCTION opening_pay_entity_prepares(p_org uuid, p_entity uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM unnest(ARRAY['settlements.settlement.prepare', 'settlements.bonus.prepare']) AS w(permission)
    CROSS JOIN LATERAL public.tax_user_grants(p_org, w.permission) g
    WHERE NOT g.narrowed AND g.kind = 'entity' AND g.ref = p_entity)
$$;
--> statement-breakpoint
-- Who an import is about, so that the approval engine never gives it to one of them. Ids only.
CREATE FUNCTION opening_pay_batch_people(p_org uuid, p_batch uuid) RETURNS TABLE (person_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.person_id FROM public.opening_pay_records r
  WHERE p_org = nullif(current_setting('app.org_id', true), '')::uuid AND r.org_id = p_org AND r.batch_id = p_batch
$$;
--> statement-breakpoint
-- Which months are accounted for, without an amount. A first row per person with no id says the caller may read that
-- person: no such row is a refusal, which is not the same as nothing recorded.
CREATE FUNCTION opening_pay_marks(p_org uuid, p_year text, p_people uuid[])
RETURNS TABLE (person_id uuid, id uuid, legal_entity_id uuid, kind text, version_no integer, months jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH reach AS (
    SELECT DISTINCT w.person FROM unnest(p_people) AS w(person)
    WHERE public.tax_row_own(p_org, w.person) OR public.tax_user_holds(p_org, 'payroll.run.read')
      OR public.tax_prepares_run_of(p_org, w.person) OR public.opening_pay_reaches(p_org, w.person, ARRAY[
        'opening_pay.figures.read', 'settlements.settlement.prepare', 'settlements.bonus.prepare',
        'go_live.checklist.read'])
      -- The product reading for itself (a pay preview another module asks for): said by its reader for
      -- that one read. A session that merely has no user set says nothing, and is told nothing.
      OR (current_setting('app.opening_pay_reading', true) = 'system'
        AND p_org = nullif(current_setting('app.org_id', true), '')::uuid)
  ),
  seen AS (
    SELECT r.person_id, r.id, r.legal_entity_id, r.kind, r.version_no, r.months
    FROM public.opening_pay_records r
    WHERE r.org_id = p_org AND r.tax_year = p_year AND r.status = 'approved' AND r.person_id = ANY (p_people)
      AND (EXISTS (SELECT 1 FROM reach WHERE reach.person = r.person_id)
        OR public.opening_pay_entity_prepares(p_org, r.legal_entity_id))
  )
  SELECT m.person, NULL::uuid, NULL::uuid, NULL::text, 0, NULL::jsonb
    FROM (SELECT person FROM reach UNION SELECT person_id FROM seen) AS m(person)
  UNION ALL
  SELECT v.person_id, v.id, v.legal_entity_id, v.kind, v.version_no, v.months FROM (
    SELECT DISTINCT ON (s.person_id, s.legal_entity_id) s.* FROM seen s
    ORDER BY s.person_id, s.legal_entity_id, s.version_no DESC
  ) v
$$;
--> statement-breakpoint
-- The sealed month rows a pay calculation needs: who may compute a run, a settlement or a bonus, payroll's readers,
-- and the person themselves (their own tax comparison).
CREATE FUNCTION opening_pay_data(p_org uuid, p_ids uuid[])
RETURNS TABLE (id uuid, sealed text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.id, r.data_enc FROM public.opening_pay_records r
  WHERE r.org_id = p_org AND r.id = ANY (p_ids) AND r.status = 'approved' AND r.kind = 'figures'
    AND (public.tax_row_own(p_org, r.person_id) OR public.tax_prepares_run_of(p_org, r.person_id)
      OR public.opening_pay_reaches(p_org, r.person_id, ARRAY[
        'settlements.settlement.prepare', 'settlements.bonus.prepare'])
      OR public.opening_pay_entity_prepares(p_org, r.legal_entity_id)
      OR (current_setting('app.opening_pay_reading', true) = 'system'
        AND p_org = nullif(current_setting('app.org_id', true), '')::uuid)
      OR (public.tax_user_reaches(p_org, 'opening_pay.figures.read', r.person_id)
        AND public.tax_user_holds(p_org, 'sensitive.salary.reveal')))
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION opening_pay_batch_people(uuid, uuid), opening_pay_reaches(uuid, uuid, text[]), opening_pay_entity_prepares(uuid, uuid), opening_pay_marks(uuid, text, uuid[]), opening_pay_data(uuid, uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION opening_pay_batch_people(uuid, uuid), opening_pay_reaches(uuid, uuid, text[]), opening_pay_entity_prepares(uuid, uuid), opening_pay_marks(uuid, text, uuid[]), opening_pay_data(uuid, uuid[]) TO solarhr_app;
--> statement-breakpoint
CREATE POLICY "opening_pay_records_read" ON "opening_pay_records" AS RESTRICTIVE FOR SELECT TO "solarhr_app"
  USING (tax_user_reaches(org_id, 'opening_pay.figures.read', person_id));
--> statement-breakpoint
CREATE POLICY "opening_pay_records_add" ON "opening_pay_records" AS RESTRICTIVE FOR INSERT TO "solarhr_app"
  WITH CHECK (tax_user_reaches(org_id, 'opening_pay.figures.prepare', person_id) AND status = 'pending'
    AND tax_user_holds(org_id, 'sensitive.salary.reveal')
    AND created_by = nullif(current_setting('app.user_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY "opening_pay_records_change" ON "opening_pay_records" AS RESTRICTIVE FOR UPDATE TO "solarhr_app"
  USING (opening_pay_reaches(org_id, person_id, ARRAY['opening_pay.figures.prepare', 'opening_pay.figures.approve']))
  WITH CHECK (opening_pay_reaches(org_id, person_id, ARRAY['opening_pay.figures.prepare', 'opening_pay.figures.approve']));
--> statement-breakpoint
CREATE POLICY "opening_pay_records_remove" ON "opening_pay_records" AS RESTRICTIVE FOR DELETE TO "solarhr_app"
  USING (false);
--> statement-breakpoint
CREATE POLICY "opening_pay_batches_read" ON "opening_pay_batches" AS RESTRICTIVE FOR SELECT TO "solarhr_app"
  USING (tax_user_holds(org_id, 'opening_pay.figures.read'));
--> statement-breakpoint
CREATE POLICY "opening_pay_batches_add" ON "opening_pay_batches" AS RESTRICTIVE FOR INSERT TO "solarhr_app"
  WITH CHECK (tax_user_holds(org_id, 'opening_pay.figures.prepare') AND tax_user_holds(org_id, 'sensitive.salary.reveal')
    AND created_by = nullif(current_setting('app.user_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY "opening_pay_batches_change" ON "opening_pay_batches" AS RESTRICTIVE FOR UPDATE TO "solarhr_app"
  USING (tax_user_holds(org_id, 'opening_pay.figures.prepare') OR tax_user_holds(org_id, 'opening_pay.figures.approve'))
  WITH CHECK (tax_user_holds(org_id, 'opening_pay.figures.prepare') OR tax_user_holds(org_id, 'opening_pay.figures.approve'));
--> statement-breakpoint
CREATE POLICY "opening_pay_batches_remove" ON "opening_pay_batches" AS RESTRICTIVE FOR DELETE TO "solarhr_app"
  USING (false);
--> statement-breakpoint
CREATE POLICY "opening_pay_settings_read" ON "opening_pay_settings" AS RESTRICTIVE FOR SELECT TO "solarhr_app"
  USING (tax_user_holds(org_id, 'opening_pay.figures.read'));
--> statement-breakpoint
CREATE POLICY "opening_pay_settings_add" ON "opening_pay_settings" AS RESTRICTIVE FOR INSERT TO "solarhr_app"
  WITH CHECK (tax_user_holds(org_id, 'opening_pay.figures.approve') AND tax_user_holds(org_id, 'sensitive.salary.reveal'));
--> statement-breakpoint
CREATE POLICY "opening_pay_settings_change" ON "opening_pay_settings" AS RESTRICTIVE FOR UPDATE TO "solarhr_app"
  USING (tax_user_holds(org_id, 'opening_pay.figures.approve') AND tax_user_holds(org_id, 'sensitive.salary.reveal'))
  WITH CHECK (tax_user_holds(org_id, 'opening_pay.figures.approve') AND tax_user_holds(org_id, 'sensitive.salary.reveal'));
--> statement-breakpoint
CREATE POLICY "opening_pay_settings_remove" ON "opening_pay_settings" AS RESTRICTIVE FOR DELETE TO "solarhr_app"
  USING (false);
--> statement-breakpoint
CREATE FUNCTION opening_pay_settings_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'the tolerance is changed, never removed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.org_id <> OLD.org_id THEN
    RAISE EXCEPTION 'the tolerance keeps its organisation' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER opening_pay_settings_guard_tg BEFORE UPDATE OR DELETE ON opening_pay_settings
  FOR EACH ROW EXECUTE FUNCTION opening_pay_settings_guard();
--> statement-breakpoint
CREATE FUNCTION opening_pay_records_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_user uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'opening figures are never removed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' OR NEW.version_no IS NOT NULL OR NEW.approved_by IS NOT NULL THEN
      RAISE EXCEPTION 'opening figures start as pending' USING ERRCODE = 'check_violation';
    END IF;
    SELECT p.user_id INTO v_user FROM public.people p WHERE p.org_id = NEW.org_id AND p.id = NEW.person_id;
    IF v_user IS NOT NULL AND v_user IS NOT DISTINCT FROM NEW.created_by THEN
      RAISE EXCEPTION 'nobody prepares their own opening figures' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'decided opening figures are never changed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.org_id <> OLD.org_id OR NEW.batch_id <> OLD.batch_id OR NEW.person_id <> OLD.person_id
     OR NEW.legal_entity_id <> OLD.legal_entity_id OR NEW.tax_year <> OLD.tax_year OR NEW.kind <> OLD.kind
     OR NEW.months <> OLD.months OR NEW.removals <> OLD.removals OR NEW.data_enc IS DISTINCT FROM OLD.data_enc
     OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'opening figures are replaced by a new version, never edited' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'approved' THEN
    IF NEW.approved_by IS NULL OR NEW.version_no IS NULL OR NEW.approved_by IS NOT DISTINCT FROM NEW.created_by THEN
      RAISE EXCEPTION 'opening figures are approved by another user' USING ERRCODE = 'check_violation';
    END IF;
    SELECT p.user_id INTO v_user FROM public.people p WHERE p.org_id = NEW.org_id AND p.id = NEW.person_id;
    IF v_user IS NOT DISTINCT FROM NEW.approved_by THEN
      RAISE EXCEPTION 'nobody approves their own opening figures' USING ERRCODE = 'check_violation';
    END IF;
    IF current_user = 'solarhr_app' AND (
         NEW.approved_by IS DISTINCT FROM nullif(current_setting('app.user_id', true), '')::uuid
         OR NOT public.tax_user_reaches(NEW.org_id, 'opening_pay.figures.approve', NEW.person_id)
         -- A statement holds no amount: whoever may approve it needs no right to see salary. Figures do.
         OR (NEW.kind = 'figures' AND NOT public.tax_user_holds(NEW.org_id, 'sensitive.salary.reveal'))) THEN
      RAISE EXCEPTION 'opening figures are approved by the user deciding, who may approve them'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER opening_pay_records_guard_tg BEFORE INSERT OR UPDATE OR DELETE ON opening_pay_records
  FOR EACH ROW EXECUTE FUNCTION opening_pay_records_guard();
--> statement-breakpoint
CREATE FUNCTION opening_pay_batches_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'an import is never removed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status IN ('committed', 'rejected') THEN
    RAISE EXCEPTION 'a decided import is never changed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.org_id <> OLD.org_id OR NEW.kind <> OLD.kind THEN
    RAISE EXCEPTION 'an import keeps its maker and kind' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'committed' AND (NEW.approved_by IS NULL OR NEW.approved_by IS NOT DISTINCT FROM NEW.created_by) THEN
    RAISE EXCEPTION 'an import is approved by another user' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER opening_pay_batches_guard_tg BEFORE UPDATE OR DELETE ON opening_pay_batches
  FOR EACH ROW EXECUTE FUNCTION opening_pay_batches_guard();
