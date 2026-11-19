-- Rule versions: what the engine's assertTransition says, enforced in the database as well.
--   draft     free to change until it is approved or retired
--   approved  only: retire it, move its end date earlier (or set one), flip `verified`
--   retired   frozen
CREATE FUNCTION rule_versions_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'rule versions are never deleted; retire them (version %)', OLD.version_key
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status = 'draft' THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'retired' THEN
    RAISE EXCEPTION 'rule version % is retired and frozen', OLD.version_key
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- approved
  IF NEW.status = 'draft' THEN
    RAISE EXCEPTION 'approved rule version % cannot return to draft', OLD.version_key
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'effective_to' - 'verified' - 'retired_at' - 'updated_at' - 'updated_by')
     <> (to_jsonb(OLD) - 'status' - 'effective_to' - 'verified' - 'retired_at' - 'updated_at' - 'updated_by') THEN
    RAISE EXCEPTION 'approved rule version %: values, scope, regime and start date cannot change', OLD.version_key
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.effective_to IS DISTINCT FROM OLD.effective_to THEN
    IF NEW.effective_to IS NULL OR (OLD.effective_to IS NOT NULL AND NEW.effective_to > OLD.effective_to) THEN
      RAISE EXCEPTION 'rule version %: an end date can only move earlier', OLD.version_key
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF NEW.verified AND NOT OLD.verified THEN
    IF NOT EXISTS (SELECT 1 FROM rule_field_provenance p WHERE p.version_id = NEW.id)
       OR EXISTS (SELECT 1 FROM rule_field_provenance p WHERE p.version_id = NEW.id AND p.verification <> 'verified') THEN
      RAISE EXCEPTION 'rule version % has fields that are not verified', OLD.version_key
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER rule_versions_guard_ck
  BEFORE UPDATE OR DELETE ON rule_versions
  FOR EACH ROW EXECUTE FUNCTION rule_versions_guard();
--> statement-breakpoint
-- Two approved versions of the same pack, scope and regime never cover the same day.
CREATE FUNCTION rule_versions_no_overlap() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'approved' AND EXISTS (
    SELECT 1 FROM rule_versions v
     WHERE v.org_id = NEW.org_id
       AND v.id <> NEW.id
       AND v.status = 'approved'
       AND v.pack_key = NEW.pack_key
       AND v.scope_country = NEW.scope_country
       AND v.scope_state IS NOT DISTINCT FROM NEW.scope_state
       AND v.scope_entity IS NOT DISTINCT FROM NEW.scope_entity
       AND v.scope_grade IS NOT DISTINCT FROM NEW.scope_grade
       AND v.regime IS NOT DISTINCT FROM NEW.regime
       AND daterange(v.effective_from, v.effective_to, '[]') && daterange(NEW.effective_from, NEW.effective_to, '[]')
  ) THEN
    RAISE EXCEPTION 'rule version % overlaps an approved version of the same pack and scope', NEW.version_key
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER rule_versions_no_overlap_ck
  BEFORE INSERT OR UPDATE ON rule_versions
  FOR EACH ROW EXECUTE FUNCTION rule_versions_no_overlap();
--> statement-breakpoint
CREATE FUNCTION rule_tables_reject_truncate() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'rule tables are never truncated' USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER rule_versions_no_truncate
  BEFORE TRUNCATE ON rule_versions
  FOR EACH STATEMENT EXECUTE FUNCTION rule_tables_reject_truncate();
--> statement-breakpoint
CREATE TRIGGER rule_field_provenance_no_truncate
  BEFORE TRUNCATE ON rule_field_provenance
  FOR EACH STATEMENT EXECUTE FUNCTION rule_tables_reject_truncate();
--> statement-breakpoint
-- A pin is evidence of what applied: append-only.
CREATE FUNCTION rule_pins_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'rule_pins are append-only (% rejected)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER rule_pins_no_update_delete
  BEFORE UPDATE OR DELETE ON rule_pins
  FOR EACH ROW EXECUTE FUNCTION rule_pins_reject_change();
--> statement-breakpoint
CREATE TRIGGER rule_pins_no_truncate
  BEFORE TRUNCATE ON rule_pins
  FOR EACH STATEMENT EXECUTE FUNCTION rule_pins_reject_change();
--> statement-breakpoint
-- Sign-off: whoever entered or last changed a value cannot verify it; a verification names who
-- did it; a field of a version that left draft keeps its value hash.
CREATE FUNCTION rule_field_provenance_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_status rule_version_status;
BEGIN
  IF NEW.verification = 'verified' THEN
    IF NEW.verified_by IS NULL OR NEW.verified_at IS NULL THEN
      RAISE EXCEPTION 'a verification needs the person and the time' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.entered_by IS NOT NULL AND NEW.verified_by = NEW.entered_by
       AND (TG_OP = 'INSERT' OR OLD.verification <> 'verified') THEN
      RAISE EXCEPTION 'the person who entered a value cannot verify it' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    SELECT status INTO parent_status FROM rule_versions WHERE id = NEW.version_id;
    IF parent_status <> 'draft' AND (NEW.value_hash <> OLD.value_hash OR NEW.field <> OLD.field) THEN
      RAISE EXCEPTION 'the value of an approved version cannot change' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER rule_field_provenance_guard_ck
  BEFORE INSERT OR UPDATE ON rule_field_provenance
  FOR EACH ROW EXECUTE FUNCTION rule_field_provenance_guard();
--> statement-breakpoint
-- The application never hard-deletes any of it.
REVOKE DELETE, TRUNCATE ON rule_packs, rule_versions, rule_field_provenance, rule_pins FROM solarhr_app;
