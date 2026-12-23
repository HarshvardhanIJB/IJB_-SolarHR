CREATE TABLE "case_access_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"granted_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "case_access_grants_uq" UNIQUE("case_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "case_access_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "case_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"audience" text NOT NULL,
	"author_user_id" uuid NOT NULL,
	"recipient_user_id" uuid,
	"file_name" text NOT NULL,
	"media_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "case_attachments_audience_ck" CHECK ("case_attachments"."audience" in ('committee', 'complainant', 'respondent')),
	CONSTRAINT "case_attachments_recipient_ck" CHECK (("case_attachments"."audience" = 'respondent') = ("case_attachments"."recipient_user_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "case_attachments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "case_conflicts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"declared_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "case_conflicts_uq" UNIQUE("case_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "case_conflicts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "case_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "case_entries_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"audience" text NOT NULL,
	"author_user_id" uuid NOT NULL,
	"recipient_user_id" uuid,
	"body" text NOT NULL,
	"data" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "case_entries_kind_ck" CHECK ("case_entries"."kind" in ('statement', 'reply', 'decision', 'notice', 'stage', 'note', 'conflict', 'access', 'appeal')),
	CONSTRAINT "case_entries_audience_ck" CHECK ("case_entries"."audience" in ('committee', 'complainant', 'respondent')),
	CONSTRAINT "case_entries_recipient_ck" CHECK (("case_entries"."audience" = 'respondent') = ("case_entries"."recipient_user_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "case_entries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "case_parties" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	"served_at" timestamp with time zone,
	"served_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "case_parties_uq" UNIQUE("case_id","user_id"),
	CONSTRAINT "case_parties_role_ck" CHECK ("case_parties"."role" in ('complainant', 'respondent', 'named')),
	CONSTRAINT "case_parties_served_ck" CHECK ("case_parties"."served_at" is null or "case_parties"."role" = 'respondent')
);
--> statement-breakpoint
ALTER TABLE "case_parties" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "case_state" (
	"case_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"stage_started_on" date NOT NULL,
	"raised_on" date NOT NULL,
	"incident_on" date,
	"filed_late" boolean DEFAULT false NOT NULL,
	"about_manager" boolean DEFAULT false NOT NULL,
	"presiding_named" boolean DEFAULT false NOT NULL,
	"appeal_used" boolean DEFAULT false NOT NULL,
	"closed_on" date,
	"escalated_for" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "case_state" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "committee_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"committee_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"user_id" uuid NOT NULL,
	"member_role" text DEFAULT 'member' NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"proposed_by" uuid NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "committee_changes_kind_ck" CHECK ("committee_changes"."kind" in ('add', 'remove')),
	CONSTRAINT "committee_changes_role_ck" CHECK ("committee_changes"."member_role" in ('presiding', 'member', 'external')),
	CONSTRAINT "committee_changes_status_ck" CHECK ("committee_changes"."status" in ('pending', 'approved', 'rejected', 'withdrawn')),
	CONSTRAINT "committee_changes_not_self_ck" CHECK ("committee_changes"."proposed_by" <> "committee_changes"."user_id"),
	CONSTRAINT "committee_changes_decider_ck" CHECK ("committee_changes"."decided_by" is null or ("committee_changes"."decided_by" <> "committee_changes"."proposed_by" and "committee_changes"."decided_by" <> "committee_changes"."user_id"))
);
--> statement-breakpoint
ALTER TABLE "committee_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "committee_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"committee_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"left_at" timestamp with time zone,
	"change_id" uuid NOT NULL,
	CONSTRAINT "committee_members_change_uq" UNIQUE("change_id"),
	CONSTRAINT "committee_members_role_ck" CHECK ("committee_members"."role" in ('presiding', 'member', 'external'))
);
--> statement-breakpoint
ALTER TABLE "committee_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "committees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "committees_kind_uq" UNIQUE("org_id","kind"),
	CONSTRAINT "committees_kind_ck" CHECK ("committees"."kind" in ('grievance', 'posh'))
);
--> statement-breakpoint
ALTER TABLE "committees" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "confidential_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"committee_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"reference" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "confidential_cases_reference_uq" UNIQUE("org_id","reference"),
	CONSTRAINT "confidential_cases_kind_ck" CHECK ("confidential_cases"."kind" in ('grievance', 'posh'))
);
--> statement-breakpoint
ALTER TABLE "confidential_cases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "helpdesk_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"category_id" uuid NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"subject" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"requester_user_id" uuid NOT NULL,
	"owner_user_id" uuid,
	"opened_at" timestamp with time zone NOT NULL,
	"first_response_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"waiting_since" timestamp with time zone,
	"paused_minutes" integer DEFAULT 0 NOT NULL,
	"first_response_minutes" integer,
	"resolution_minutes" integer,
	"reopened_count" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "helpdesk_cases_reference_uq" UNIQUE("org_id","reference"),
	CONSTRAINT "helpdesk_cases_status_ck" CHECK ("helpdesk_cases"."status" in ('open', 'waiting_employee', 'resolved', 'closed')),
	CONSTRAINT "helpdesk_cases_priority_ck" CHECK ("helpdesk_cases"."priority" in ('low', 'normal', 'high', 'urgent'))
);
--> statement-breakpoint
ALTER TABLE "helpdesk_cases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "helpdesk_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"owner_role_key" text NOT NULL,
	"sensitive" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 100 NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "helpdesk_categories_key_uq" UNIQUE("org_id","key")
);
--> statement-breakpoint
ALTER TABLE "helpdesk_categories" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "helpdesk_category_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"priority" text NOT NULL,
	"first_response_hours" integer NOT NULL,
	"resolution_hours" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "helpdesk_category_targets_uq" UNIQUE("category_id","priority"),
	CONSTRAINT "helpdesk_category_targets_priority_ck" CHECK ("helpdesk_category_targets"."priority" in ('low', 'normal', 'high', 'urgent')),
	CONSTRAINT "helpdesk_category_targets_hours_ck" CHECK ("helpdesk_category_targets"."first_response_hours" > 0 and "helpdesk_category_targets"."resolution_hours" >= "helpdesk_category_targets"."first_response_hours")
);
--> statement-breakpoint
ALTER TABLE "helpdesk_category_targets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "helpdesk_faq" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"category_id" uuid,
	"keywords" text DEFAULT '' NOT NULL,
	"published" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "helpdesk_faq" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "helpdesk_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"author_user_id" uuid,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "helpdesk_messages_kind_ck" CHECK ("helpdesk_messages"."kind" in ('public', 'internal', 'system'))
);
--> statement-breakpoint
ALTER TABLE "helpdesk_messages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_access_grants" ADD CONSTRAINT "case_access_grants_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_access_grants" ADD CONSTRAINT "case_access_grants_case_id_confidential_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."confidential_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_attachments" ADD CONSTRAINT "case_attachments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_attachments" ADD CONSTRAINT "case_attachments_case_id_confidential_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."confidential_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_conflicts" ADD CONSTRAINT "case_conflicts_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_conflicts" ADD CONSTRAINT "case_conflicts_case_id_confidential_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."confidential_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_entries" ADD CONSTRAINT "case_entries_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_entries" ADD CONSTRAINT "case_entries_case_id_confidential_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."confidential_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_parties" ADD CONSTRAINT "case_parties_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_parties" ADD CONSTRAINT "case_parties_case_id_confidential_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."confidential_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_state" ADD CONSTRAINT "case_state_case_id_confidential_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."confidential_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_state" ADD CONSTRAINT "case_state_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "committee_changes" ADD CONSTRAINT "committee_changes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "committee_changes" ADD CONSTRAINT "committee_changes_committee_id_committees_id_fk" FOREIGN KEY ("committee_id") REFERENCES "public"."committees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "committee_members" ADD CONSTRAINT "committee_members_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "committee_members" ADD CONSTRAINT "committee_members_committee_id_committees_id_fk" FOREIGN KEY ("committee_id") REFERENCES "public"."committees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "committee_members" ADD CONSTRAINT "committee_members_change_id_committee_changes_id_fk" FOREIGN KEY ("change_id") REFERENCES "public"."committee_changes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "committees" ADD CONSTRAINT "committees_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidential_cases" ADD CONSTRAINT "confidential_cases_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidential_cases" ADD CONSTRAINT "confidential_cases_committee_id_committees_id_fk" FOREIGN KEY ("committee_id") REFERENCES "public"."committees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_cases" ADD CONSTRAINT "helpdesk_cases_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_cases" ADD CONSTRAINT "helpdesk_cases_category_id_helpdesk_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."helpdesk_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_categories" ADD CONSTRAINT "helpdesk_categories_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_category_targets" ADD CONSTRAINT "helpdesk_category_targets_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_category_targets" ADD CONSTRAINT "helpdesk_category_targets_category_id_helpdesk_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."helpdesk_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_faq" ADD CONSTRAINT "helpdesk_faq_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_faq" ADD CONSTRAINT "helpdesk_faq_category_id_helpdesk_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."helpdesk_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_messages" ADD CONSTRAINT "helpdesk_messages_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_messages" ADD CONSTRAINT "helpdesk_messages_case_id_helpdesk_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."helpdesk_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "case_attachments_case_idx" ON "case_attachments" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "case_entries_case_idx" ON "case_entries" USING btree ("case_id","created_at");--> statement-breakpoint
CREATE INDEX "case_parties_user_idx" ON "case_parties" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "case_parties_one_complainant_uq" ON "case_parties" USING btree ("case_id") WHERE "case_parties"."role" = 'complainant';--> statement-breakpoint
CREATE INDEX "case_state_stage_idx" ON "case_state" USING btree ("org_id","stage");--> statement-breakpoint
CREATE INDEX "committee_changes_idx" ON "committee_changes" USING btree ("org_id","committee_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "committee_members_current_uq" ON "committee_members" USING btree ("committee_id","user_id") WHERE "committee_members"."left_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "committee_members_presiding_uq" ON "committee_members" USING btree ("committee_id") WHERE "committee_members"."left_at" is null and "committee_members"."role" = 'presiding';--> statement-breakpoint
CREATE INDEX "committee_members_user_idx" ON "committee_members" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE INDEX "confidential_cases_committee_idx" ON "confidential_cases" USING btree ("org_id","committee_id");--> statement-breakpoint
CREATE INDEX "helpdesk_cases_requester_idx" ON "helpdesk_cases" USING btree ("org_id","requester_user_id","opened_at");--> statement-breakpoint
CREATE INDEX "helpdesk_cases_queue_idx" ON "helpdesk_cases" USING btree ("org_id","status","category_id");--> statement-breakpoint
CREATE INDEX "helpdesk_faq_idx" ON "helpdesk_faq" USING btree ("org_id","published");--> statement-breakpoint
CREATE INDEX "helpdesk_messages_case_idx" ON "helpdesk_messages" USING btree ("case_id","created_at");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "case_access_grants" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("case_access_grants"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("case_access_grants"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "case_attachments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("case_attachments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("case_attachments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "case_conflicts" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("case_conflicts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("case_conflicts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "case_entries" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("case_entries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("case_entries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "case_parties" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("case_parties"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("case_parties"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "case_state" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("case_state"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("case_state"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "committee_changes" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("committee_changes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("committee_changes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "committee_members" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("committee_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("committee_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "committees" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("committees"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("committees"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "confidential_cases" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("confidential_cases"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("confidential_cases"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "helpdesk_cases" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("helpdesk_cases"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("helpdesk_cases"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "helpdesk_categories" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("helpdesk_categories"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("helpdesk_categories"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "helpdesk_category_targets" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("helpdesk_category_targets"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("helpdesk_category_targets"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "helpdesk_faq" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("helpdesk_faq"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("helpdesk_faq"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "helpdesk_messages" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("helpdesk_messages"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("helpdesk_messages"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
--> statement-breakpoint
-- Restricted matters of WP-53 (hand-written, appended after the generated part).
-- A confidential matter (a grievance or a complaint of sexual harassment) is read only by its parties and by the current
-- members of its committee. This is enforced here, in the database, whatever a service forgets: every table of a matter
-- carries RESTRICTIVE policies that call the functions below, which read the signed-in user from `app.user_id` (set by
-- withScope). They are STABLE; those that must see the whole table whatever the caller may see are SECURITY DEFINER with
-- an explicit search_path. Each takes a case id and answers yes or no about the current user only, so they cannot be used
-- to look at anybody else. With `app.user_id` unset every function answers no, so every restricted table returns no row
-- and refuses every write (fail closed). The owner connection bypasses row-level security: only the daily sweep uses it.
CREATE FUNCTION conf_uid() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;
--> statement-breakpoint
CREATE FUNCTION conf_org() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;
--> statement-breakpoint
-- The members who may read a matter, whoever asks: current members of its committee who joined before it was raised (or
-- were let in by the presiding member), are not a party to it (the person who raised it included) and have not declared
-- a conflict. Not callable by the application role: the functions below answer about the caller only.
CREATE FUNCTION conf_readers_of(p_case uuid) RETURNS TABLE (user_id uuid, role text, joined_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT m.user_id, m.role, m.joined_at
  FROM public.confidential_cases c
  JOIN public.committee_members m ON m.committee_id = c.committee_id AND m.org_id = c.org_id
  WHERE c.id = p_case
    AND m.left_at IS NULL
    AND (m.joined_at <= c.created_at
         OR EXISTS (SELECT 1 FROM public.case_access_grants g WHERE g.case_id = c.id AND g.user_id = m.user_id))
    AND NOT EXISTS (SELECT 1 FROM public.case_parties p WHERE p.case_id = c.id AND p.user_id = m.user_id)
    AND NOT EXISTS (SELECT 1 FROM public.case_conflicts k WHERE k.case_id = c.id AND k.user_id = m.user_id)
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION conf_readers_of(uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION conf_is_reader(p_case uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.confidential_cases c WHERE c.id = p_case AND c.org_id = public.conf_org())
    AND EXISTS (SELECT 1 FROM public.conf_readers_of(p_case) r WHERE r.user_id = public.conf_uid())
$$;
--> statement-breakpoint
CREATE FUNCTION conf_is_complainant(p_case uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.case_parties p
    WHERE p.case_id = p_case AND p.org_id = public.conf_org() AND p.user_id = public.conf_uid()
      AND p.role = 'complainant'
  )
$$;
--> statement-breakpoint
-- The person complained about, once the matter has been served on them; and when.
CREATE FUNCTION conf_served_at(p_case uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p.served_at FROM public.case_parties p
  WHERE p.case_id = p_case AND p.org_id = public.conf_org() AND p.user_id = public.conf_uid()
    AND p.role = 'respondent' AND p.served_at IS NOT NULL
$$;
--> statement-breakpoint
CREATE FUNCTION conf_is_served(p_case uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT public.conf_served_at(p_case) IS NOT NULL $$;
--> statement-breakpoint
CREATE FUNCTION conf_can_see(p_case uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT public.conf_is_reader(p_case) OR public.conf_is_complainant(p_case) OR public.conf_is_served(p_case)
$$;
--> statement-breakpoint
-- A header with nobody yet in it, made in this very transaction: the moment of raising, when the person adds themselves
-- as the one who raised it. It answers nothing about a matter raised earlier.
CREATE FUNCTION conf_case_open(p_case uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.confidential_cases c
    WHERE c.id = p_case AND c.org_id = public.conf_org() AND c.created_at = now()
  ) AND NOT EXISTS (SELECT 1 FROM public.case_parties p WHERE p.case_id = p_case)
$$;
--> statement-breakpoint
-- Who can read a matter, by id: answered only to the person who raised it and to those who can read it themselves.
CREATE FUNCTION conf_reader_ids(p_case uuid) RETURNS TABLE (user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.user_id FROM public.conf_readers_of(p_case) r
  WHERE (public.conf_is_complainant(p_case) OR public.conf_is_reader(p_case))
    AND EXISTS (SELECT 1 FROM public.confidential_cases c WHERE c.id = p_case AND c.org_id = public.conf_org())
$$;
--> statement-breakpoint
-- Whoever holds the presiding member's powers in this matter: the presiding member if they can read it, else the
-- longest-serving member who can.
CREATE FUNCTION conf_is_acting_presider(p_case uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT public.conf_uid() IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.confidential_cases c WHERE c.id = p_case AND c.org_id = public.conf_org())
    AND public.conf_uid() = (
      SELECT r.user_id FROM public.conf_readers_of(p_case) r
      ORDER BY (r.role = 'presiding') DESC, r.joined_at, r.user_id LIMIT 1
    )
$$;
--> statement-breakpoint
-- Tells the readers that something was written, without showing the caller who they are: the notification text is the
-- one fixed sentence of the confidential event (kept equal to it by a test). Only the person who raised the matter, a
-- served respondent or a reader may ask.
CREATE FUNCTION conf_ping_readers(p_case uuid) RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH ins AS (
    INSERT INTO public.notifications (org_id, user_id, event_key, title, body, link)
    SELECT public.conf_org(), r.user_id, 'helpdesk.confidential.update',
           'An update in a confidential matter',
           'There is an update in a confidential matter. Open the confidential area to read it.',
           '{"path": "/staff/confidential"}'::jsonb
    FROM public.conf_readers_of(p_case) r
    WHERE public.conf_can_see(p_case)
      AND r.user_id <> public.conf_uid()
      AND EXISTS (SELECT 1 FROM public.users u WHERE u.id = r.user_id AND u.status = 'active')
    RETURNING 1
  )
  SELECT count(*)::int FROM ins
$$;
--> statement-breakpoint
-- The person complained about is served, and an entry addressed to them is written after that and not before.
CREATE FUNCTION conf_recipient_ok(p_case uuid, p_recipient uuid, p_at timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.case_parties p
    WHERE p.case_id = p_case AND p.org_id = public.conf_org() AND p.user_id = p_recipient
      AND p.role = 'respondent' AND p.served_at IS NOT NULL AND p_at >= p.served_at
  )
$$;
--> statement-breakpoint
CREATE FUNCTION conf_matter_withdrawn(p_case uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.case_state s WHERE s.case_id = p_case AND s.stage = 'withdrawn')
$$;
--> statement-breakpoint
-- A decision addressed to the caller has been served, and they have or have not already appealed (about the caller only).
CREATE FUNCTION conf_decision_served(p_case uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT public.conf_is_served(p_case) AND EXISTS (
    SELECT 1 FROM public.case_entries e
    WHERE e.case_id = p_case AND e.org_id = public.conf_org() AND e.kind = 'decision'
      AND e.audience = 'respondent' AND e.recipient_user_id = public.conf_uid()
  )
$$;
--> statement-breakpoint
CREATE FUNCTION conf_has_appealed(p_case uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT public.conf_can_see(p_case) AND EXISTS (
    SELECT 1 FROM public.case_entries e
    WHERE e.case_id = p_case AND e.org_id = public.conf_org() AND e.kind = 'appeal' AND e.author_user_id = public.conf_uid()
  )
$$;
--> statement-breakpoint
-- What a row written in a matter shows to the current user: the committee reads everything; the writer reads their own
-- words; the person who raised it reads what is addressed to them; a served respondent reads only what is addressed to
-- THEM and was written after the matter was served on them.
CREATE FUNCTION conf_entry_ok(p_case uuid, p_audience text, p_author uuid, p_recipient uuid, p_at timestamptz) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT public.conf_is_reader(p_case)
    OR (p_author = public.conf_uid() AND public.conf_can_see(p_case))
    OR (p_audience = 'complainant' AND public.conf_is_complainant(p_case))
    OR (p_audience = 'respondent' AND p_recipient = public.conf_uid() AND p_at >= public.conf_served_at(p_case))
$$;
--> statement-breakpoint
-- What each kind of party may write: the committee its notes, notices, decisions, appeals it records and stage changes
-- (to a respondent only after service); the person who raised it their statements, a note and a stage (withdrawal,
-- appeal) addressed to themselves and the committee; the served respondent a reply, and one appeal once a decision has
-- been served on them, addressed to themselves and the committee, never to a withdrawn matter. Never in another's name.
CREATE FUNCTION conf_entry_write_ok(p_case uuid, p_audience text, p_author uuid, p_kind text, p_recipient uuid, p_at timestamptz) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT p_author = public.conf_uid() AND (
    (public.conf_is_reader(p_case)
      AND p_kind IN ('note', 'notice', 'decision', 'stage', 'conflict', 'access', 'appeal')
      AND (p_audience <> 'respondent' OR public.conf_recipient_ok(p_case, p_recipient, p_at)))
    OR (public.conf_is_complainant(p_case) AND p_audience = 'complainant' AND p_kind IN ('statement', 'note', 'stage'))
    OR (public.conf_is_served(p_case) AND p_audience = 'respondent' AND p_recipient = public.conf_uid()
        AND p_at >= public.conf_served_at(p_case) AND NOT public.conf_matter_withdrawn(p_case)
        AND (p_kind = 'reply'
             OR (p_kind = 'appeal' AND public.conf_decision_served(p_case) AND NOT public.conf_has_appealed(p_case))))
  )
$$;
--> statement-breakpoint
CREATE FUNCTION conf_file_write_ok(p_case uuid, p_audience text, p_author uuid, p_recipient uuid, p_at timestamptz) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT p_author = public.conf_uid() AND (
    (public.conf_is_reader(p_case) AND (p_audience <> 'respondent' OR public.conf_recipient_ok(p_case, p_recipient, p_at)))
    OR (public.conf_is_complainant(p_case) AND p_audience = 'complainant')
    OR (public.conf_is_served(p_case) AND p_audience = 'respondent' AND p_recipient = public.conf_uid()
        AND p_at >= public.conf_served_at(p_case) AND NOT public.conf_matter_withdrawn(p_case))
  )
$$;
--> statement-breakpoint
-- Would leaving (a member leaving the committee, or declaring a conflict) take away the last reader of an open matter?
CREATE FUNCTION conf_orphans_case(p_case uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.case_state s WHERE s.case_id = p_case AND s.stage NOT IN ('closed', 'withdrawn'))
    AND EXISTS (SELECT 1 FROM public.conf_readers_of(p_case) r WHERE r.user_id = p_user)
    AND NOT EXISTS (SELECT 1 FROM public.conf_readers_of(p_case) r WHERE r.user_id <> p_user)
$$;
--> statement-breakpoint
CREATE FUNCTION conf_would_orphan(p_committee uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.confidential_cases c
    WHERE c.committee_id = p_committee AND public.conf_orphans_case(c.id, p_user)
  )
$$;
--> statement-breakpoint
-- Audit entries written under `confidential.*` carry the matter's id as their entity id: the committee reads them, and
-- whoever wrote an entry reads that entry (the writer's INSERT .. RETURNING needs it). Nobody else, HR and the
-- administrator included.
CREATE FUNCTION conf_audit_ok(p_entity text, p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT (p_actor IS NOT NULL AND p_actor = public.conf_uid())
    OR CASE WHEN p_entity ~ '^[0-9a-fA-F-]{36}$' THEN public.conf_is_reader(p_entity::uuid) ELSE false END
$$;
--> statement-breakpoint
-- Every other audit row costs nothing: the CASE never calls the function for them.
CREATE POLICY "confidential_audit" ON "audit_log" AS RESTRICTIVE FOR SELECT TO "solarhr_app" USING (CASE WHEN "audit_log"."entity_type" LIKE 'confidential.%' THEN conf_audit_ok("audit_log"."entity_id", "audit_log"."actor_user_id") ELSE true END);
--> statement-breakpoint
-- confidential_cases: the header carries no identity. Anyone signed in may start one (it is raised by adding yourself to it
-- as the person who raised it, which only an empty header made in this transaction allows); nobody updates one.
CREATE POLICY "restricted_select" ON "confidential_cases" AS RESTRICTIVE FOR SELECT TO "solarhr_app" USING (conf_can_see("confidential_cases"."id"));
--> statement-breakpoint
CREATE POLICY "restricted_insert" ON "confidential_cases" AS RESTRICTIVE FOR INSERT TO "solarhr_app" WITH CHECK (conf_uid() IS NOT NULL);
--> statement-breakpoint
-- case_state: the person who raised it and the committee. Never the person complained about.
CREATE POLICY "restricted_select" ON "case_state" AS RESTRICTIVE FOR SELECT TO "solarhr_app" USING (conf_is_reader("case_state"."case_id") OR conf_is_complainant("case_state"."case_id"));
--> statement-breakpoint
CREATE POLICY "restricted_insert" ON "case_state" AS RESTRICTIVE FOR INSERT TO "solarhr_app" WITH CHECK (conf_is_complainant("case_state"."case_id") AND "case_state"."escalated_for" IS NULL);
--> statement-breakpoint
CREATE POLICY "restricted_update" ON "case_state" AS RESTRICTIVE FOR UPDATE TO "solarhr_app" USING (conf_is_reader("case_state"."case_id") OR conf_is_complainant("case_state"."case_id")) WITH CHECK (conf_is_reader("case_state"."case_id") OR conf_is_complainant("case_state"."case_id"));
--> statement-breakpoint
-- case_parties: each party row is read by that party (a respondent once served) and by the committee. The person who raised
-- it adds themselves to an empty header; afterwards they or the committee add the others, never already served.
CREATE POLICY "restricted_select" ON "case_parties" AS RESTRICTIVE FOR SELECT TO "solarhr_app" USING (conf_is_reader("case_parties"."case_id") OR ("case_parties"."user_id" = conf_uid() AND ("case_parties"."role" = 'complainant' OR "case_parties"."served_at" IS NOT NULL)));
--> statement-breakpoint
CREATE POLICY "restricted_insert" ON "case_parties" AS RESTRICTIVE FOR INSERT TO "solarhr_app" WITH CHECK ("case_parties"."served_at" IS NULL AND "case_parties"."served_by" IS NULL AND (("case_parties"."role" = 'complainant' AND "case_parties"."user_id" = conf_uid() AND conf_case_open("case_parties"."case_id")) OR ("case_parties"."role" <> 'complainant' AND (conf_is_complainant("case_parties"."case_id") OR conf_is_reader("case_parties"."case_id")))));
--> statement-breakpoint
CREATE POLICY "restricted_update" ON "case_parties" AS RESTRICTIVE FOR UPDATE TO "solarhr_app" USING (conf_is_reader("case_parties"."case_id")) WITH CHECK (conf_is_reader("case_parties"."case_id"));
--> statement-breakpoint
-- case_conflicts and case_access_grants: a conflict that would leave an open matter with no reader is refused; only
-- whoever holds the presiding member's powers opens a matter to a member who joined later.
CREATE POLICY "restricted_select" ON "case_conflicts" AS RESTRICTIVE FOR SELECT TO "solarhr_app" USING (conf_is_reader("case_conflicts"."case_id") OR "case_conflicts"."user_id" = conf_uid());
--> statement-breakpoint
CREATE POLICY "restricted_insert" ON "case_conflicts" AS RESTRICTIVE FOR INSERT TO "solarhr_app" WITH CHECK ("case_conflicts"."user_id" = conf_uid() AND conf_is_reader("case_conflicts"."case_id") AND NOT conf_orphans_case("case_conflicts"."case_id", "case_conflicts"."user_id"));
--> statement-breakpoint
CREATE POLICY "restricted_select" ON "case_access_grants" AS RESTRICTIVE FOR SELECT TO "solarhr_app" USING (conf_is_reader("case_access_grants"."case_id") OR "case_access_grants"."user_id" = conf_uid());
--> statement-breakpoint
CREATE POLICY "restricted_insert" ON "case_access_grants" AS RESTRICTIVE FOR INSERT TO "solarhr_app" WITH CHECK (conf_is_acting_presider("case_access_grants"."case_id") AND "case_access_grants"."granted_by" = conf_uid());
--> statement-breakpoint
-- case_entries and case_attachments
CREATE POLICY "restricted_select" ON "case_entries" AS RESTRICTIVE FOR SELECT TO "solarhr_app" USING (conf_entry_ok("case_entries"."case_id", "case_entries"."audience", "case_entries"."author_user_id", "case_entries"."recipient_user_id", "case_entries"."created_at"));
--> statement-breakpoint
CREATE POLICY "restricted_insert" ON "case_entries" AS RESTRICTIVE FOR INSERT TO "solarhr_app" WITH CHECK (conf_entry_write_ok("case_entries"."case_id", "case_entries"."audience", "case_entries"."author_user_id", "case_entries"."kind", "case_entries"."recipient_user_id", "case_entries"."created_at"));
--> statement-breakpoint
CREATE POLICY "restricted_select" ON "case_attachments" AS RESTRICTIVE FOR SELECT TO "solarhr_app" USING (conf_entry_ok("case_attachments"."case_id", "case_attachments"."audience", "case_attachments"."author_user_id", "case_attachments"."recipient_user_id", "case_attachments"."created_at"));
--> statement-breakpoint
CREATE POLICY "restricted_insert" ON "case_attachments" AS RESTRICTIVE FOR INSERT TO "solarhr_app" WITH CHECK (conf_file_write_ok("case_attachments"."case_id", "case_attachments"."audience", "case_attachments"."author_user_id", "case_attachments"."recipient_user_id", "case_attachments"."created_at"));
--> statement-breakpoint
-- Append-only: statements, replies, decisions, attachments, conflicts and grants are never changed or removed; a header
-- never changes; nothing is deleted.
REVOKE UPDATE, DELETE, TRUNCATE ON case_entries, case_attachments, case_conflicts, case_access_grants, confidential_cases FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON case_state, case_parties, committees, committee_members, committee_changes FROM solarhr_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON helpdesk_messages FROM solarhr_app;
--> statement-breakpoint
CREATE FUNCTION case_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER case_entries_append_only BEFORE UPDATE OR DELETE ON case_entries FOR EACH ROW EXECUTE FUNCTION case_append_only();
--> statement-breakpoint
-- The time of an entry decides what a respondent may read (nothing written before their service): the application role
-- cannot supply it, the database gives it. The owner connection (seeds, test helpers) may date an entry.
CREATE FUNCTION case_written_now() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'solarhr_app' AND NEW.created_at IS DISTINCT FROM now() THEN
    RAISE EXCEPTION 'the time of an entry is the database''s own' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER case_entries_written_now BEFORE INSERT ON case_entries FOR EACH ROW EXECUTE FUNCTION case_written_now();
--> statement-breakpoint
CREATE TRIGGER case_attachments_written_now BEFORE INSERT ON case_attachments FOR EACH ROW EXECUTE FUNCTION case_written_now();
--> statement-breakpoint
CREATE TRIGGER case_attachments_append_only BEFORE UPDATE OR DELETE ON case_attachments FOR EACH ROW EXECUTE FUNCTION case_append_only();
--> statement-breakpoint
CREATE TRIGGER case_conflicts_append_only BEFORE UPDATE OR DELETE ON case_conflicts FOR EACH ROW EXECUTE FUNCTION case_append_only();
--> statement-breakpoint
CREATE TRIGGER case_access_grants_append_only BEFORE UPDATE OR DELETE ON case_access_grants FOR EACH ROW EXECUTE FUNCTION case_append_only();
--> statement-breakpoint
CREATE TRIGGER helpdesk_messages_append_only BEFORE UPDATE OR DELETE ON helpdesk_messages FOR EACH ROW EXECUTE FUNCTION case_append_only();
--> statement-breakpoint
CREATE TRIGGER confidential_cases_append_only BEFORE UPDATE OR DELETE ON confidential_cases FOR EACH ROW EXECUTE FUNCTION case_append_only();
--> statement-breakpoint
-- Who raised a matter, when and what it concerned never change after it is raised. The application role may move the
-- stage only as the rules allow: the person who raised it may withdraw a grievance or appeal once from closed; the
-- sweep's mark is the owner connection's alone.
CREATE FUNCTION case_state_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  matter_kind text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a confidential matter is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.case_id, NEW.org_id, NEW.raised_on, NEW.incident_on, NEW.filed_late, NEW.about_manager, NEW.presiding_named)
     IS DISTINCT FROM (OLD.case_id, OLD.org_id, OLD.raised_on, OLD.incident_on, OLD.filed_late, OLD.about_manager, OLD.presiding_named) THEN
    RAISE EXCEPTION 'what a matter concerns and when it was raised cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF current_user = 'solarhr_app' THEN
    IF NEW.escalated_for IS DISTINCT FROM OLD.escalated_for THEN
      RAISE EXCEPTION 'the escalation mark is the sweep''s alone' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT public.conf_is_reader(NEW.case_id) THEN
      SELECT kind INTO matter_kind FROM public.confidential_cases WHERE id = NEW.case_id;
      IF NOT (
        (NEW.stage = 'withdrawn' AND matter_kind = 'grievance' AND OLD.stage NOT IN ('closed', 'withdrawn')
          AND NEW.appeal_used = OLD.appeal_used)
        OR (NEW.stage = 'appeal' AND OLD.stage = 'closed' AND NOT OLD.appeal_used AND NEW.appeal_used
          AND NEW.closed_on IS NOT DISTINCT FROM OLD.closed_on)
      ) THEN
        RAISE EXCEPTION 'the person who raised a matter may only withdraw a grievance or appeal once' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER case_state_guard_ck BEFORE UPDATE OR DELETE ON case_state FOR EACH ROW EXECUTE FUNCTION case_state_guard();
--> statement-breakpoint
-- A named person never changes; only the committee serves the matter, once.
CREATE FUNCTION case_parties_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a named person is never removed from a matter' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.org_id, NEW.case_id, NEW.user_id, NEW.role, NEW.created_at)
     IS DISTINCT FROM (OLD.org_id, OLD.case_id, OLD.user_id, OLD.role, OLD.created_at) THEN
    RAISE EXCEPTION 'a named person cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.served_at IS NOT NULL AND (NEW.served_at, NEW.served_by) IS DISTINCT FROM (OLD.served_at, OLD.served_by) THEN
    RAISE EXCEPTION 'a matter is served once' USING ERRCODE = 'check_violation';
  END IF;
  -- The time of service decides what the person reads: it is the database's own, in the name of whoever serves.
  IF current_user = 'solarhr_app' AND OLD.served_at IS NULL AND NEW.served_at IS NOT NULL THEN
    IF NEW.served_at <> now() OR NEW.served_by IS DISTINCT FROM public.conf_uid() THEN
      RAISE EXCEPTION 'a matter is served now, by the user serving it' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER case_parties_guard_ck BEFORE UPDATE OR DELETE ON case_parties FOR EACH ROW EXECUTE FUNCTION case_parties_guard();
--> statement-breakpoint
-- Committee changes: one user proposes (pending, in their own name), another decides in their own name; the one added or
-- removed never decides. This holds for every connection that says who it is (app.user_id).
CREATE FUNCTION committee_changes_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a committee change is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL THEN
      RAISE EXCEPTION 'a committee change is proposed, not decided' USING ERRCODE = 'check_violation';
    END IF;
    IF public.conf_uid() IS NULL OR NEW.proposed_by <> public.conf_uid() THEN
      RAISE EXCEPTION 'a committee change is proposed by the user making it' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.org_id, NEW.committee_id, NEW.kind, NEW.user_id, NEW.member_role, NEW.reason, NEW.proposed_by, NEW.created_at)
     IS DISTINCT FROM (OLD.org_id, OLD.committee_id, OLD.kind, OLD.user_id, OLD.member_role, OLD.reason, OLD.proposed_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a proposed committee change cannot be edited' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'pending' AND (NEW.status, NEW.decided_by, NEW.decided_at) IS DISTINCT FROM (OLD.status, OLD.decided_by, OLD.decided_at) THEN
    RAISE EXCEPTION 'a decided committee change is final' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'pending' AND NEW.status <> 'pending' THEN
    IF NEW.status = 'withdrawn' THEN
      IF NEW.decided_by IS NOT NULL OR public.conf_uid() IS DISTINCT FROM NEW.proposed_by THEN
        RAISE EXCEPTION 'a committee change is withdrawn by the user who proposed it' USING ERRCODE = 'check_violation';
      END IF;
    ELSIF NEW.decided_by IS NULL OR NEW.decided_by IS DISTINCT FROM public.conf_uid()
       OR NEW.decided_by = NEW.proposed_by OR NEW.decided_by = NEW.user_id THEN
      RAISE EXCEPTION 'a committee change is decided by a second user, in their own name' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER committee_changes_guard_ck BEFORE INSERT OR UPDATE OR DELETE ON committee_changes FOR EACH ROW EXECUTE FUNCTION committee_changes_guard();
--> statement-breakpoint
-- A member exists only through a change another user approved, used once; they join when it is applied (never
-- back-dated, so no older matter opens to them) and leave only through one, never taking the last reader of an open matter.
CREATE FUNCTION committee_members_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a committee member is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (
      SELECT 1 FROM committee_changes c
      WHERE c.id = NEW.change_id AND c.status = 'approved' AND c.kind = 'add'
        AND c.user_id = NEW.user_id AND c.committee_id = NEW.committee_id AND c.member_role = NEW.role
        AND c.decided_by IS NOT NULL AND c.decided_by <> c.proposed_by AND c.decided_by <> c.user_id
    ) THEN
      RAISE EXCEPTION 'a committee member is added by one user and approved by another' USING ERRCODE = 'check_violation';
    END IF;
    NEW.joined_at := now();
    NEW.left_at := NULL;
    RETURN NEW;
  END IF;
  IF (NEW.org_id, NEW.committee_id, NEW.user_id, NEW.role, NEW.joined_at, NEW.change_id)
     IS DISTINCT FROM (OLD.org_id, OLD.committee_id, OLD.user_id, OLD.role, OLD.joined_at, OLD.change_id)
     OR (OLD.left_at IS NOT NULL AND NEW.left_at IS DISTINCT FROM OLD.left_at) THEN
    RAISE EXCEPTION 'a committee member can only leave' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.left_at IS NULL AND NEW.left_at IS NOT NULL THEN
    IF NOT EXISTS (
        SELECT 1 FROM committee_changes c
        WHERE c.committee_id = OLD.committee_id AND c.user_id = OLD.user_id AND c.kind = 'remove'
          AND c.status = 'approved' AND c.decided_by IS NOT NULL AND c.decided_by <> c.proposed_by
          AND c.decided_at >= OLD.joined_at
    ) THEN
      RAISE EXCEPTION 'a committee member leaves through a change another user approved' USING ERRCODE = 'check_violation';
    END IF;
    IF public.conf_would_orphan(OLD.committee_id, OLD.user_id) THEN
      RAISE EXCEPTION 'this member is the only one who can read a matter that is still open' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER committee_members_guard_ck BEFORE INSERT OR UPDATE OR DELETE ON committee_members FOR EACH ROW EXECUTE FUNCTION committee_members_guard();
