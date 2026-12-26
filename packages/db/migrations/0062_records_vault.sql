CREATE TABLE "file_checklist_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"employment_type" "employment_type" NOT NULL,
	"label" text NOT NULL,
	"source_kind" text NOT NULL,
	"source_key" text NOT NULL,
	"needs_signature" boolean DEFAULT false NOT NULL,
	"needs_verification" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "file_checklist_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "legal_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"person_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"party_user_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"legal_entity_id" uuid,
	"label" text NOT NULL,
	"reason" text NOT NULL,
	"placed_by" uuid NOT NULL,
	"placed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"release_status" text DEFAULT 'none' NOT NULL,
	"release_reason" text,
	"release_requested_by" uuid,
	"release_requested_at" timestamp with time zone,
	"release_approval_id" uuid,
	"released_by" uuid,
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "legal_holds_kind_ck" CHECK ("legal_holds"."target_kind" in ('person', 'document', 'onboarding_case', 'exit_case')),
	CONSTRAINT "legal_holds_release_status_ck" CHECK ("legal_holds"."release_status" in ('none', 'pending')),
	CONSTRAINT "legal_holds_second_ck" CHECK ("legal_holds"."released_at" is null or ("legal_holds"."released_by" is not null and "legal_holds"."release_requested_by" is not null and "legal_holds"."released_by" <> "legal_holds"."release_requested_by"))
);
--> statement-breakpoint
ALTER TABLE "legal_holds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "signature_policy_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"typed_accepted" boolean NOT NULL,
	"drawn_accepted" boolean NOT NULL,
	"paper_accepted" boolean NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text NOT NULL,
	"approval_request_id" uuid,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "signature_policy_changes_status_ck" CHECK ("signature_policy_changes"."status" in ('pending', 'approved', 'rejected', 'withdrawn')),
	CONSTRAINT "signature_policy_changes_online_ck" CHECK ("signature_policy_changes"."typed_accepted" or "signature_policy_changes"."drawn_accepted"),
	CONSTRAINT "signature_policy_changes_second_ck" CHECK ("signature_policy_changes"."status" <> 'approved' or ("signature_policy_changes"."decided_by" is not null and "signature_policy_changes"."decided_by" is distinct from "signature_policy_changes"."created_by"))
);
--> statement-breakpoint
ALTER TABLE "signature_policy_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "vault_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"person_id" uuid,
	"legal_entity_id" uuid,
	"period_from" date,
	"period_to" date,
	"in_full" boolean DEFAULT false NOT NULL,
	"reason" text NOT NULL,
	"plan" jsonb NOT NULL,
	"label" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_by" uuid NOT NULL,
	"approval_request_id" uuid,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"claimed_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"error_code" text,
	"manifest" jsonb,
	"parts" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vault_exports_kind_ck" CHECK ("vault_exports"."kind" in ('person', 'period')),
	CONSTRAINT "vault_exports_status_ck" CHECK ("vault_exports"."status" in ('pending', 'approved', 'running', 'ready', 'failed', 'rejected', 'withdrawn', 'expired')),
	CONSTRAINT "vault_exports_target_ck" CHECK (("vault_exports"."kind" = 'person' and "vault_exports"."person_id" is not null) or ("vault_exports"."kind" = 'period' and "vault_exports"."legal_entity_id" is not null and "vault_exports"."period_from" is not null and "vault_exports"."period_to" is not null)),
	CONSTRAINT "vault_exports_second_ck" CHECK ("vault_exports"."status" in ('pending', 'rejected', 'withdrawn') or ("vault_exports"."decided_by" is not null and "vault_exports"."decided_by" <> "vault_exports"."requested_by"))
);
--> statement-breakpoint
ALTER TABLE "vault_exports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "file_checklist_items" ADD CONSTRAINT "file_checklist_items_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signature_policy_changes" ADD CONSTRAINT "signature_policy_changes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_exports" ADD CONSTRAINT "vault_exports_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "file_checklist_items_uq" ON "file_checklist_items" USING btree ("org_id","employment_type","source_kind","source_key");--> statement-breakpoint
CREATE INDEX "legal_holds_target_idx" ON "legal_holds" USING btree ("org_id","target_kind","target_id");--> statement-breakpoint
CREATE INDEX "legal_holds_open_idx" ON "legal_holds" USING btree ("org_id") WHERE "legal_holds"."released_at" is null;--> statement-breakpoint
CREATE INDEX "signature_policy_changes_status_idx" ON "signature_policy_changes" USING btree ("org_id","status","decided_at");--> statement-breakpoint
CREATE UNIQUE INDEX "signature_policy_changes_open_uq" ON "signature_policy_changes" USING btree ("org_id") WHERE "signature_policy_changes"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "vault_exports_status_idx" ON "vault_exports" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "vault_exports_requester_idx" ON "vault_exports" USING btree ("org_id","requested_by");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "file_checklist_items" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("file_checklist_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("file_checklist_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "legal_holds" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("legal_holds"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("legal_holds"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "signature_policy_changes" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("signature_policy_changes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("signature_policy_changes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "vault_exports" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("vault_exports"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("vault_exports"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- >>> hand-written (audit vault): kept word for word when the migration is renumbered
-- Which person a document is about. One definition, read by the legal-hold check and by the
-- person's file. Every owner type in PERSON_DOCUMENT_OWNERS (core, documents/person-links.ts) has
-- its branch here. It runs with the owner's rights on purpose: some records (insurance cards) are
-- hidden from most readers by row-level security, and a hold must cover them whoever asks. So the
-- application cannot read the view; it asks the functions below, which keep to its organisation.
CREATE VIEW document_persons AS
  -- The person is the document's subject: under their own login, or the candidate one before it.
  SELECT d.org_id, d.id AS document_id, p.id AS person_id
    FROM documents d JOIN people p ON p.org_id = d.org_id AND p.user_id = d.subject_user_id
  UNION ALL
  SELECT d.org_id, d.id, c.person_id
    FROM documents d JOIN onboarding_cases c
      ON c.org_id = d.org_id AND c.candidate_user_id = d.subject_user_id
  UNION ALL
  SELECT d.org_id, d.id, c.person_id
    FROM documents d
    JOIN candidates k ON k.org_id = d.org_id AND k.user_id = d.subject_user_id
    JOIN onboarding_cases c ON c.org_id = d.org_id AND c.candidate_id = k.id
  UNION ALL
  -- The owner id is the person.
  SELECT d.org_id, d.id, d.owner_entity_id
    FROM documents d
   WHERE d.owner_entity_type IN
     ('people.person', 'people.employee', 'joining.person', 'benefits.proof', 'tax.declaration')
  UNION ALL
  -- The owner record names the person.
  SELECT d.org_id, d.id, r.person_id FROM documents d JOIN asset_reports r
    ON d.owner_entity_type = 'assets.report' AND r.id = d.owner_entity_id AND r.org_id = d.org_id
  UNION ALL
  SELECT d.org_id, d.id, r.person_id FROM documents d JOIN attendance_punches r
    ON d.owner_entity_type = 'attendance.punch' AND r.id = d.owner_entity_id AND r.org_id = d.org_id
  UNION ALL
  SELECT d.org_id, d.id, r.person_id FROM documents d JOIN attendance_check_ins r
    ON d.owner_entity_type = 'attendance.check_in' AND r.id = d.owner_entity_id AND r.org_id = d.org_id
  UNION ALL
  SELECT d.org_id, d.id, r.person_id FROM documents d JOIN benefit_cards r
    ON d.owner_entity_type = 'benefits.card' AND r.member_id = d.owner_entity_id AND r.org_id = d.org_id
  UNION ALL
  SELECT d.org_id, d.id, r.person_id FROM documents d JOIN expense_bills r
    ON d.owner_entity_type = 'expenses.bill' AND r.id = d.owner_entity_id AND r.org_id = d.org_id
  UNION ALL
  SELECT d.org_id, d.id, r.person_id FROM documents d JOIN expense_claims r
    ON d.owner_entity_type = 'expenses.voucher' AND r.id = d.owner_entity_id AND r.org_id = d.org_id
  UNION ALL
  SELECT d.org_id, d.id, r.person_id FROM documents d JOIN leave_requests r
    ON d.owner_entity_type = 'leave.request' AND r.id = d.owner_entity_id AND r.org_id = d.org_id
  UNION ALL
  SELECT d.org_id, d.id, r.person_id FROM documents d JOIN learning_attempts r
    ON d.owner_entity_type = 'learning.attempt' AND r.id = d.owner_entity_id AND r.org_id = d.org_id
  UNION ALL
  SELECT d.org_id, d.id, r.person_id FROM documents d JOIN learning_person_certifications r
    ON d.owner_entity_type = 'learning.certification' AND r.id = d.owner_entity_id AND r.org_id = d.org_id
  UNION ALL
  SELECT d.org_id, d.id, r.person_id FROM documents d JOIN exit_letters r
    ON d.owner_entity_type = 'offboarding.exit_letter' AND r.id = d.owner_entity_id AND r.org_id = d.org_id
  UNION ALL
  SELECT d.org_id, d.id, r.person_id FROM documents d JOIN onboarding_cases r
    ON d.owner_entity_type = 'offers.offer' AND r.offer_id = d.owner_entity_id AND r.org_id = d.org_id
  UNION ALL
  SELECT d.org_id, d.id, r.person_id FROM documents d JOIN onboarding_cases r
    ON d.owner_entity_type = 'onboarding.case' AND r.id = d.owner_entity_id AND r.org_id = d.org_id
  UNION ALL
  SELECT d.org_id, d.id, r.person_id FROM documents d JOIN payroll_payslips r
    ON d.owner_entity_type = 'payroll.payslip' AND r.id = d.owner_entity_id AND r.org_id = d.org_id
  UNION ALL
  SELECT d.org_id, d.id, r.person_id FROM documents d JOIN person_change_requests r
    ON d.owner_entity_type = 'people.change_request' AND r.id = d.owner_entity_id AND r.org_id = d.org_id
  UNION ALL
  SELECT d.org_id, d.id, c.person_id FROM documents d
    JOIN assessments r
      ON d.owner_entity_type = 'recruitment.assessment' AND r.id = d.owner_entity_id AND r.org_id = d.org_id
    JOIN onboarding_cases c ON c.org_id = d.org_id AND c.candidate_id = r.candidate_id
  UNION ALL
  SELECT d.org_id, d.id, c.person_id FROM documents d
    JOIN background_checks r
      ON d.owner_entity_type = 'recruitment.background_check' AND r.id = d.owner_entity_id AND r.org_id = d.org_id
    JOIN onboarding_cases c ON c.org_id = d.org_id AND c.candidate_id = r.candidate_id
  UNION ALL
  SELECT d.org_id, d.id, c.person_id FROM documents d
    JOIN candidates k
      ON d.owner_entity_type = 'recruitment.resume_upload' AND k.user_id = d.owner_entity_id AND k.org_id = d.org_id
    JOIN onboarding_cases c ON c.org_id = d.org_id AND c.candidate_id = k.id
  UNION ALL
  SELECT d.org_id, d.id, r.person_id FROM documents d JOIN settlements r
    ON d.owner_entity_type = 'settlements.settlement' AND r.id = d.owner_entity_id AND r.org_id = d.org_id;
--> statement-breakpoint
REVOKE ALL ON document_persons FROM solarhr_app;
--> statement-breakpoint
-- The documents about some people, for the person's file and the overview.
CREATE FUNCTION person_documents(p_persons uuid[]) RETURNS TABLE (person_id uuid, document_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT DISTINCT v.person_id, v.document_id FROM document_persons v
   WHERE v.person_id = ANY (p_persons)
     AND v.org_id = nullif(current_setting('app.org_id', true), '')::uuid
$$;
--> statement-breakpoint
-- The people one document is about: who must not see a hold placed on it.
CREATE FUNCTION document_person_ids(p_document uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT DISTINCT v.person_id FROM document_persons v
   WHERE v.document_id = p_document
     AND v.org_id = nullif(current_setting('app.org_id', true), '')::uuid
$$;
--> statement-breakpoint
-- The owner types the view above and core's lists (documents/person-links.ts) know about.
CREATE FUNCTION document_owner_is_mapped(p_type text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT p_type IN (
     'assets.asset', 'assets.report', 'attendance.check_in', 'attendance.punch', 'benefits.card', 'benefits.proof',
     'core.legal_entity', 'expenses.bill', 'expenses.voucher', 'joining.person', 'joining.policy', 'learning.attempt',
     'learning.certification', 'learning.course_item', 'leave.request',
     'offboarding.exit_letter', 'offers.offer', 'onboarding.case', 'payroll.bank_file',
     'payroll.outputs', 'payroll.payslip', 'payroll.register', 'people.change_request',
     'people.employee', 'people.person', 'pettycash.draft', 'recruitment.assessment',
     'recruitment.background_check', 'recruitment.resume_upload', 'reports.export',
     'settlements.bonus_run', 'settlements.settlement', 'statutory.filing', 'statutory.muster',
     'statutory.obligation', 'statutory.register', 'tax.declaration', 'vault.export')
$$;
--> statement-breakpoint
-- Is this document covered by a legal hold that stands? The one answer every removal path asks.
-- A database job with no organisation set (the owner's own) is answered for any row. A document
-- filed under an owner type nobody has mapped may be anyone's: it is kept while any hold on a
-- person stands in its company.
CREATE FUNCTION document_is_held(doc uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1
      FROM documents d
      JOIN legal_holds h ON h.org_id = d.org_id AND h.released_at IS NULL
     WHERE d.id = doc
       AND d.org_id = coalesce(nullif(current_setting('app.org_id', true), '')::uuid, d.org_id)
       AND CASE h.target_kind
             WHEN 'document' THEN h.target_id = d.id
             WHEN 'person' THEN NOT document_owner_is_mapped(d.owner_entity_type) OR EXISTS (
               SELECT 1 FROM document_persons dp
                WHERE dp.document_id = d.id AND dp.person_id = h.target_id)
             WHEN 'onboarding_case' THEN
               (d.owner_entity_type = 'onboarding.case' AND d.owner_entity_id = h.target_id)
               OR (d.owner_entity_type = 'offers.offer' AND d.owner_entity_id IN
                    (SELECT c.offer_id FROM onboarding_cases c WHERE c.id = h.target_id))
             WHEN 'exit_case' THEN
               (d.owner_entity_type = 'offboarding.exit_letter' AND d.owner_entity_id IN
                  (SELECT l.id FROM exit_letters l WHERE l.case_id = h.target_id))
               OR (d.owner_entity_type = 'settlements.settlement' AND d.owner_entity_id IN
                  (SELECT s.id FROM settlements s JOIN exit_cases c ON c.employment_id = s.employment_id
                    WHERE c.id = h.target_id))
           END
  )
$$;
--> statement-breakpoint
-- Behind the services: a held document is never purged or deleted, whatever code asks.
CREATE FUNCTION legal_hold_version_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.purged_at IS NULL AND NEW.purged_at IS NOT NULL AND document_is_held(NEW.document_id) THEN
    RAISE EXCEPTION 'a document under a legal hold cannot be purged'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER document_versions_legal_hold
  BEFORE UPDATE ON document_versions
  FOR EACH ROW EXECUTE FUNCTION legal_hold_version_guard();
--> statement-breakpoint
CREATE FUNCTION legal_hold_document_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('purged', 'deleted')
     AND document_is_held(NEW.id) THEN
    RAISE EXCEPTION 'a document under a legal hold cannot be removed'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER documents_legal_hold
  BEFORE UPDATE ON documents
  FOR EACH ROW EXECUTE FUNCTION legal_hold_document_guard();
--> statement-breakpoint
-- What a hold covers, why and who placed it never change; a released hold is history.
CREATE FUNCTION legal_holds_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.released_at IS NOT NULL
     OR (NEW.target_kind, NEW.target_id, NEW.reason, NEW.placed_by, NEW.placed_at, NEW.org_id,
         NEW.party_user_ids)
        IS DISTINCT FROM
        (OLD.target_kind, OLD.target_id, OLD.reason, OLD.placed_by, OLD.placed_at, OLD.org_id,
         OLD.party_user_ids) THEN
    RAISE EXCEPTION 'a legal hold cannot be rewritten' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER legal_holds_guard_ck
  BEFORE UPDATE ON legal_holds
  FOR EACH ROW EXECUTE FUNCTION legal_holds_guard();
--> statement-breakpoint
-- A decided change of the signature policy is history.
CREATE FUNCTION signature_policy_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'pending'
     OR (NEW.typed_accepted, NEW.drawn_accepted, NEW.paper_accepted, NEW.created_by, NEW.org_id)
        IS DISTINCT FROM
        (OLD.typed_accepted, OLD.drawn_accepted, OLD.paper_accepted, OLD.created_by, OLD.org_id) THEN
    RAISE EXCEPTION 'a signature policy change cannot be rewritten' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER signature_policy_changes_guard_ck
  BEFORE UPDATE ON signature_policy_changes
  FOR EACH ROW EXECUTE FUNCTION signature_policy_guard();
--> statement-breakpoint
-- What was asked for, and by whom, is what gets approved and audited.
CREATE FUNCTION vault_export_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.kind, NEW.person_id, NEW.legal_entity_id, NEW.period_from, NEW.period_to, NEW.in_full,
      NEW.reason, NEW.requested_by, NEW.org_id, NEW.plan)
     IS DISTINCT FROM
     (OLD.kind, OLD.person_id, OLD.legal_entity_id, OLD.period_from, OLD.period_to, OLD.in_full,
      OLD.reason, OLD.requested_by, OLD.org_id, OLD.plan) THEN
    RAISE EXCEPTION 'an export request cannot be rewritten' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER vault_exports_guard_ck
  BEFORE UPDATE ON vault_exports
  FOR EACH ROW EXECUTE FUNCTION vault_export_guard();
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON legal_holds, signature_policy_changes, vault_exports FROM solarhr_app;
-- <<< hand-written
