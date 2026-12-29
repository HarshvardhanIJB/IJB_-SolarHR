CREATE TABLE "automation_rule_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"needs_approval" boolean NOT NULL,
	"status" text NOT NULL,
	"decided_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_rule_versions_status_ck" CHECK ("automation_rule_versions"."status" in ('pending', 'approved', 'rejected', 'sent_back', 'withdrawn', 'superseded'))
);
--> statement-breakpoint
ALTER TABLE "automation_rule_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "automation_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"enabled_at" timestamp with time zone,
	"owner_user_id" uuid NOT NULL,
	"active_version_id" uuid,
	"last_checked_at" timestamp with time zone,
	"last_error_code" text,
	"last_error_at" timestamp with time zone,
	"capped_at" timestamp with time zone,
	"held_count" integer DEFAULT 0 NOT NULL,
	"trouble_code" text,
	"trouble_at" timestamp with time zone,
	"trouble_count" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "automation_rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "automation_run_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"outcome" text NOT NULL,
	"reason_code" text,
	"recipient_user_id" uuid,
	"delivery_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_run_actions_outcome_ck" CHECK ("automation_run_actions"."outcome" in ('done', 'skipped', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "automation_run_actions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "automation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"occurrence_key" text NOT NULL,
	"trigger_key" text NOT NULL,
	"person_id" uuid,
	"record_type" text,
	"record_id" uuid,
	"status" text DEFAULT 'done' NOT NULL,
	"detail" jsonb,
	"ran_at" timestamp with time zone NOT NULL,
	CONSTRAINT "automation_runs_status_ck" CHECK ("automation_runs"."status" in ('done', 'partial', 'failed', 'nothing', 'dropped', 'missed'))
);
--> statement-breakpoint
ALTER TABLE "automation_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "automation_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"assignee_user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"due_date" date NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"done_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_tasks_status_ck" CHECK ("automation_tasks"."status" in ('open', 'done'))
);
--> statement-breakpoint
ALTER TABLE "automation_tasks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "automation_webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"endpoint_id" uuid NOT NULL,
	"run_id" uuid,
	"event" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"response_status" integer,
	"last_error" text,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_webhook_deliveries_status_ck" CHECK ("automation_webhook_deliveries"."status" in ('queued', 'sending', 'delivered', 'failed', 'not_sent'))
);
--> statement-breakpoint
ALTER TABLE "automation_webhook_deliveries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "automation_webhook_endpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"secret_enc" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "automation_webhook_endpoints" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "automation_rule_versions" ADD CONSTRAINT "automation_rule_versions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_rule_versions" ADD CONSTRAINT "automation_rule_versions_rule_id_automation_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."automation_rules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_rules" ADD CONSTRAINT "automation_rules_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_run_actions" ADD CONSTRAINT "automation_run_actions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_run_actions" ADD CONSTRAINT "automation_run_actions_run_id_automation_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."automation_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_rule_id_automation_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."automation_rules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_version_id_automation_rule_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."automation_rule_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_tasks" ADD CONSTRAINT "automation_tasks_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_tasks" ADD CONSTRAINT "automation_tasks_rule_id_automation_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."automation_rules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_tasks" ADD CONSTRAINT "automation_tasks_run_id_automation_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."automation_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_webhook_deliveries" ADD CONSTRAINT "automation_webhook_deliveries_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_webhook_deliveries" ADD CONSTRAINT "automation_webhook_deliveries_endpoint_id_automation_webhook_endpoints_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "public"."automation_webhook_endpoints"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_webhook_deliveries" ADD CONSTRAINT "automation_webhook_deliveries_run_id_automation_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."automation_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_webhook_endpoints" ADD CONSTRAINT "automation_webhook_endpoints_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "automation_rule_versions_no_uq" ON "automation_rule_versions" USING btree ("rule_id","version");--> statement-breakpoint
CREATE INDEX "automation_rules_org_idx" ON "automation_rules" USING btree ("org_id","enabled");--> statement-breakpoint
CREATE INDEX "automation_run_actions_run_idx" ON "automation_run_actions" USING btree ("run_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_runs_occurrence_uq" ON "automation_runs" USING btree ("rule_id","occurrence_key");--> statement-breakpoint
CREATE INDEX "automation_runs_rule_idx" ON "automation_runs" USING btree ("rule_id","ran_at");--> statement-breakpoint
CREATE INDEX "automation_tasks_assignee_idx" ON "automation_tasks" USING btree ("org_id","assignee_user_id","status");--> statement-breakpoint
CREATE INDEX "automation_tasks_rule_idx" ON "automation_tasks" USING btree ("rule_id");--> statement-breakpoint
CREATE INDEX "automation_webhook_deliveries_due_idx" ON "automation_webhook_deliveries" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "automation_webhook_deliveries_endpoint_idx" ON "automation_webhook_deliveries" USING btree ("endpoint_id","created_at");--> statement-breakpoint
CREATE INDEX "automation_webhook_endpoints_org_idx" ON "automation_webhook_endpoints" USING btree ("org_id");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "automation_rule_versions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("automation_rule_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("automation_rule_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "automation_rules" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("automation_rules"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("automation_rules"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "automation_run_actions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("automation_run_actions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("automation_run_actions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "automation_runs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("automation_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("automation_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "automation_tasks" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("automation_tasks"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("automation_tasks"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "automation_webhook_deliveries" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("automation_webhook_deliveries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("automation_webhook_deliveries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "automation_webhook_endpoints" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("automation_webhook_endpoints"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("automation_webhook_endpoints"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- A version of a rule is what was checked and approved: it is never deleted, what it says never
-- changes, and one that needs a second person can only be approved from "pending".
REVOKE DELETE, TRUNCATE ON automation_rule_versions FROM solarhr_app;
--> statement-breakpoint
CREATE FUNCTION automation_rule_versions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user <> 'solarhr_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.needs_approval AND NEW.status <> 'pending' THEN
      RAISE EXCEPTION 'automation_rule_versions: a version that needs approval starts pending'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.org_id, NEW.rule_id, NEW.version, NEW.definition, NEW.needs_approval, NEW.created_by,
      NEW.created_at)
     IS DISTINCT FROM
     (OLD.org_id, OLD.rule_id, OLD.version, OLD.definition, OLD.needs_approval, OLD.created_by,
      OLD.created_at) THEN
    RAISE EXCEPTION 'automation_rule_versions: a saved version does not change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.needs_approval AND NEW.status = 'approved' AND OLD.status <> 'approved'
     AND OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'automation_rule_versions: only a waiting version is approved'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER automation_rule_versions_guard BEFORE INSERT OR UPDATE ON automation_rule_versions
  FOR EACH ROW EXECUTE FUNCTION automation_rule_versions_guard();
--> statement-breakpoint
-- The run log is a record: the app adds to it and never removes from it.
REVOKE DELETE, TRUNCATE ON automation_rules, automation_runs, automation_run_actions,
  automation_webhook_endpoints, automation_webhook_deliveries FROM solarhr_app;
--> statement-breakpoint
-- An approved rule names an endpoint, not an address: the address and the secret never change.
CREATE FUNCTION automation_webhook_endpoints_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user = 'solarhr_app'
     AND (NEW.org_id, NEW.url, NEW.secret_enc, NEW.created_by)
         IS DISTINCT FROM (OLD.org_id, OLD.url, OLD.secret_enc, OLD.created_by) THEN
    RAISE EXCEPTION 'automation_webhook_endpoints: an address does not change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER automation_webhook_endpoints_guard BEFORE UPDATE ON automation_webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION automation_webhook_endpoints_guard();
