-- Audit log is append-only for everyone, including the owner connection.
CREATE FUNCTION audit_log_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only (% rejected)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER audit_log_no_update_delete
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_reject_change();
--> statement-breakpoint
CREATE TRIGGER audit_log_no_truncate
  BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_reject_change();
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM solarhr_app;
--> statement-breakpoint
-- Auth secrets are never reachable from scoped application code.
REVOKE ALL ON sessions, accounts, verifications, two_factors, rate_limits FROM solarhr_app;
--> statement-breakpoint
-- Users are created by the auth layer and never deleted.
REVOKE INSERT, DELETE ON users FROM solarhr_app;
--> statement-breakpoint
REVOKE INSERT, DELETE ON orgs FROM solarhr_app;
--> statement-breakpoint
-- Better Auth does not know about org_id: copy it from the user for user-owned auth rows.
CREATE FUNCTION auth_row_org_from_user() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.org_id IS NULL THEN
    SELECT u.org_id INTO NEW.org_id FROM users u WHERE u.id = NEW.user_id;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER sessions_org_from_user BEFORE INSERT ON sessions
  FOR EACH ROW EXECUTE FUNCTION auth_row_org_from_user();
--> statement-breakpoint
CREATE TRIGGER accounts_org_from_user BEFORE INSERT ON accounts
  FOR EACH ROW EXECUTE FUNCTION auth_row_org_from_user();
--> statement-breakpoint
CREATE TRIGGER two_factors_org_from_user BEFORE INSERT ON two_factors
  FOR EACH ROW EXECUTE FUNCTION auth_row_org_from_user();
