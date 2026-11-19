-- Application role for scoped transactions (see packages/db/src/schema/_shared.ts).
-- Roles are cluster-wide; several test databases may run this at once, so tolerate a race.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'solarhr_app') THEN
    CREATE ROLE solarhr_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
EXCEPTION
  WHEN duplicate_object OR unique_violation THEN NULL;
END
$$;
--> statement-breakpoint
-- The login role must be able to SET ROLE solarhr_app. A no-op for superusers.
DO $$
BEGIN
  IF NOT pg_has_role(current_user, 'solarhr_app', 'MEMBER') THEN
    EXECUTE format('GRANT solarhr_app TO %I', current_user);
  END IF;
EXCEPTION
  WHEN duplicate_object OR unique_violation THEN NULL;
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO solarhr_app;
--> statement-breakpoint
-- Every table and sequence the migration owner creates from now on is usable by the app role.
-- Row-level security (the org_isolation policy) still decides which rows it sees.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO solarhr_app;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO solarhr_app;
