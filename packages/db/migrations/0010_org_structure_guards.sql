-- Job descriptions are versioned and append-only: a change is a new version.
CREATE FUNCTION position_descriptions_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'position_descriptions are append-only (% rejected)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER position_descriptions_no_update_delete
  BEFORE UPDATE OR DELETE ON position_descriptions
  FOR EACH ROW EXECUTE FUNCTION position_descriptions_reject_change();
--> statement-breakpoint
CREATE TRIGGER position_descriptions_no_truncate
  BEFORE TRUNCATE ON position_descriptions
  FOR EACH STATEMENT EXECUTE FUNCTION position_descriptions_reject_change();
--> statement-breakpoint
-- A position never has two versions covering the same day.
CREATE FUNCTION position_versions_no_overlap() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM position_versions v
     WHERE v.position_id = NEW.position_id
       AND v.id <> NEW.id
       AND daterange(v.effective_from, v.effective_to, '[]') && daterange(NEW.effective_from, NEW.effective_to, '[]')
  ) THEN
    RAISE EXCEPTION 'position % already has a version covering these dates', NEW.position_id
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER position_versions_no_overlap_ck
  BEFORE INSERT OR UPDATE ON position_versions
  FOR EACH ROW EXECUTE FUNCTION position_versions_no_overlap();
--> statement-breakpoint
-- A seat is held by one person at a time.
CREATE FUNCTION employments_no_overlap() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM employments e
     WHERE e.position_id = NEW.position_id
       AND e.id <> NEW.id
       AND daterange(e.start_date, e.end_date, '[]') && daterange(NEW.start_date, NEW.end_date, '[]')
  ) THEN
    RAISE EXCEPTION 'position % already has a holder on these dates', NEW.position_id
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER employments_no_overlap_ck
  BEFORE INSERT OR UPDATE ON employments
  FOR EACH ROW EXECUTE FUNCTION employments_no_overlap();
--> statement-breakpoint
-- Employment history and position versions are never hard-deleted by the application.
REVOKE DELETE, TRUNCATE ON employments, position_versions, positions, people, position_descriptions, org_import_batches FROM solarhr_app;
