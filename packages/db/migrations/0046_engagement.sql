CREATE TABLE "engagement_announcement_reads" (
	"org_id" uuid NOT NULL,
	"announcement_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	"acknowledged_at" timestamp with time zone,
	CONSTRAINT "engagement_announcement_reads_announcement_id_person_id_pk" PRIMARY KEY("announcement_id","person_id")
);
--> statement-breakpoint
ALTER TABLE "engagement_announcement_reads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "engagement_announcements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"audience" jsonb NOT NULL,
	"publish_on" date NOT NULL,
	"expires_on" date,
	"pinned" boolean DEFAULT false NOT NULL,
	"must_acknowledge" boolean DEFAULT false NOT NULL,
	"ack_due_on" date,
	"status" text DEFAULT 'draft' NOT NULL,
	"announced_on" date,
	"last_reminded_on" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "engagement_announcements_status_ck" CHECK ("engagement_announcements"."status" in ('draft', 'published', 'withdrawn')),
	CONSTRAINT "engagement_announcements_dates_ck" CHECK ("engagement_announcements"."expires_on" is null or "engagement_announcements"."expires_on" >= "engagement_announcements"."publish_on")
);
--> statement-breakpoint
ALTER TABLE "engagement_announcements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "engagement_award_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "engagement_award_types_key_uq" UNIQUE("org_id","key")
);
--> statement-breakpoint
ALTER TABLE "engagement_award_types" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "engagement_awards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"type_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"nominator_person_id" uuid,
	"citation" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"announced_on" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "engagement_awards_status_ck" CHECK ("engagement_awards"."status" in ('pending', 'sent_back', 'approved', 'rejected', 'withdrawn'))
);
--> statement-breakpoint
ALTER TABLE "engagement_awards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "engagement_kudos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"from_person_id" uuid NOT NULL,
	"to_person_id" uuid NOT NULL,
	"value_id" uuid NOT NULL,
	"message" text NOT NULL,
	"hidden_at" timestamp with time zone,
	"hidden_by" uuid,
	"hidden_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "engagement_kudos_not_self_ck" CHECK ("engagement_kudos"."from_person_id" <> "engagement_kudos"."to_person_id"),
	CONSTRAINT "engagement_kudos_hidden_ck" CHECK (("engagement_kudos"."hidden_at" is null) = ("engagement_kudos"."hidden_reason" is null))
);
--> statement-breakpoint
ALTER TABLE "engagement_kudos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "engagement_policy_publications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"policy_key" text NOT NULL,
	"audience" jsonb NOT NULL,
	"due_days" integer DEFAULT 14 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_reminded_on" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "engagement_policy_publications_uq" UNIQUE("org_id","policy_key"),
	CONSTRAINT "engagement_publications_status_ck" CHECK ("engagement_policy_publications"."status" in ('active', 'stopped')),
	CONSTRAINT "engagement_publications_due_ck" CHECK ("engagement_policy_publications"."due_days" between 1 and 365)
);
--> statement-breakpoint
ALTER TABLE "engagement_policy_publications" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "engagement_settings" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"min_group_size" integer DEFAULT 5 NOT NULL,
	"tenure_bands" jsonb NOT NULL,
	"grade_bands" jsonb NOT NULL,
	"reminder_every_days" integer DEFAULT 3 NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "engagement_settings_min_ck" CHECK ("engagement_settings"."min_group_size" >= 3),
	CONSTRAINT "engagement_settings_reminder_ck" CHECK ("engagement_settings"."reminder_every_days" >= 1)
);
--> statement-breakpoint
ALTER TABLE "engagement_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "engagement_survey_named_responses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"survey_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"payload_enc" text NOT NULL,
	"answered_on" date NOT NULL,
	CONSTRAINT "engagement_survey_named_uq" UNIQUE("survey_id","person_id")
);
--> statement-breakpoint
ALTER TABLE "engagement_survey_named_responses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "engagement_survey_participations" (
	"org_id" uuid NOT NULL,
	"survey_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	CONSTRAINT "engagement_survey_participations_survey_id_person_id_pk" PRIMARY KEY("survey_id","person_id")
);
--> statement-breakpoint
ALTER TABLE "engagement_survey_participations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "engagement_survey_responses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"survey_id" uuid NOT NULL,
	"payload_enc" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "engagement_survey_responses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "engagement_surveys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"series_id" uuid NOT NULL,
	"occurrence" integer DEFAULT 1 NOT NULL,
	"title" text NOT NULL,
	"intro" text DEFAULT '' NOT NULL,
	"anonymous" boolean NOT NULL,
	"group_attributes" jsonb NOT NULL,
	"min_group_size" integer NOT NULL,
	"audience" jsonb NOT NULL,
	"questions" jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"opens_on" date NOT NULL,
	"closes_on" date NOT NULL,
	"repeats" text DEFAULT 'none' NOT NULL,
	"announced_on" date,
	"last_reminded_on" date,
	"closed_on" date,
	"answered_count" integer,
	"counted_on" date,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "engagement_surveys_run_uq" UNIQUE("series_id","occurrence"),
	CONSTRAINT "engagement_surveys_status_ck" CHECK ("engagement_surveys"."status" in ('draft', 'scheduled', 'open', 'closed')),
	CONSTRAINT "engagement_surveys_repeats_ck" CHECK ("engagement_surveys"."repeats" in ('none', 'weekly', 'fortnightly', 'monthly', 'quarterly')),
	CONSTRAINT "engagement_surveys_dates_ck" CHECK ("engagement_surveys"."closes_on" >= "engagement_surveys"."opens_on"),
	CONSTRAINT "engagement_surveys_min_ck" CHECK ("engagement_surveys"."min_group_size" >= 3)
);
--> statement-breakpoint
ALTER TABLE "engagement_surveys" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "engagement_values" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "engagement_values_key_uq" UNIQUE("org_id","key")
);
--> statement-breakpoint
ALTER TABLE "engagement_values" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "engagement_announcement_reads" ADD CONSTRAINT "engagement_announcement_reads_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_announcement_reads" ADD CONSTRAINT "engagement_announcement_reads_announcement_id_engagement_announcements_id_fk" FOREIGN KEY ("announcement_id") REFERENCES "public"."engagement_announcements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_announcement_reads" ADD CONSTRAINT "engagement_announcement_reads_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_announcements" ADD CONSTRAINT "engagement_announcements_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_award_types" ADD CONSTRAINT "engagement_award_types_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_awards" ADD CONSTRAINT "engagement_awards_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_awards" ADD CONSTRAINT "engagement_awards_type_id_engagement_award_types_id_fk" FOREIGN KEY ("type_id") REFERENCES "public"."engagement_award_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_awards" ADD CONSTRAINT "engagement_awards_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_awards" ADD CONSTRAINT "engagement_awards_nominator_person_id_people_id_fk" FOREIGN KEY ("nominator_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_kudos" ADD CONSTRAINT "engagement_kudos_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_kudos" ADD CONSTRAINT "engagement_kudos_from_person_id_people_id_fk" FOREIGN KEY ("from_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_kudos" ADD CONSTRAINT "engagement_kudos_to_person_id_people_id_fk" FOREIGN KEY ("to_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_kudos" ADD CONSTRAINT "engagement_kudos_value_id_engagement_values_id_fk" FOREIGN KEY ("value_id") REFERENCES "public"."engagement_values"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_policy_publications" ADD CONSTRAINT "engagement_policy_publications_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_settings" ADD CONSTRAINT "engagement_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_survey_named_responses" ADD CONSTRAINT "engagement_survey_named_responses_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_survey_named_responses" ADD CONSTRAINT "engagement_survey_named_responses_survey_id_engagement_surveys_id_fk" FOREIGN KEY ("survey_id") REFERENCES "public"."engagement_surveys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_survey_named_responses" ADD CONSTRAINT "engagement_survey_named_responses_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_survey_participations" ADD CONSTRAINT "engagement_survey_participations_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_survey_participations" ADD CONSTRAINT "engagement_survey_participations_survey_id_engagement_surveys_id_fk" FOREIGN KEY ("survey_id") REFERENCES "public"."engagement_surveys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_survey_participations" ADD CONSTRAINT "engagement_survey_participations_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_survey_responses" ADD CONSTRAINT "engagement_survey_responses_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_survey_responses" ADD CONSTRAINT "engagement_survey_responses_survey_id_engagement_surveys_id_fk" FOREIGN KEY ("survey_id") REFERENCES "public"."engagement_surveys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_surveys" ADD CONSTRAINT "engagement_surveys_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engagement_values" ADD CONSTRAINT "engagement_values_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "engagement_announcements_status_idx" ON "engagement_announcements" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "engagement_awards_status_idx" ON "engagement_awards" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "engagement_kudos_feed_idx" ON "engagement_kudos" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "engagement_kudos_to_idx" ON "engagement_kudos" USING btree ("to_person_id");--> statement-breakpoint
CREATE INDEX "engagement_survey_responses_survey_idx" ON "engagement_survey_responses" USING btree ("survey_id");--> statement-breakpoint
CREATE INDEX "engagement_surveys_status_idx" ON "engagement_surveys" USING btree ("org_id","status");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "engagement_announcement_reads" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("engagement_announcement_reads"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("engagement_announcement_reads"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "engagement_announcements" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("engagement_announcements"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("engagement_announcements"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "engagement_award_types" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("engagement_award_types"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("engagement_award_types"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "engagement_awards" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("engagement_awards"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("engagement_awards"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "engagement_kudos" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("engagement_kudos"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("engagement_kudos"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "engagement_policy_publications" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("engagement_policy_publications"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("engagement_policy_publications"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "engagement_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("engagement_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("engagement_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "engagement_survey_named_responses" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("engagement_survey_named_responses"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("engagement_survey_named_responses"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "engagement_survey_participations" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("engagement_survey_participations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("engagement_survey_participations"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "engagement_survey_responses" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("engagement_survey_responses"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("engagement_survey_responses"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "engagement_surveys" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("engagement_surveys"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("engagement_surveys"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "engagement_values" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("engagement_values"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("engagement_values"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- ==== WP-51 hand-written: keep this block after the generated statements ====================
-- Anonymous answers. The application role can read the two tables and cannot write them: the only
-- writer is engagement_submit_anonymous, which in one transaction replaces every answer and every
-- "has answered" row of the survey, each set in its own random order. All rows of a survey then
-- carry one transaction id, and neither their place in the table, their ids nor anything else
-- lines a person up with an answer. The answers are ciphertext, sealed by the application.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON engagement_survey_responses, engagement_survey_participations FROM solarhr_app;
--> statement-breakpoint
CREATE FUNCTION engagement_submit_anonymous(p_survey uuid, p_person uuid, p_payloads text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  -- The function runs as the owner, past row-level security: the organisation is checked here.
  v_org uuid := nullif(current_setting('app.org_id', true), '')::uuid;
  v_held integer;
  v_who uuid[];
BEGIN
  PERFORM 1 FROM engagement_surveys
    WHERE id = p_survey AND org_id = v_org AND anonymous AND status = 'open'
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'this survey takes no anonymous answer' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM people WHERE id = p_person AND org_id = v_org) THEN
    RAISE EXCEPTION 'unknown person' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(array_agg(person_id), '{}') INTO v_who
    FROM engagement_survey_participations WHERE survey_id = p_survey;
  IF p_person = ANY (v_who) THEN
    RAISE EXCEPTION 'already answered' USING ERRCODE = 'unique_violation';
  END IF;
  SELECT count(*) INTO v_held FROM engagement_survey_responses WHERE survey_id = p_survey;
  IF coalesce(array_length(p_payloads, 1), 0) <> v_held + 1 THEN
    RAISE EXCEPTION 'the answers do not add up' USING ERRCODE = 'check_violation';
  END IF;
  IF (SELECT count(DISTINCT sealed) FROM unnest(p_payloads) AS sealed) <> v_held + 1 THEN
    RAISE EXCEPTION 'the same answer twice' USING ERRCODE = 'check_violation';
  END IF;
  DELETE FROM engagement_survey_participations WHERE survey_id = p_survey;
  INSERT INTO engagement_survey_participations (org_id, survey_id, person_id)
    SELECT v_org, p_survey, who FROM unnest(array_append(v_who, p_person)) AS who ORDER BY random();
  DELETE FROM engagement_survey_responses WHERE survey_id = p_survey;
  INSERT INTO engagement_survey_responses (id, org_id, survey_id, payload_enc)
    SELECT gen_random_uuid(), v_org, p_survey, sealed FROM unnest(p_payloads) AS sealed ORDER BY random();
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION engagement_submit_anonymous(uuid, uuid, text[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION engagement_submit_anonymous(uuid, uuid, text[]) TO solarhr_app;
--> statement-breakpoint
-- What a person was told when they answered cannot change afterwards, and closed stays closed.
CREATE FUNCTION engagement_surveys_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'draft' THEN RETURN NEW; END IF;
  IF (NEW.anonymous, NEW.group_attributes, NEW.min_group_size, NEW.audience, NEW.questions,
      NEW.series_id, NEW.occurrence, NEW.opens_on)
     IS DISTINCT FROM
     (OLD.anonymous, OLD.group_attributes, OLD.min_group_size, OLD.audience, OLD.questions,
      OLD.series_id, OLD.occurrence, OLD.opens_on) THEN
    RAISE EXCEPTION 'a published survey cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'draft' OR (OLD.status = 'open' AND NEW.status = 'scheduled')
     OR (OLD.status = 'closed' AND (NEW.status <> 'closed' OR NEW.closes_on <> OLD.closes_on
         OR NEW.answered_count IS DISTINCT FROM OLD.answered_count)) THEN
    RAISE EXCEPTION 'a survey cannot be reopened' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER engagement_surveys_guard_ck
  BEFORE UPDATE ON engagement_surveys
  FOR EACH ROW EXECUTE FUNCTION engagement_surveys_guard();
--> statement-breakpoint
-- When a survey closes, the list of who answered has done its work (one answer each, reminders):
-- the number is kept on the survey and the list is deleted, on whichever path closes it.
CREATE FUNCTION engagement_surveys_close() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.anonymous THEN
    SELECT count(*) INTO NEW.answered_count FROM engagement_survey_responses WHERE survey_id = NEW.id;
    DELETE FROM engagement_survey_participations WHERE survey_id = NEW.id;
  ELSE
    SELECT count(*) INTO NEW.answered_count FROM engagement_survey_named_responses WHERE survey_id = NEW.id;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER engagement_surveys_settle_ck
  BEFORE UPDATE ON engagement_surveys
  FOR EACH ROW WHEN (NEW.status = 'closed' AND OLD.status <> 'closed')
  EXECUTE FUNCTION engagement_surveys_close();
--> statement-breakpoint
-- A thank-you note is what it was; it can only be hidden, once, with a reason.
CREATE FUNCTION engagement_kudos_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.hidden_at IS NOT NULL
     OR (NEW.from_person_id, NEW.to_person_id, NEW.value_id, NEW.message, NEW.created_at)
        IS DISTINCT FROM (OLD.from_person_id, OLD.to_person_id, OLD.value_id, OLD.message, OLD.created_at) THEN
    RAISE EXCEPTION 'a thank-you note cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER engagement_kudos_guard_ck
  BEFORE UPDATE ON engagement_kudos
  FOR EACH ROW EXECUTE FUNCTION engagement_kudos_guard();
--> statement-breakpoint
-- What people read and acknowledged stays as they saw it.
CREATE FUNCTION engagement_announcements_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'draft' THEN RETURN NEW; END IF;
  IF (NEW.title, NEW.body, NEW.audience, NEW.must_acknowledge, NEW.publish_on)
     IS DISTINCT FROM (OLD.title, OLD.body, OLD.audience, OLD.must_acknowledge, OLD.publish_on)
     OR NEW.status = 'draft' OR (OLD.status = 'withdrawn' AND NEW.status <> 'withdrawn') THEN
    RAISE EXCEPTION 'a published announcement cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER engagement_announcements_guard_ck
  BEFORE UPDATE ON engagement_announcements
  FOR EACH ROW EXECUTE FUNCTION engagement_announcements_guard();
--> statement-breakpoint
CREATE FUNCTION engagement_reads_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.announcement_id, NEW.person_id, NEW.read_at)
     IS DISTINCT FROM (OLD.announcement_id, OLD.person_id, OLD.read_at)
     OR (OLD.acknowledged_at IS NOT NULL AND NEW.acknowledged_at IS DISTINCT FROM OLD.acknowledged_at) THEN
    RAISE EXCEPTION 'an acknowledgement cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER engagement_reads_guard_ck
  BEFORE UPDATE ON engagement_announcement_reads
  FOR EACH ROW EXECUTE FUNCTION engagement_reads_guard();
--> statement-breakpoint
-- A decided nomination is history.
CREATE FUNCTION engagement_awards_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('approved', 'rejected', 'withdrawn')
     AND (NEW.status, NEW.type_id, NEW.person_id, NEW.citation)
         IS DISTINCT FROM (OLD.status, OLD.type_id, OLD.person_id, OLD.citation) THEN
    RAISE EXCEPTION 'a decided nomination cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER engagement_awards_guard_ck
  BEFORE UPDATE ON engagement_awards
  FOR EACH ROW EXECUTE FUNCTION engagement_awards_guard();
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON engagement_values, engagement_award_types, engagement_awards, engagement_kudos,
  engagement_surveys, engagement_survey_named_responses, engagement_announcements,
  engagement_announcement_reads, engagement_policy_publications FROM solarhr_app;
--> statement-breakpoint
REVOKE UPDATE ON engagement_survey_named_responses FROM solarhr_app;
--> statement-breakpoint
-- An answer with a person on it can never belong to an anonymous survey, whatever the code does.
CREATE FUNCTION engagement_named_answers_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT anonymous FROM engagement_surveys WHERE id = NEW.survey_id) IS NOT FALSE THEN
    RAISE EXCEPTION 'an anonymous survey keeps no named answer' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER engagement_named_answers_guard_ck
  BEFORE INSERT ON engagement_survey_named_responses
  FOR EACH ROW EXECUTE FUNCTION engagement_named_answers_guard();
