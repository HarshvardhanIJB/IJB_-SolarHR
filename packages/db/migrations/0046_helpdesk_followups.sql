-- >>> WP-53 follow-ups (hand-written SQL: keep this block together when renumbering at a join) >>>
-- 1. Backups: the one list of confidential attachments a backup may ask for. The attachments table is
--    restricted, so the backup's system session reads nothing from it. This function answers that
--    session only (no signed-in user set on the connection) and only for its organisation, and gives
--    nothing but each file's random storage key, size and checksum: no matter, party, name or date.
CREATE FUNCTION conf_backup_objects() RETURNS TABLE (storage_key text, size_bytes integer, sha256 text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.storage_key, a.size_bytes, a.sha256
    FROM case_attachments a
   WHERE a.org_id = nullif(current_setting('app.org_id', true), '')::uuid
     AND nullif(current_setting('app.user_id', true), '') IS NULL
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION conf_backup_objects() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION conf_backup_objects() TO solarhr_app;
--> statement-breakpoint
-- 2. Guarded logins: whoever sits on a committee, the external member too, is a guarded login for as
--    long as they sit (a change to their contact, state or second factor, and a recovery, needs a
--    second user). The guard starts and ends with the membership row itself, whatever wrote it. The
--    application role cannot write the guards table, so nobody lifts one alone.
CREATE FUNCTION committee_members_guard_login() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.left_at IS NULL THEN
      INSERT INTO account_guards (org_id, user_id, source, source_ref)
      VALUES (NEW.org_id, NEW.user_id, 'helpdesk.committee', NEW.committee_id::text)
      ON CONFLICT DO NOTHING;
    END IF;
  ELSIF OLD.left_at IS NULL AND NEW.left_at IS NOT NULL THEN
    DELETE FROM account_guards
     WHERE org_id = OLD.org_id AND user_id = OLD.user_id
       AND source = 'helpdesk.committee' AND source_ref = OLD.committee_id::text;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER committee_members_guard_login_ck AFTER INSERT OR UPDATE ON committee_members
  FOR EACH ROW EXECUTE FUNCTION committee_members_guard_login();
--> statement-breakpoint
-- Everyone who sits now.
INSERT INTO account_guards (org_id, user_id, source, source_ref)
SELECT m.org_id, m.user_id, 'helpdesk.committee', m.committee_id::text
  FROM committee_members m
 WHERE m.left_at IS NULL
ON CONFLICT DO NOTHING;
-- <<< end of WP-53 follow-ups <<<
