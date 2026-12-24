CREATE TYPE "public"."benefit_claim_status" AS ENUM('intimated', 'submitted', 'query', 'approved', 'settled', 'rejected', 'withdrawn');--> statement-breakpoint
CREATE TYPE "public"."benefit_enrolment_status" AS ENUM('pending', 'sent_back', 'approved', 'rejected', 'withdrawn');--> statement-breakpoint
CREATE TYPE "public"."benefit_kind" AS ENUM('health', 'accident', 'term');--> statement-breakpoint
CREATE TYPE "public"."benefit_member_class" AS ENUM('self', 'spouse', 'child', 'parent');--> statement-breakpoint
CREATE TYPE "public"."benefit_policy_status" AS ENUM('draft', 'active', 'closed');--> statement-breakpoint
CREATE TABLE "benefit_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "benefit_cards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "benefit_claim_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"claim_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"status" "benefit_claim_status" NOT NULL,
	"on_date" date NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "benefit_claim_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "benefit_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"policy_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"hospital" text NOT NULL,
	"admitted_on" date NOT NULL,
	"discharged_on" date,
	"claimed_paise" bigint NOT NULL,
	"approved_paise" bigint,
	"settled_paise" bigint,
	"status" "benefit_claim_status" DEFAULT 'intimated' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "benefit_claims_mode_ck" CHECK ("benefit_claims"."mode" in ('cashless', 'reimbursement')),
	CONSTRAINT "benefit_claims_money_ck" CHECK ("benefit_claims"."claimed_paise" >= 0 and coalesce("benefit_claims"."approved_paise", 0) >= 0
        and coalesce("benefit_claims"."settled_paise", 0) >= 0),
	CONSTRAINT "benefit_claims_dates_ck" CHECK ("benefit_claims"."discharged_on" is null or "benefit_claims"."discharged_on" >= "benefit_claims"."admitted_on")
);
--> statement-breakpoint
ALTER TABLE "benefit_claims" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "benefit_deductions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"policy_id" uuid NOT NULL,
	"enrolment_id" uuid NOT NULL,
	"kind" "benefit_kind" NOT NULL,
	"annual_employee_paise" bigint NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date,
	"approved_on" date NOT NULL,
	"deduction_start" text NOT NULL,
	"part_month" text NOT NULL,
	"unpaid_leave" text NOT NULL,
	"exit_cover" text NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "benefit_deductions_money_ck" CHECK ("benefit_deductions"."annual_employee_paise" >= 0)
);
--> statement-breakpoint
ALTER TABLE "benefit_deductions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "benefit_dependants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"relationship" "benefit_member_class" NOT NULL,
	"full_name" text NOT NULL,
	"date_of_birth" date NOT NULL,
	"family_member_id" uuid,
	"proof_document_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "benefit_dependants_relationship_ck" CHECK ("benefit_dependants"."relationship" <> 'self')
);
--> statement-breakpoint
ALTER TABLE "benefit_dependants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "benefit_endorsement_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"endorsement_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"action" text NOT NULL,
	"effective_date" date NOT NULL,
	"employee_code" text,
	"member_number" text NOT NULL,
	"full_name" text NOT NULL,
	"member_class" "benefit_member_class" NOT NULL,
	"date_of_birth" date,
	"sum_insured_paise" bigint NOT NULL,
	CONSTRAINT "benefit_endorsement_lines_action_ck" CHECK ("benefit_endorsement_lines"."action" in ('add', 'delete'))
);
--> statement-breakpoint
ALTER TABLE "benefit_endorsement_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "benefit_endorsements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"policy_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"generated_on" date NOT NULL,
	"additions" integer NOT NULL,
	"deletions" integer NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "benefit_endorsements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "benefit_enrolment_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"enrolment_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"dependant_id" uuid,
	"member_class" "benefit_member_class" NOT NULL,
	"full_name" text NOT NULL,
	"date_of_birth" date,
	"sum_insured_paise" bigint NOT NULL,
	"premium_paise" bigint NOT NULL,
	"employee_paise" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "benefit_enrolment_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "benefit_enrolments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"policy_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"window_reason" text NOT NULL,
	"window_id" uuid,
	"status" "benefit_enrolment_status" DEFAULT 'pending' NOT NULL,
	"hold_reason" text,
	"effective_from" date NOT NULL,
	"annual_premium_paise" bigint NOT NULL,
	"annual_employee_paise" bigint NOT NULL,
	"previous_employee_paise" bigint NOT NULL,
	"write_off_paise" bigint,
	"decided_at" timestamp with time zone,
	"decided_by" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "benefit_enrolments_approver_ck" CHECK ("benefit_enrolments"."status" <> 'approved'
        or ("benefit_enrolments"."decided_by" is not null and "benefit_enrolments"."decided_by" is distinct from "benefit_enrolments"."created_by"))
);
--> statement-breakpoint
ALTER TABLE "benefit_enrolments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "benefit_esi_cover" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"covered" boolean NOT NULL,
	"as_of" date NOT NULL,
	"changed_on" date,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "benefit_esi_cover" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "benefit_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"policy_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"dependant_id" uuid,
	"member_class" "benefit_member_class" NOT NULL,
	"member_number" text NOT NULL,
	"full_name" text NOT NULL,
	"date_of_birth" date,
	"sum_insured_paise" bigint NOT NULL,
	"cover_from" date NOT NULL,
	"cover_to" date,
	"added_by_enrolment_id" uuid NOT NULL,
	"ended_by_enrolment_id" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "benefit_members_dates_ck" CHECK ("benefit_members"."cover_to" is null or "benefit_members"."cover_to" >= "benefit_members"."cover_from" - 1)
);
--> statement-breakpoint
ALTER TABLE "benefit_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "benefit_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" "benefit_kind" NOT NULL,
	"name" text NOT NULL,
	"insurer" text NOT NULL,
	"policy_number" text NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"status" "benefit_policy_status" DEFAULT 'draft' NOT NULL,
	"legal_entity_ids" jsonb,
	"employment_types" jsonb,
	"excludes_esi" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "benefit_policies_period_ck" CHECK ("benefit_policies"."period_to" >= "benefit_policies"."period_from")
);
--> statement-breakpoint
ALTER TABLE "benefit_policies" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "benefit_policy_rates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"grade_id" uuid,
	"member_class" "benefit_member_class" NOT NULL,
	"sum_insured_paise" bigint NOT NULL,
	"premium_paise" bigint NOT NULL,
	"employee_paise" bigint NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "benefit_policy_rates_money_ck" CHECK ("benefit_policy_rates"."sum_insured_paise" >= 0 and "benefit_policy_rates"."premium_paise" >= 0
        and "benefit_policy_rates"."employee_paise" between 0 and "benefit_policy_rates"."premium_paise")
);
--> statement-breakpoint
ALTER TABLE "benefit_policy_rates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "benefit_policy_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"policy_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"covers" jsonb NOT NULL,
	"deduction_start" text NOT NULL,
	"part_month" text NOT NULL,
	"unpaid_leave" text NOT NULL,
	"exit_cover" text NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "benefit_policy_versions_rules_ck" CHECK ("benefit_policy_versions"."deduction_start" in ('cover_month', 'approval_month')
        and "benefit_policy_versions"."part_month" in ('full_month', 'daily', 'first_day')
        and "benefit_policy_versions"."unpaid_leave" in ('deduct', 'pro_rata', 'waive_if_unpaid')
        and "benefit_policy_versions"."exit_cover" in ('exit_date', 'month_end'))
);
--> statement-breakpoint
ALTER TABLE "benefit_policy_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "benefit_premium_recoveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"deduction_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"policy_id" uuid NOT NULL,
	"month" date NOT NULL,
	"run_id" uuid,
	"enrolment_id" uuid,
	"billed_paise" bigint NOT NULL,
	"amount_paise" bigint NOT NULL,
	"written_off_paise" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "benefit_premium_recoveries_money_ck" CHECK ("benefit_premium_recoveries"."billed_paise" >= 0 and "benefit_premium_recoveries"."amount_paise" >= 0 and "benefit_premium_recoveries"."written_off_paise" >= 0),
	CONSTRAINT "benefit_premium_recoveries_source_ck" CHECK (("benefit_premium_recoveries"."run_id" is not null and "benefit_premium_recoveries"."enrolment_id" is null and "benefit_premium_recoveries"."written_off_paise" = 0)
        or ("benefit_premium_recoveries"."run_id" is null and "benefit_premium_recoveries"."enrolment_id" is not null and "benefit_premium_recoveries"."amount_paise" = 0))
);
--> statement-breakpoint
ALTER TABLE "benefit_premium_recoveries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "benefit_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"join_window_days" integer NOT NULL,
	"renewal_window_days" integer NOT NULL,
	"event_window_days" integer NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "benefit_settings_days_ck" CHECK ("benefit_settings"."join_window_days" between 1 and 366 and "benefit_settings"."renewal_window_days" between 1 and 366
        and "benefit_settings"."event_window_days" between 1 and 366)
);
--> statement-breakpoint
ALTER TABLE "benefit_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "benefit_windows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"policy_id" uuid,
	"reason" text NOT NULL,
	"event" text,
	"event_date" date,
	"opens_on" date NOT NULL,
	"closes_on" date NOT NULL,
	"note" text,
	"proof_document_id" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "benefit_windows_dates_ck" CHECK ("benefit_windows"."closes_on" >= "benefit_windows"."opens_on"),
	CONSTRAINT "benefit_windows_reason_ck" CHECK (("benefit_windows"."reason" = 'hr' and "benefit_windows"."note" is not null and "benefit_windows"."event" is null)
        or ("benefit_windows"."reason" = 'life_event' and "benefit_windows"."event" in ('marriage', 'birth', 'death', 'divorce')
          and "benefit_windows"."event_date" is not null and "benefit_windows"."proof_document_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "benefit_windows" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "benefit_cards" ADD CONSTRAINT "benefit_cards_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_cards" ADD CONSTRAINT "benefit_cards_member_id_benefit_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."benefit_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_cards" ADD CONSTRAINT "benefit_cards_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_claim_events" ADD CONSTRAINT "benefit_claim_events_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_claim_events" ADD CONSTRAINT "benefit_claim_events_claim_id_benefit_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."benefit_claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_claim_events" ADD CONSTRAINT "benefit_claim_events_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_claims" ADD CONSTRAINT "benefit_claims_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_claims" ADD CONSTRAINT "benefit_claims_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_claims" ADD CONSTRAINT "benefit_claims_member_id_benefit_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."benefit_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_claims" ADD CONSTRAINT "benefit_claims_policy_id_benefit_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."benefit_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_deductions" ADD CONSTRAINT "benefit_deductions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_deductions" ADD CONSTRAINT "benefit_deductions_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_deductions" ADD CONSTRAINT "benefit_deductions_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_deductions" ADD CONSTRAINT "benefit_deductions_policy_id_benefit_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."benefit_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_deductions" ADD CONSTRAINT "benefit_deductions_enrolment_id_benefit_enrolments_id_fk" FOREIGN KEY ("enrolment_id") REFERENCES "public"."benefit_enrolments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_dependants" ADD CONSTRAINT "benefit_dependants_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_dependants" ADD CONSTRAINT "benefit_dependants_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_dependants" ADD CONSTRAINT "benefit_dependants_family_member_id_family_members_id_fk" FOREIGN KEY ("family_member_id") REFERENCES "public"."family_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_endorsement_lines" ADD CONSTRAINT "benefit_endorsement_lines_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_endorsement_lines" ADD CONSTRAINT "benefit_endorsement_lines_endorsement_id_benefit_endorsements_id_fk" FOREIGN KEY ("endorsement_id") REFERENCES "public"."benefit_endorsements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_endorsement_lines" ADD CONSTRAINT "benefit_endorsement_lines_member_id_benefit_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."benefit_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_endorsement_lines" ADD CONSTRAINT "benefit_endorsement_lines_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_endorsements" ADD CONSTRAINT "benefit_endorsements_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_endorsements" ADD CONSTRAINT "benefit_endorsements_policy_id_benefit_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."benefit_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_enrolment_members" ADD CONSTRAINT "benefit_enrolment_members_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_enrolment_members" ADD CONSTRAINT "benefit_enrolment_members_enrolment_id_benefit_enrolments_id_fk" FOREIGN KEY ("enrolment_id") REFERENCES "public"."benefit_enrolments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_enrolment_members" ADD CONSTRAINT "benefit_enrolment_members_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_enrolment_members" ADD CONSTRAINT "benefit_enrolment_members_dependant_id_benefit_dependants_id_fk" FOREIGN KEY ("dependant_id") REFERENCES "public"."benefit_dependants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_enrolments" ADD CONSTRAINT "benefit_enrolments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_enrolments" ADD CONSTRAINT "benefit_enrolments_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_enrolments" ADD CONSTRAINT "benefit_enrolments_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_enrolments" ADD CONSTRAINT "benefit_enrolments_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_enrolments" ADD CONSTRAINT "benefit_enrolments_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_enrolments" ADD CONSTRAINT "benefit_enrolments_policy_id_benefit_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."benefit_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_enrolments" ADD CONSTRAINT "benefit_enrolments_version_id_benefit_policy_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."benefit_policy_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_enrolments" ADD CONSTRAINT "benefit_enrolments_window_id_benefit_windows_id_fk" FOREIGN KEY ("window_id") REFERENCES "public"."benefit_windows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_esi_cover" ADD CONSTRAINT "benefit_esi_cover_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_esi_cover" ADD CONSTRAINT "benefit_esi_cover_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_members" ADD CONSTRAINT "benefit_members_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_members" ADD CONSTRAINT "benefit_members_policy_id_benefit_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."benefit_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_members" ADD CONSTRAINT "benefit_members_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_members" ADD CONSTRAINT "benefit_members_dependant_id_benefit_dependants_id_fk" FOREIGN KEY ("dependant_id") REFERENCES "public"."benefit_dependants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_members" ADD CONSTRAINT "benefit_members_added_by_enrolment_id_benefit_enrolments_id_fk" FOREIGN KEY ("added_by_enrolment_id") REFERENCES "public"."benefit_enrolments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_members" ADD CONSTRAINT "benefit_members_ended_by_enrolment_id_benefit_enrolments_id_fk" FOREIGN KEY ("ended_by_enrolment_id") REFERENCES "public"."benefit_enrolments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_policies" ADD CONSTRAINT "benefit_policies_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_policy_rates" ADD CONSTRAINT "benefit_policy_rates_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_policy_rates" ADD CONSTRAINT "benefit_policy_rates_version_id_benefit_policy_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."benefit_policy_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_policy_rates" ADD CONSTRAINT "benefit_policy_rates_grade_id_grades_id_fk" FOREIGN KEY ("grade_id") REFERENCES "public"."grades"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_policy_versions" ADD CONSTRAINT "benefit_policy_versions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_policy_versions" ADD CONSTRAINT "benefit_policy_versions_policy_id_benefit_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."benefit_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_premium_recoveries" ADD CONSTRAINT "benefit_premium_recoveries_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_premium_recoveries" ADD CONSTRAINT "benefit_premium_recoveries_deduction_id_benefit_deductions_id_fk" FOREIGN KEY ("deduction_id") REFERENCES "public"."benefit_deductions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_premium_recoveries" ADD CONSTRAINT "benefit_premium_recoveries_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_premium_recoveries" ADD CONSTRAINT "benefit_premium_recoveries_policy_id_benefit_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."benefit_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_premium_recoveries" ADD CONSTRAINT "benefit_premium_recoveries_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_premium_recoveries" ADD CONSTRAINT "benefit_premium_recoveries_enrolment_id_benefit_enrolments_id_fk" FOREIGN KEY ("enrolment_id") REFERENCES "public"."benefit_enrolments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_settings" ADD CONSTRAINT "benefit_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_windows" ADD CONSTRAINT "benefit_windows_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_windows" ADD CONSTRAINT "benefit_windows_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "benefit_windows" ADD CONSTRAINT "benefit_windows_policy_id_benefit_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."benefit_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "benefit_cards_member_idx" ON "benefit_cards" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "benefit_claim_events_idx" ON "benefit_claim_events" USING btree ("claim_id");--> statement-breakpoint
CREATE INDEX "benefit_claims_person_idx" ON "benefit_claims" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "benefit_deductions_person_idx" ON "benefit_deductions" USING btree ("person_id","policy_id");--> statement-breakpoint
CREATE INDEX "benefit_dependants_person_idx" ON "benefit_dependants" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "benefit_endorsement_lines_idx" ON "benefit_endorsement_lines" USING btree ("endorsement_id");--> statement-breakpoint
CREATE INDEX "benefit_endorsement_lines_member_idx" ON "benefit_endorsement_lines" USING btree ("member_id");--> statement-breakpoint
CREATE UNIQUE INDEX "benefit_endorsements_number_uq" ON "benefit_endorsements" USING btree ("policy_id","number");--> statement-breakpoint
CREATE INDEX "benefit_enrolment_members_idx" ON "benefit_enrolment_members" USING btree ("enrolment_id");--> statement-breakpoint
CREATE INDEX "benefit_enrolments_person_idx" ON "benefit_enrolments" USING btree ("person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "benefit_enrolments_open_uq" ON "benefit_enrolments" USING btree ("person_id","policy_id") WHERE "benefit_enrolments"."status" in ('pending', 'sent_back');--> statement-breakpoint
CREATE UNIQUE INDEX "benefit_esi_cover_person_uq" ON "benefit_esi_cover" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "benefit_members_person_idx" ON "benefit_members" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "benefit_members_policy_idx" ON "benefit_members" USING btree ("policy_id","member_number");--> statement-breakpoint
CREATE UNIQUE INDEX "benefit_policies_number_uq" ON "benefit_policies" USING btree ("org_id","insurer","policy_number","period_from");--> statement-breakpoint
CREATE INDEX "benefit_policy_rates_version_idx" ON "benefit_policy_rates" USING btree ("version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "benefit_policy_versions_uq" ON "benefit_policy_versions" USING btree ("policy_id","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "benefit_premium_recoveries_month_uq" ON "benefit_premium_recoveries" USING btree ("person_id","policy_id","month","run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "benefit_settings_org_uq" ON "benefit_settings" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "benefit_windows_person_idx" ON "benefit_windows" USING btree ("person_id","closes_on");--> statement-breakpoint
CREATE UNIQUE INDEX "benefit_windows_proof_uq" ON "benefit_windows" USING btree ("proof_document_id") WHERE "benefit_windows"."reason" = 'life_event';--> statement-breakpoint
CREATE POLICY "org_isolation" ON "benefit_cards" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("benefit_cards"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("benefit_cards"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "benefit_claim_events" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("benefit_claim_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("benefit_claim_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "benefit_claims" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("benefit_claims"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("benefit_claims"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "benefit_deductions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("benefit_deductions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("benefit_deductions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "benefit_dependants" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("benefit_dependants"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("benefit_dependants"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "benefit_endorsement_lines" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("benefit_endorsement_lines"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("benefit_endorsement_lines"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "benefit_endorsements" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("benefit_endorsements"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("benefit_endorsements"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "benefit_enrolment_members" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("benefit_enrolment_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("benefit_enrolment_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "benefit_enrolments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("benefit_enrolments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("benefit_enrolments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "benefit_esi_cover" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("benefit_esi_cover"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("benefit_esi_cover"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "benefit_members" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("benefit_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("benefit_members"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "benefit_policies" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("benefit_policies"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("benefit_policies"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "benefit_policy_rates" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("benefit_policy_rates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("benefit_policy_rates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "benefit_policy_versions" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("benefit_policy_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("benefit_policy_versions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "benefit_premium_recoveries" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("benefit_premium_recoveries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("benefit_premium_recoveries"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "benefit_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("benefit_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("benefit_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "benefit_windows" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("benefit_windows"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("benefit_windows"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- BEGIN hand-written block (WP-45). If this migration is renumbered, regenerate and re-append.
-- Who reads what in benefits, enforced in the database whatever a service forgets. The functions
-- read the signed-in user from `app.user_id` (set by withScope); unset, they answer no.
-- ============================================================================================
CREATE FUNCTION ben_uid() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;
--> statement-breakpoint
CREATE FUNCTION ben_org() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;
--> statement-breakpoint
-- Does the signed-in user hold one of these grants today, for more than their own or their team?
CREATE FUNCTION ben_holds(p_permissions text[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.role_assignments a
    JOIN public.role_permissions rp ON rp.role_id = a.role_id AND rp.org_id = a.org_id
    JOIN public.orgs o ON o.id = a.org_id
    WHERE a.user_id = public.ben_uid() AND a.org_id = public.ben_org()
      AND a.effective_from <= (now() AT TIME ZONE o.timezone)::date
      AND (a.effective_to IS NULL OR a.effective_to >= (now() AT TIME ZONE o.timezone)::date)
      AND a.scope_type IN ('all', 'entity', 'department')
      AND rp.scope_limit IS NULL
      AND rp.permission = ANY (p_permissions)
  )
$$;
--> statement-breakpoint
CREATE FUNCTION ben_is_admin() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT public.ben_holds(ARRAY['*', 'benefits.*',
    'benefits.enrolment.*', 'benefits.enrolment.read', 'benefits.enrolment.manage',
    'benefits.claim.*', 'benefits.claim.read', 'benefits.claim.manage', 'benefits.insurer.export'])
$$;
--> statement-breakpoint
CREATE FUNCTION ben_reads_pay() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT public.ben_holds(ARRAY['*', 'payroll.*', 'payroll.run.*', 'payroll.run.read'])
$$;
--> statement-breakpoint
CREATE FUNCTION ben_is_self(p_person uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.people p
    WHERE p.id = p_person AND p.org_id = public.ben_org() AND p.user_id = public.ben_uid()
  )
$$;
--> statement-breakpoint
-- The benefits administrator, or the approval of this person's enrolment being carried out.
CREATE FUNCTION ben_manages(p_person uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('solarhr.benefits_apply', true), '') = p_person::text
    OR public.ben_is_admin()
$$;
--> statement-breakpoint
CREATE FUNCTION ben_sees(p_person uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT public.ben_is_self(p_person) OR public.ben_manages(p_person) $$;
--> statement-breakpoint
-- Tables naming dependants, members, proofs or claims: the person and the administrator only.
CREATE POLICY ben_private ON benefit_dependants AS RESTRICTIVE FOR ALL TO solarhr_app
  USING (ben_sees(person_id)) WITH CHECK (ben_sees(person_id));
--> statement-breakpoint
CREATE POLICY ben_private ON benefit_windows AS RESTRICTIVE FOR ALL TO solarhr_app
  USING (ben_sees(person_id))
  WITH CHECK (ben_sees(person_id) AND (reason <> 'hr' OR ben_manages(person_id)));
--> statement-breakpoint
CREATE POLICY ben_private ON benefit_enrolments AS RESTRICTIVE FOR ALL TO solarhr_app
  USING (ben_sees(person_id)) WITH CHECK (ben_sees(person_id));
--> statement-breakpoint
CREATE POLICY ben_private ON benefit_enrolment_members AS RESTRICTIVE FOR ALL TO solarhr_app
  USING (ben_sees(person_id)) WITH CHECK (ben_sees(person_id));
--> statement-breakpoint
CREATE POLICY ben_private ON benefit_claims AS RESTRICTIVE FOR ALL TO solarhr_app
  USING (ben_sees(person_id)) WITH CHECK (ben_sees(person_id));
--> statement-breakpoint
CREATE POLICY ben_private ON benefit_claim_events AS RESTRICTIVE FOR ALL TO solarhr_app
  USING (ben_sees(person_id)) WITH CHECK (ben_sees(person_id));
--> statement-breakpoint
-- Members and cards: read as above, written only by the administrator or an approval.
CREATE POLICY ben_read ON benefit_members AS RESTRICTIVE FOR SELECT TO solarhr_app
  USING (ben_sees(person_id));
--> statement-breakpoint
CREATE POLICY ben_add ON benefit_members AS RESTRICTIVE FOR INSERT TO solarhr_app
  WITH CHECK (ben_manages(person_id));
--> statement-breakpoint
CREATE POLICY ben_change ON benefit_members AS RESTRICTIVE FOR UPDATE TO solarhr_app
  USING (ben_manages(person_id)) WITH CHECK (ben_manages(person_id));
--> statement-breakpoint
CREATE POLICY ben_read ON benefit_cards AS RESTRICTIVE FOR SELECT TO solarhr_app
  USING (ben_sees(person_id));
--> statement-breakpoint
CREATE POLICY ben_add ON benefit_cards AS RESTRICTIVE FOR INSERT TO solarhr_app
  WITH CHECK (ben_manages(person_id));
--> statement-breakpoint
CREATE POLICY ben_private ON benefit_endorsements AS RESTRICTIVE FOR ALL TO solarhr_app
  USING (ben_is_admin()) WITH CHECK (ben_is_admin());
--> statement-breakpoint
CREATE POLICY ben_private ON benefit_endorsement_lines AS RESTRICTIVE FOR ALL TO solarhr_app
  USING (ben_is_admin()) WITH CHECK (ben_is_admin());
--> statement-breakpoint
-- What payroll reads: amounts, dates and rules; never a dependant, a member or a claim.
CREATE POLICY ben_read ON benefit_deductions AS RESTRICTIVE FOR SELECT TO solarhr_app
  USING (ben_sees(person_id) OR ben_reads_pay());
--> statement-breakpoint
CREATE POLICY ben_add ON benefit_deductions AS RESTRICTIVE FOR INSERT TO solarhr_app
  WITH CHECK (ben_manages(person_id));
--> statement-breakpoint
CREATE POLICY ben_change ON benefit_deductions AS RESTRICTIVE FOR UPDATE TO solarhr_app
  USING (ben_manages(person_id)) WITH CHECK (ben_manages(person_id));
--> statement-breakpoint
CREATE POLICY ben_read ON benefit_premium_recoveries AS RESTRICTIVE FOR SELECT TO solarhr_app
  USING (ben_sees(person_id) OR ben_reads_pay());
--> statement-breakpoint
-- A run writes what it took; a write-off is written only while its approval is being carried out.
CREATE POLICY ben_add ON benefit_premium_recoveries AS RESTRICTIVE FOR INSERT TO solarhr_app
  WITH CHECK (
    (ben_reads_pay() AND run_id IS NOT NULL)
    OR coalesce(current_setting('solarhr.benefits_apply', true), '') = person_id::text
  );
--> statement-breakpoint
CREATE POLICY ben_read ON benefit_esi_cover AS RESTRICTIVE FOR SELECT TO solarhr_app
  USING (ben_sees(person_id) OR ben_reads_pay());
--> statement-breakpoint
CREATE POLICY ben_add ON benefit_esi_cover AS RESTRICTIVE FOR INSERT TO solarhr_app
  WITH CHECK (ben_reads_pay() OR ben_manages(person_id));
--> statement-breakpoint
CREATE POLICY ben_change ON benefit_esi_cover AS RESTRICTIVE FOR UPDATE TO solarhr_app
  USING (ben_reads_pay() OR ben_manages(person_id))
  WITH CHECK (ben_reads_pay() OR ben_manages(person_id));
--> statement-breakpoint
-- One open cover per person covered, and one open deduction per person and policy.
CREATE UNIQUE INDEX benefit_members_open_uq ON benefit_members (policy_id, person_id, (coalesce(dependant_id, person_id)))
  WHERE cover_to IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX benefit_deductions_open_uq ON benefit_deductions (person_id, policy_id) WHERE to_date IS NULL;
--> statement-breakpoint
-- A policy's terms and rates change only while it is a draft; later terms are new rows.
CREATE FUNCTION ben_terms_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_version uuid;
  v_status text;
BEGIN
  IF TG_TABLE_NAME = 'benefit_policy_versions' THEN
    v_version := OLD.id;
  ELSIF TG_OP = 'INSERT' THEN
    v_version := NEW.version_id;
  ELSE
    v_version := OLD.version_id;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF EXISTS (SELECT 1 FROM benefit_enrolments e WHERE e.version_id = v_version) THEN
      RAISE EXCEPTION 'benefit terms in use cannot change';
    END IF;
    RETURN NEW;
  END IF;
  SELECT p.status::text INTO v_status
    FROM benefit_policy_versions v JOIN benefit_policies p ON p.id = v.policy_id
    WHERE v.id = v_version;
  IF v_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'benefit terms of a policy that is not a draft cannot change';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER benefit_policy_versions_guard BEFORE UPDATE OR DELETE ON benefit_policy_versions
  FOR EACH ROW EXECUTE FUNCTION ben_terms_guard();
--> statement-breakpoint
CREATE TRIGGER benefit_policy_rates_guard BEFORE INSERT OR UPDATE OR DELETE ON benefit_policy_rates
  FOR EACH ROW EXECUTE FUNCTION ben_terms_guard();
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON benefit_settings, benefit_policies, benefit_dependants, benefit_windows,
  benefit_enrolments, benefit_enrolment_members, benefit_members, benefit_cards, benefit_claims,
  benefit_deductions, benefit_esi_cover FROM solarhr_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON benefit_enrolment_members, benefit_cards, benefit_claim_events,
  benefit_premium_recoveries, benefit_endorsements, benefit_endorsement_lines FROM solarhr_app;
-- END hand-written block (WP-45)
