CREATE TYPE "public"."access_change_kind" AS ENUM('login_created', 'invitation_created', 'role_grant', 'role_remove', 'first_appointment', 'disable', 'enable', 'end_sessions', 'reset_two_factor', 'change_phone', 'change_email', 'recover');--> statement-breakpoint
CREATE TYPE "public"."access_change_status" AS ENUM('pending', 'approved', 'applied', 'rejected', 'withdrawn');--> statement-breakpoint
CREATE TABLE "access_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"target_user_id" uuid NOT NULL,
	"kind" "access_change_kind" NOT NULL,
	"status" "access_change_status" NOT NULL,
	"role_id" uuid,
	"scope_type" "scope_type",
	"scope_ref" uuid,
	"role_assignment_id" uuid,
	"new_value" text,
	"reason" text,
	"needs_second_user" boolean DEFAULT false NOT NULL,
	"proposed_by" uuid,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"applied_at" timestamp with time zone,
	"approval_request_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_changes_role_ck" CHECK (("access_changes"."kind" not in ('role_grant', 'first_appointment') or ("access_changes"."role_id" is not null and "access_changes"."scope_type" is not null)) and ("access_changes"."kind" <> 'role_remove' or "access_changes"."role_assignment_id" is not null)),
	CONSTRAINT "access_changes_two_people_ck" CHECK ("access_changes"."decided_by" is null or "access_changes"."proposed_by" is null or "access_changes"."decided_by" <> "access_changes"."proposed_by"),
	CONSTRAINT "access_changes_not_own_ck" CHECK (("access_changes"."proposed_by" is null or "access_changes"."proposed_by" <> "access_changes"."target_user_id") and ("access_changes"."decided_by" is null or "access_changes"."decided_by" <> "access_changes"."target_user_id"))
);
--> statement-breakpoint
ALTER TABLE "access_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "account_guards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"source" text NOT NULL,
	"source_ref" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_guards_uq" UNIQUE("org_id","user_id","source","source_ref")
);
--> statement-breakpoint
ALTER TABLE "account_guards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "login_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_by" uuid,
	"access_change_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "login_invitations_token_uq" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "login_invitations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "access_changes" ADD CONSTRAINT "access_changes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_changes" ADD CONSTRAINT "access_changes_target_user_id_users_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_changes" ADD CONSTRAINT "access_changes_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_changes" ADD CONSTRAINT "access_changes_proposed_by_users_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_changes" ADD CONSTRAINT "access_changes_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_changes" ADD CONSTRAINT "access_changes_approval_request_id_approval_requests_id_fk" FOREIGN KEY ("approval_request_id") REFERENCES "public"."approval_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_guards" ADD CONSTRAINT "account_guards_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_guards" ADD CONSTRAINT "account_guards_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_invitations" ADD CONSTRAINT "login_invitations_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_invitations" ADD CONSTRAINT "login_invitations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_invitations" ADD CONSTRAINT "login_invitations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_invitations" ADD CONSTRAINT "login_invitations_access_change_id_access_changes_id_fk" FOREIGN KEY ("access_change_id") REFERENCES "public"."access_changes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_changes_target_idx" ON "access_changes" USING btree ("org_id","target_user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "access_changes_first_appointment_uq" ON "access_changes" USING btree ("org_id") WHERE "access_changes"."kind" = 'first_appointment';--> statement-breakpoint
CREATE INDEX "login_invitations_user_idx" ON "login_invitations" USING btree ("org_id","user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "login_invitations_change_uq" ON "login_invitations" USING btree ("access_change_id") WHERE "login_invitations"."access_change_id" is not null;--> statement-breakpoint
CREATE POLICY "org_isolation" ON "access_changes" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("access_changes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("access_changes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "account_guards" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("account_guards"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("account_guards"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "login_invitations" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("login_invitations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("login_invitations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- Access administration guards (written by hand after the generated statements).
-- Access changes, guards and invitations are written by core with the table owner's rights only.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON access_changes, account_guards FROM solarhr_app;
--> statement-breakpoint
REVOKE ALL ON login_invitations FROM solarhr_app;
--> statement-breakpoint
-- A grant pattern that makes a role sensitive: it can manage users, roles, organisation settings or
-- approval workflows, or reveal a masked value. Mirrors isSensitivePattern in core.
CREATE FUNCTION access_pattern_is_sensitive(p text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT starts_with(p, 'sensitive.') OR EXISTS (
    SELECT 1 FROM (VALUES ('core.user.manage'), ('core.role.manage'), ('core.org.manage'),
                          ('approvals.workflow.manage'), ('sensitive.salary.reveal')) AS k(key)
     WHERE p = '*' OR p = k.key OR (right(p, 2) = '.*' AND starts_with(k.key, left(p, -1))))
$$;
--> statement-breakpoint
-- A login whose contact, state or second factor needs a second user to change: it holds (or will
-- hold) a sensitive role (by its permissions, or the director role, whose holders approve access
-- changes), or a module guards it (a helpdesk committee member).
CREATE FUNCTION access_user_is_guarded(p_org uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM account_guards g WHERE g.org_id = p_org AND g.user_id = p_user)
      OR EXISTS (
        SELECT 1
          FROM role_assignments ra
          JOIN roles r ON r.id = ra.role_id
          JOIN orgs o ON o.id = ra.org_id
         WHERE ra.org_id = p_org AND ra.user_id = p_user
           AND (ra.effective_to IS NULL OR ra.effective_to >= (now() AT TIME ZONE o.timezone)::date)
           AND (r.key = 'director' OR EXISTS (
             SELECT 1 FROM role_permissions rp
              WHERE rp.role_id = r.id AND access_pattern_is_sensitive(rp.permission))))
$$;
--> statement-breakpoint
-- The change the transaction names is approved, not yet applied, about this login, and was proposed
-- and approved by two different people, neither of them the person concerned.
CREATE FUNCTION access_change_is_approved(p_org uuid, p_user uuid, p_change text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_change IS NOT NULL AND EXISTS (
    SELECT 1 FROM access_changes c
     WHERE c.id::text = p_change AND c.org_id = p_org AND c.target_user_id = p_user
       AND c.status = 'approved' AND c.applied_at IS NULL AND c.needs_second_user
       AND c.proposed_by IS NOT NULL AND c.decided_by IS NOT NULL
       AND c.decided_by <> c.proposed_by
       AND c.proposed_by <> p_user AND c.decided_by <> p_user)
$$;
--> statement-breakpoint
-- Changes the application role makes to a login. Code on the owner connection (Better Auth, the exit
-- flow, seed) is not checked here.
--  * Only Better Auth verifies a phone number or address, or turns a second factor on; a changed number
--    or address is unverified, so the password reset by phone code never reaches the changer's number.
--  * Nobody changes their own contact, state or second factor through the application.
--  * The contact, state or second factor of a guarded login changes only under an approved change by
--    two people, named in the transaction setting `solarhr.access_change`.
CREATE FUNCTION users_access_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_actor text := nullif(current_setting('app.user_id', true), '');
  v_change text := nullif(current_setting('solarhr.access_change', true), '');
BEGIN
  IF current_user <> 'solarhr_app' THEN
    RETURN NEW;
  END IF;
  IF NEW.phone_number IS DISTINCT FROM OLD.phone_number THEN
    NEW.phone_number_verified := false;
  ELSIF NEW.phone_number_verified AND NOT OLD.phone_number_verified THEN
    RAISE EXCEPTION 'users: a phone number is verified only by its owner'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    NEW.email_verified := false;
  ELSIF NEW.email_verified AND NOT OLD.email_verified THEN
    RAISE EXCEPTION 'users: an address is verified only by its owner'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.two_factor_enabled AND NOT OLD.two_factor_enabled THEN
    RAISE EXCEPTION 'users: a second factor is enrolled only by its owner'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.user_type IS DISTINCT FROM OLD.user_type THEN
    RAISE EXCEPTION 'users: organisation and kind of login do not change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.email IS NOT DISTINCT FROM OLD.email
     AND NEW.phone_number IS NOT DISTINCT FROM OLD.phone_number
     AND NEW.status IS NOT DISTINCT FROM OLD.status
     AND NEW.two_factor_enabled IS NOT DISTINCT FROM OLD.two_factor_enabled THEN
    RETURN NEW;
  END IF;
  IF v_actor IS NOT NULL AND v_actor = OLD.id::text THEN
    RAISE EXCEPTION 'users: nobody changes their own access'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF access_user_is_guarded(OLD.org_id, OLD.id)
     AND NOT access_change_is_approved(OLD.org_id, OLD.id, v_change) THEN
    RAISE EXCEPTION 'users: this login needs a change approved by a second user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER users_access_guard BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION users_access_guard();
--> statement-breakpoint
-- A role whose holders need a second user for changes to their sign-in: by its permissions, or the
-- director role (its holders approve access changes). Mirrors the reads in core.
CREATE FUNCTION access_role_is_sensitive(p_role uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM roles r
     WHERE r.id = p_role
       AND (r.key = 'director' OR EXISTS (
         SELECT 1 FROM role_permissions rp
          WHERE rp.role_id = r.id AND access_pattern_is_sensitive(rp.permission))))
$$;
--> statement-breakpoint
-- The change the transaction names gives or ends exactly this role for exactly this login, is
-- approved and not yet applied, and was decided by a second user (proposer and approver differ and
-- neither is the person) or is the organisation's one first appointment (by someone else).
CREATE FUNCTION access_role_change_is_approved(p_org uuid, p_user uuid, p_role uuid, p_change text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_change IS NOT NULL AND EXISTS (
    SELECT 1 FROM access_changes c
     WHERE c.id::text = p_change AND c.org_id = p_org AND c.target_user_id = p_user
       AND c.role_id = p_role AND c.status = 'approved' AND c.applied_at IS NULL
       AND c.proposed_by IS NOT NULL AND c.proposed_by <> p_user
       AND ((c.kind IN ('role_grant', 'role_remove') AND c.needs_second_user
             AND c.decided_by IS NOT NULL AND c.decided_by <> c.proposed_by
             AND c.decided_by <> p_user)
         OR c.kind = 'first_appointment'))
$$;
--> statement-breakpoint
-- Role assignments the application role writes. Giving, changing or ending a sensitive role needs an
-- approved change named in `solarhr.access_change` (see above); any other role (the employee starter
-- role of a new login) is free. Code on the owner connection (provisioning, the exit flow, setup,
-- seed) is not checked here.
CREATE FUNCTION role_assignments_access_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_change text := nullif(current_setting('solarhr.access_change', true), '');
BEGIN
  IF current_user = 'solarhr_app' THEN
    IF TG_OP IN ('UPDATE', 'DELETE') AND access_role_is_sensitive(OLD.role_id)
       AND NOT access_role_change_is_approved(OLD.org_id, OLD.user_id, OLD.role_id, v_change) THEN
      RAISE EXCEPTION 'role_assignments: a sensitive role changes only under an approved change by a second user'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') AND access_role_is_sensitive(NEW.role_id)
       AND NOT access_role_change_is_approved(NEW.org_id, NEW.user_id, NEW.role_id, v_change) THEN
      RAISE EXCEPTION 'role_assignments: a sensitive role is given only under an approved change by a second user'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER role_assignments_access_guard BEFORE INSERT OR UPDATE OR DELETE ON role_assignments
  FOR EACH ROW EXECUTE FUNCTION role_assignments_access_guard();
