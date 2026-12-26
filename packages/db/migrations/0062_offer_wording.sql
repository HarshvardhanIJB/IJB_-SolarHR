CREATE TABLE "offer_extensions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"offer_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"previous_document_id" uuid,
	"previous_signing_request_id" uuid,
	"previous_sha256" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "offer_extensions_status_ck" CHECK ("status" in ('pending', 'approved', 'rendering', 'applied', 'rejected', 'cancelled', 'failed')),
	CONSTRAINT "offer_extensions_date_ck" CHECK ("offer_extensions"."to_date" > "offer_extensions"."from_date")
);
--> statement-breakpoint
ALTER TABLE "offer_extensions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "appointment_letters" DROP CONSTRAINT "appointment_letters_status_ck";--> statement-breakpoint
ALTER TABLE "offers" DROP CONSTRAINT "offers_state_ck";--> statement-breakpoint
DROP INDEX "offer_reminders_uq";--> statement-breakpoint
ALTER TABLE "offer_reminders" ADD COLUMN "extension_no" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "offer_settings" ADD COLUMN "max_validity_days" integer;--> statement-breakpoint
ALTER TABLE "offer_versions" ADD COLUMN "wording_enc" text;--> statement-breakpoint
ALTER TABLE "offer_versions" ADD COLUMN "wording_template_version_id" uuid;--> statement-breakpoint
ALTER TABLE "offer_versions" ADD COLUMN "wording_by" uuid;--> statement-breakpoint
ALTER TABLE "offer_versions" ADD COLUMN "wording_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "offer_versions" ADD COLUMN "letter_source_enc" text;--> statement-breakpoint
ALTER TABLE "offer_versions" ADD COLUMN "letter_hash" text;--> statement-breakpoint
ALTER TABLE "offer_versions" ADD COLUMN "letter_sha256" text;--> statement-breakpoint
ALTER TABLE "offer_versions" ADD COLUMN "extended_until" date;--> statement-breakpoint
ALTER TABLE "offer_versions" ADD COLUMN "extension_no" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "did_not_join_on" date;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "did_not_join_by" uuid;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "did_not_join_reason" text;--> statement-breakpoint
ALTER TABLE "offer_extensions" ADD CONSTRAINT "offer_extensions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_extensions" ADD CONSTRAINT "offer_extensions_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_extensions" ADD CONSTRAINT "offer_extensions_version_id_offer_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."offer_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_extensions" ADD CONSTRAINT "offer_extensions_previous_document_id_documents_id_fk" FOREIGN KEY ("previous_document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_extensions" ADD CONSTRAINT "offer_extensions_previous_signing_request_id_signing_requests_id_fk" FOREIGN KEY ("previous_signing_request_id") REFERENCES "public"."signing_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "offer_extensions_offer_idx" ON "offer_extensions" USING btree ("org_id","offer_id");--> statement-breakpoint
CREATE INDEX "offer_extensions_status_idx" ON "offer_extensions" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "offer_extensions_open_uq" ON "offer_extensions" USING btree ("offer_id") WHERE "offer_extensions"."status" in ('pending', 'approved', 'rendering', 'failed');--> statement-breakpoint
ALTER TABLE "offer_versions" ADD CONSTRAINT "offer_versions_wording_template_version_id_document_template_versions_id_fk" FOREIGN KEY ("wording_template_version_id") REFERENCES "public"."document_template_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_versions" ADD CONSTRAINT "offer_versions_wording_by_users_id_fk" FOREIGN KEY ("wording_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_did_not_join_by_users_id_fk" FOREIGN KEY ("did_not_join_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "offer_reminders_uq" ON "offer_reminders" USING btree ("version_id","lead_days","extension_no");--> statement-breakpoint
ALTER TABLE "appointment_letters" ADD CONSTRAINT "appointment_letters_status_ck" CHECK ("appointment_letters"."status" in ('queued', 'rendering', 'ready', 'failed', 'cancelled'));--> statement-breakpoint
ALTER TABLE "offer_settings" ADD CONSTRAINT "offer_settings_max_validity_ck" CHECK ("offer_settings"."max_validity_days" is null or "offer_settings"."max_validity_days" between "offer_settings"."validity_days" and 90);--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_state_ck" CHECK ("state" in ('draft', 'pending_approval', 'rejected', 'approved', 'sent', 'revision_requested', 'accepted', 'declined', 'expired', 'withdrawal_pending', 'withdrawn', 'did_not_join'));--> statement-breakpoint
CREATE POLICY "org_isolation" ON "offer_extensions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("offer_extensions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("offer_extensions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- Guards (offer wording, validity, did not join). Hand-written; kept word for word on a renumber.
-- A submitted version's wording and frozen letter are as fixed as its figures. The PDF's hash only
-- changes when an extension reissues the letter. A no-show offer can only
-- go back to accepted. Extensions are never deleted by the application role.
CREATE OR REPLACE FUNCTION offer_versions_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.offer_id IS DISTINCT FROM OLD.offer_id
    OR NEW.org_id IS DISTINCT FROM OLD.org_id
    OR NEW.version_no IS DISTINCT FROM OLD.version_no THEN
    RAISE EXCEPTION 'an offer version cannot move to another offer or number' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'draft' AND (
    NEW.structure_version_id IS DISTINCT FROM OLD.structure_version_id
    OR NEW.annual_pay_enc IS DISTINCT FROM OLD.annual_pay_enc
    OR NEW.current_pay_enc IS DISTINCT FROM OLD.current_pay_enc
    OR NEW.breakdown_enc IS DISTINCT FROM OLD.breakdown_enc
    OR NEW.joining_date IS DISTINCT FROM OLD.joining_date
    OR NEW.valid_until IS DISTINCT FROM OLD.valid_until
    OR NEW.location_id IS DISTINCT FROM OLD.location_id
    OR NEW.work_state IS DISTINCT FROM OLD.work_state
    OR NEW.probation_months IS DISTINCT FROM OLD.probation_months
    OR NEW.notice_days IS DISTINCT FROM OLD.notice_days
    OR NEW.band_state IS DISTINCT FROM OLD.band_state
    OR NEW.budget_state IS DISTINCT FROM OLD.budget_state
    OR NEW.band_exception IS DISTINCT FROM OLD.band_exception
    OR NEW.budget_exception IS DISTINCT FROM OLD.budget_exception
    OR NEW.exception_reason IS DISTINCT FROM OLD.exception_reason
    OR NEW.wage_ok IS DISTINCT FROM OLD.wage_ok
    OR NEW.change_summary IS DISTINCT FROM OLD.change_summary
    OR NEW.wording_enc IS DISTINCT FROM OLD.wording_enc
    OR NEW.wording_template_version_id IS DISTINCT FROM OLD.wording_template_version_id
    OR NEW.wording_by IS DISTINCT FROM OLD.wording_by
    OR NEW.wording_at IS DISTINCT FROM OLD.wording_at
    OR NEW.letter_source_enc IS DISTINCT FROM OLD.letter_source_enc
    OR NEW.letter_hash IS DISTINCT FROM OLD.letter_hash
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
  ) THEN
    RAISE EXCEPTION 'a submitted offer version cannot be changed; make a new version' USING ERRCODE = 'check_violation';
  END IF;
  -- A reprint is a new version of the same document, so it is the extension count that moves.
  IF OLD.letter_sha256 IS NOT NULL
    AND NEW.letter_sha256 IS DISTINCT FROM OLD.letter_sha256
    AND (NEW.letter_sha256 IS NULL OR NEW.extension_no <> OLD.extension_no + 1) THEN
    RAISE EXCEPTION 'the printed letter''s hash changes only with a reissued letter' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
    (OLD.status = 'draft' AND NEW.status = 'pending')
    OR (OLD.status = 'pending' AND NEW.status IN ('approved', 'returned', 'rejected'))
    OR (OLD.status IN ('approved', 'returned', 'rejected') AND NEW.status = 'superseded')
  ) THEN
    RAISE EXCEPTION 'offer version cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('returned', 'rejected', 'superseded') AND NEW.status IS DISTINCT FROM OLD.status
    AND NOT (OLD.status IN ('returned', 'rejected') AND NEW.status = 'superseded') THEN
    RAISE EXCEPTION 'a closed offer version cannot be reopened' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION offers_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.application_id IS DISTINCT FROM OLD.application_id
    OR NEW.org_id IS DISTINCT FROM OLD.org_id
    OR NEW.candidate_id IS DISTINCT FROM OLD.candidate_id
    OR NEW.candidate_user_id IS DISTINCT FROM OLD.candidate_user_id
    OR NEW.position_id IS DISTINCT FROM OLD.position_id
    OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'an offer cannot change whose it is' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.state IN ('declined', 'withdrawn') AND NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'a closed offer cannot be reopened' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.state = 'did_not_join' AND NEW.state NOT IN ('did_not_join', 'accepted') THEN
    RAISE EXCEPTION 'a no-show offer can only go back to accepted' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.current_version_no < OLD.current_version_no THEN
    RAISE EXCEPTION 'offer versions only go forward' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON offer_extensions FROM solarhr_app;
--> statement-breakpoint
-- Undoing "did not join": the one way back out of an ended joining and a cancelled case (from 0023
-- and 0022). Check at a renumber that neither function has changed on main since.
CREATE OR REPLACE FUNCTION joinings_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.application_id IS DISTINCT FROM OLD.application_id
    OR NEW.org_id IS DISTINCT FROM OLD.org_id
    OR NEW.case_id IS DISTINCT FROM OLD.case_id
    OR NEW.person_id IS DISTINCT FROM OLD.person_id
    OR NEW.position_id IS DISTINCT FROM OLD.position_id THEN
    RAISE EXCEPTION 'a joining cannot change whose it is' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'preparing' AND NEW.status IS DISTINCT FROM OLD.status
    AND NOT (OLD.status = 'did_not_join' AND NEW.status = 'preparing') THEN
    RAISE EXCEPTION 'a joining that has ended cannot be reopened' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION onboarding_cases_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.application_id IS DISTINCT FROM OLD.application_id
    OR NEW.org_id IS DISTINCT FROM OLD.org_id
    OR NEW.candidate_id IS DISTINCT FROM OLD.candidate_id
    OR NEW.candidate_user_id IS DISTINCT FROM OLD.candidate_user_id
    OR NEW.person_id IS DISTINCT FROM OLD.person_id THEN
    RAISE EXCEPTION 'an onboarding case cannot change whose it is' USING ERRCODE = 'check_violation';
  END IF;
  -- A cancelled case is reopened only by the undo of the "did not join" that cancelled it: its
  -- joining is back to preparing and the last mark or undo on it is a mark that closed the case.
  IF OLD.status = 'cancelled' AND NEW.status IS DISTINCT FROM OLD.status
    AND NOT EXISTS (
      SELECT 1 FROM joinings j
      CROSS JOIN LATERAL (
        SELECT e.kind, e.detail FROM joining_events e
        WHERE e.joining_id = j.id AND e.kind IN ('did_not_join', 'did_not_join_undone')
        ORDER BY e.created_at DESC LIMIT 1
      ) latest
      WHERE j.case_id = OLD.id AND j.status = 'preparing'
        AND latest.kind = 'did_not_join' AND latest.detail->>'caseCancelled' = 'true'
    ) THEN
    RAISE EXCEPTION 'a cancelled onboarding case cannot be reopened' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
