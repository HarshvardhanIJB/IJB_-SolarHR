-- The approval trail is append-only for everyone, like audit_log.
CREATE FUNCTION approval_actions_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'approval_actions is append-only (% rejected)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER approval_actions_no_update_delete
  BEFORE UPDATE OR DELETE ON approval_actions
  FOR EACH ROW EXECUTE FUNCTION approval_actions_reject_change();
--> statement-breakpoint
CREATE TRIGGER approval_actions_no_truncate
  BEFORE TRUNCATE ON approval_actions
  FOR EACH STATEMENT EXECUTE FUNCTION approval_actions_reject_change();
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON approval_actions FROM solarhr_app;
--> statement-breakpoint
-- The delivery log only grows.
REVOKE UPDATE, DELETE, TRUNCATE ON notification_delivery_attempts FROM solarhr_app;
