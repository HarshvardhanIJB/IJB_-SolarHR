ALTER TYPE "public"."company_change_subject" ADD VALUE 'setting';--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "overtime_not_used" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- The company's "overtime is not used" changes only under a change of a setting that the transaction
-- names (`solarhr.company_change`), approved by a second user. Code on the owner connection (seed,
-- reference data) is not checked. The subject is compared as text: a new enum value cannot be used
-- in the transaction that adds it.
CREATE FUNCTION orgs_overtime_setting_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user = 'solarhr_app' AND NEW.overtime_not_used IS DISTINCT FROM OLD.overtime_not_used
     AND NOT EXISTS (
       SELECT 1 FROM company_change_requests c
        WHERE c.id::text = current_setting('solarhr.company_change', true)
          AND c.org_id = OLD.id AND c.subject::text = 'setting' AND c.target_id = OLD.id
          AND c.status = 'approved' AND c.created_by IS NOT NULL AND c.decided_by IS NOT NULL
          AND c.decided_by <> c.created_by) THEN
    RAISE EXCEPTION 'orgs: overtime_not_used changes only under a change approved by a second user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER orgs_overtime_setting_guard BEFORE UPDATE OF overtime_not_used ON orgs
  FOR EACH ROW EXECUTE FUNCTION orgs_overtime_setting_guard();
