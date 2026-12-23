ALTER TABLE "backup_document_objects" ADD COLUMN "copied_to" text;--> statement-breakpoint
ALTER TABLE "backup_document_objects" ADD COLUMN "purged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "backup_runs" ADD COLUMN "scratch_database" text;-- Backup history is never removed by the application (WP-64).
REVOKE DELETE, TRUNCATE ON backup_runs, backup_document_objects, backup_settings FROM solarhr_app;
--> statement-breakpoint
-- A finished run is never edited: only retention's mark and the cleared scratch name may change after it ends.
CREATE FUNCTION backup_runs_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'running'
     AND (to_jsonb(NEW) - ARRAY['pruned_at', 'updated_at', 'scratch_database'])
         IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['pruned_at', 'updated_at', 'scratch_database']) THEN
    RAISE EXCEPTION 'A finished backup run is never edited' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER backup_runs_guard_ck BEFORE UPDATE ON backup_runs
  FOR EACH ROW EXECUTE FUNCTION backup_runs_guard();
--> statement-breakpoint
-- A batch is never removed; its sealed rows are blanked once it is committed, rejected or abandoned, and not before.
REVOKE DELETE, TRUNCATE ON go_live_batches FROM solarhr_app;
