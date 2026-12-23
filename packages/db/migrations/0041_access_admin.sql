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
ALTER TABLE "orgs" ADD COLUMN "first_appointment_at" timestamp with time zone;--> statement-breakpoint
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
-- Roles and what they may do are reference data, written with the owner's rights (seed, reference
-- data, the exit flow's former role). The application role may only read them, so it cannot empty a
-- role of its sensitive grants (or add `*` to one) to get round the role_assignments guard below.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON roles, role_permissions FROM solarhr_app;
--> statement-breakpoint
-- A grant pattern that makes a role sensitive: it can manage users, roles, organisation settings or
-- approval workflows, or reveal a masked value. Mirrors isSensitivePattern in core.
CREATE FUNCTION access_pattern_is_sensitive(p text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT starts_with(p, 'sensitive.') OR EXISTS (
    SELECT 1 FROM (VALUES ('core.user.manage'), ('core.role.manage'), ('core.org.manage'),
                          ('approvals.workflow.manage'), ('sensitive.salary.reveal')) AS k(key)
     WHERE p = '*' OR p = k.key OR (right(p, 2) = '.*' AND starts_with(k.key, left(p, -1))))
$$;
--> statement-breakpoint
-- A role whose holders need a second user for changes to their sign-in: by its permissions, or the
-- director role (its holders approve access changes). Mirrors the reads in core.
CREATE FUNCTION access_role_is_sensitive(p_role uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM roles r
     WHERE r.id = p_role
       AND (r.key = 'director' OR EXISTS (
         SELECT 1 FROM role_permissions rp
          WHERE rp.role_id = r.id AND access_pattern_is_sensitive(rp.permission))))
$$;
--> statement-breakpoint
-- A login whose contact, state or second factor needs a second user to change: it holds (or will
-- hold) a sensitive role, or a module guards it (a helpdesk committee member).
CREATE FUNCTION access_user_is_guarded(p_org uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM account_guards g WHERE g.org_id = p_org AND g.user_id = p_user)
      OR EXISTS (
        SELECT 1
          FROM role_assignments ra
          JOIN orgs o ON o.id = ra.org_id
         WHERE ra.org_id = p_org AND ra.user_id = p_user
           AND (ra.effective_to IS NULL OR ra.effective_to >= (now() AT TIME ZONE o.timezone)::date)
           AND access_role_is_sensitive(ra.role_id))
$$;
--> statement-breakpoint
-- The login's phone number or e-mail address was changed by someone else within the last seven
-- days: a reset of its second factor (or a recovery) then needs a second user whatever its roles,
-- so one person cannot change the contact and then take the sign-in.
CREATE FUNCTION access_contact_recently_changed(p_org uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM access_changes c
     WHERE c.org_id = p_org AND c.target_user_id = p_user
       AND c.kind IN ('change_phone', 'change_email') AND c.status = 'applied'
       AND c.applied_at > now() - interval '7 days')
$$;
--> statement-breakpoint
-- The change the transaction names is of this kind, about this login, approved and not yet applied,
-- and was proposed and approved by two different people, neither of them the person concerned.
CREATE FUNCTION access_change_is_approved(p_org uuid, p_user uuid, p_change text, p_kind text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p_change IS NOT NULL AND EXISTS (
    SELECT 1 FROM access_changes c
     WHERE c.id::text = p_change AND c.org_id = p_org AND c.target_user_id = p_user
       AND c.kind::text = p_kind
       AND c.status = 'approved' AND c.applied_at IS NULL AND c.needs_second_user
       AND c.proposed_by IS NOT NULL AND c.decided_by IS NOT NULL
       AND c.decided_by <> c.proposed_by
       AND c.proposed_by <> p_user AND c.decided_by <> p_user)
$$;
--> statement-breakpoint
-- Changes the application role makes to a login. Code on the owner connection (Better Auth, the exit
-- flow, seed) is not checked here.
--  * Only Better Auth (or core's own check of the person's code) verifies a number or address, or
--    turns a second factor on; a changed number or address is unverified, so the password reset by
--    phone code never reaches the changer's number.
--  * Nobody changes their own contact, state or second factor through the application.
--  * The contact, state or second factor of a guarded login changes only under an approved change by
--    two people of the matching kind, named in the transaction setting `solarhr.access_change`; so
--    does turning off the second factor of a login whose contact changed in the last seven days.
CREATE FUNCTION users_access_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_actor text := nullif(current_setting('app.user_id', true), '');
  v_change text := nullif(current_setting('solarhr.access_change', true), '');
  v_guarded boolean;
  v_kinds text[] := ARRAY[]::text[];
  v_kind text;
BEGIN
  IF current_user <> 'solarhr_app' THEN
    RETURN NEW;
  END IF;
  IF NEW.phone_number IS DISTINCT FROM OLD.phone_number THEN
    NEW.phone_number_verified := false;
    v_kinds := v_kinds || 'change_phone'::text;
  ELSIF NEW.phone_number_verified AND NOT OLD.phone_number_verified THEN
    RAISE EXCEPTION 'users: a phone number is verified only by its owner'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    NEW.email_verified := false;
    v_kinds := v_kinds || 'change_email'::text;
  ELSIF NEW.email_verified AND NOT OLD.email_verified THEN
    RAISE EXCEPTION 'users: an address is verified only by its owner'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.two_factor_enabled AND NOT OLD.two_factor_enabled THEN
    RAISE EXCEPTION 'users: a second factor is enrolled only by its owner'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.two_factor_enabled AND NOT NEW.two_factor_enabled THEN
    v_kinds := v_kinds || 'reset_two_factor'::text;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    v_kinds := v_kinds || (CASE WHEN NEW.status = 'disabled' THEN 'disable' ELSE 'enable' END)::text;
  END IF;
  IF NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.user_type IS DISTINCT FROM OLD.user_type THEN
    RAISE EXCEPTION 'users: organisation and kind of login do not change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF cardinality(v_kinds) = 0 THEN
    RETURN NEW;
  END IF;
  IF v_actor IS NOT NULL AND v_actor = OLD.id::text THEN
    RAISE EXCEPTION 'users: nobody changes their own access'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_guarded := access_user_is_guarded(OLD.org_id, OLD.id);
  FOREACH v_kind IN ARRAY v_kinds LOOP
    IF (v_guarded OR (v_kind = 'reset_two_factor'
                      AND access_contact_recently_changed(OLD.org_id, OLD.id)))
       AND NOT access_change_is_approved(OLD.org_id, OLD.id, v_change, v_kind) THEN
      RAISE EXCEPTION 'users: this login needs a change approved by a second user'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END LOOP;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER users_access_guard BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION users_access_guard();
--> statement-breakpoint
-- The change the transaction names gives (`role_grant`, `first_appointment`) or ends (`role_remove`)
-- exactly this role for exactly this login, is approved and not yet applied, and was decided by a
-- second user (proposer and approver differ and neither is the person), or is the organisation's
-- one first appointment (by someone else).
CREATE FUNCTION access_role_change_is_approved(
  p_org uuid, p_user uuid, p_role uuid, p_change text, p_kinds text[]
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p_change IS NOT NULL AND EXISTS (
    SELECT 1 FROM access_changes c
     WHERE c.id::text = p_change AND c.org_id = p_org AND c.target_user_id = p_user
       AND c.role_id = p_role AND c.kind::text = ANY (p_kinds)
       AND c.status = 'approved' AND c.applied_at IS NULL
       AND c.proposed_by IS NOT NULL AND c.proposed_by <> p_user
       AND ((c.kind IN ('role_grant', 'role_remove') AND c.needs_second_user
             AND c.decided_by IS NOT NULL AND c.decided_by <> c.proposed_by
             AND c.decided_by <> p_user)
         OR c.kind = 'first_appointment'))
$$;
--> statement-breakpoint
-- Role assignments the application role writes. Giving a sensitive role needs an approved
-- `role_grant` (or the first appointment), changing or ending one an approved `role_remove`, named in
-- `solarhr.access_change`; any other role (the employee starter role of a new login) is free. Code
-- on the owner connection (provisioning, the exit flow, setup, seed) is not checked here.
CREATE FUNCTION role_assignments_access_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_change text := nullif(current_setting('solarhr.access_change', true), '');
BEGIN
  IF current_user = 'solarhr_app' THEN
    IF TG_OP IN ('UPDATE', 'DELETE') AND access_role_is_sensitive(OLD.role_id)
       AND NOT access_role_change_is_approved(OLD.org_id, OLD.user_id, OLD.role_id, v_change,
                                              ARRAY['role_remove']) THEN
      RAISE EXCEPTION 'role_assignments: a sensitive role changes only under an approved change by a second user'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' AND access_role_is_sensitive(NEW.role_id)
       AND NOT access_role_change_is_approved(NEW.org_id, NEW.user_id, NEW.role_id, v_change,
                                              ARRAY['role_grant', 'first_appointment']) THEN
      RAISE EXCEPTION 'role_assignments: a sensitive role is given only under an approved change by a second user'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'UPDATE' AND access_role_is_sensitive(NEW.role_id)
       AND (NEW.role_id IS DISTINCT FROM OLD.role_id OR NEW.user_id IS DISTINCT FROM OLD.user_id) THEN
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
--> statement-breakpoint
-- "First administrator, once": the moment a second person holds the administrator role in an
-- organisation, by any route (the first appointment, a two-person grant, setup, seed, any code on
-- any connection), `orgs.first_appointment_at` is set, in the statement that gave the role, and is
-- never cleared. From then on nobody appoints an administrator alone, even if the organisation drops
-- to one administrator again (an exit, a removal, a same-day removal that deletes the row).
CREATE FUNCTION access_mark_second_administrator() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM roles r WHERE r.id = NEW.role_id AND r.key = 'admin') THEN
    UPDATE orgs o SET first_appointment_at = now()
     WHERE o.id = NEW.org_id AND o.first_appointment_at IS NULL
       AND (SELECT count(DISTINCT ra.user_id)
              FROM role_assignments ra JOIN roles r ON r.id = ra.role_id
             WHERE ra.org_id = NEW.org_id AND r.key = 'admin') >= 2;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER role_assignments_mark_second_administrator
  AFTER INSERT OR UPDATE OF role_id, user_id ON role_assignments
  FOR EACH ROW EXECUTE FUNCTION access_mark_second_administrator();
--> statement-breakpoint
-- The mark, once set, is never changed or cleared, by anyone (also the owner connection): clearing it
-- would let the only administrator appoint one alone again. Setting it from empty stays allowed.
CREATE FUNCTION orgs_first_appointment_kept() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.first_appointment_at IS NOT NULL
     AND NEW.first_appointment_at IS DISTINCT FROM OLD.first_appointment_at THEN
    RAISE EXCEPTION 'orgs: the first appointment mark is never changed once set'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER orgs_first_appointment_kept BEFORE UPDATE OF first_appointment_at ON orgs
  FOR EACH ROW EXECUTE FUNCTION orgs_first_appointment_kept();
--> statement-breakpoint
-- Organisations that already had a second administrator before this migration.
UPDATE orgs o SET first_appointment_at = now()
 WHERE o.first_appointment_at IS NULL
   AND (SELECT count(DISTINCT ra.user_id)
          FROM role_assignments ra JOIN roles r ON r.id = ra.role_id
         WHERE ra.org_id = o.id AND r.key = 'admin') >= 2;
