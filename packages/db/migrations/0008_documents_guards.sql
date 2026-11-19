-- Document versions are immutable: only `purged_at` may be set, once, when a purge is confirmed.
CREATE FUNCTION document_versions_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.purged_at IS NULL
     AND NEW.purged_at IS NOT NULL
     AND (to_jsonb(NEW) - 'purged_at') = (to_jsonb(OLD) - 'purged_at') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'document_versions are immutable (% rejected)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER document_versions_immutable
  BEFORE UPDATE OR DELETE ON document_versions
  FOR EACH ROW EXECUTE FUNCTION document_versions_guard();
--> statement-breakpoint
CREATE TRIGGER document_versions_no_truncate
  BEFORE TRUNCATE ON document_versions
  FOR EACH STATEMENT EXECUTE FUNCTION document_versions_guard();
--> statement-breakpoint
-- Signatures are evidence: append-only for everyone.
CREATE FUNCTION signatures_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'signatures are append-only (% rejected)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER signatures_no_update_delete
  BEFORE UPDATE OR DELETE ON signatures
  FOR EACH ROW EXECUTE FUNCTION signatures_reject_change();
--> statement-breakpoint
CREATE TRIGGER signatures_no_truncate
  BEFORE TRUNCATE ON signatures
  FOR EACH STATEMENT EXECUTE FUNCTION signatures_reject_change();
--> statement-breakpoint
-- A template version whose status is not 'draft' is frozen: content cannot change, and it cannot
-- be deleted. Status, publication and retirement stamps may still move.
CREATE FUNCTION template_versions_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'a template version that left draft cannot be deleted'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'draft'
     AND (to_jsonb(NEW) - 'status' - 'published_at' - 'published_by' - 'retired_at' - 'updated_at' - 'updated_by')
         <> (to_jsonb(OLD) - 'status' - 'published_at' - 'published_by' - 'retired_at' - 'updated_at' - 'updated_by') THEN
    RAISE EXCEPTION 'template version % is frozen', OLD.id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER template_versions_frozen
  BEFORE UPDATE OR DELETE ON document_template_versions
  FOR EACH ROW EXECUTE FUNCTION template_versions_guard();
--> statement-breakpoint
-- Nothing in the document store is ever hard-deleted by the application: removal is a status
-- change, and purging marks versions after the object is gone.
REVOKE DELETE, TRUNCATE ON documents, document_versions, signatures, generated_documents, import_runs, document_reminders FROM solarhr_app;
--> statement-breakpoint
REVOKE UPDATE ON signatures, generated_documents, import_runs FROM solarhr_app;
