CREATE TYPE "public"."asset_family" AS ENUM('equipment', 'consumable', 'access');--> statement-breakpoint
CREATE TYPE "public"."asset_status" AS ENUM('in_stock', 'issued', 'under_repair', 'lost', 'retired');--> statement-breakpoint
CREATE TYPE "public"."movement_kind" AS ENUM('transfer', 'promotion', 'redesignation');--> statement-breakpoint
CREATE TABLE "asset_clearance_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"clearance_id" uuid NOT NULL,
	"holding_id" uuid NOT NULL,
	"description" text NOT NULL,
	"outcome" text DEFAULT 'pending' NOT NULL,
	"note" text,
	"computed_paise" bigint DEFAULT 0 NOT NULL,
	"final_paise" bigint DEFAULT 0 NOT NULL,
	"adjust_reason" text,
	"basis" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_clearance_lines_uq" UNIQUE("clearance_id","holding_id"),
	CONSTRAINT "asset_clearance_lines_outcome_ck" CHECK ("asset_clearance_lines"."outcome" in ('pending', 'returned', 'returned_damaged', 'not_returned')),
	CONSTRAINT "asset_clearance_lines_amount_ck" CHECK ("asset_clearance_lines"."computed_paise" >= 0 and "asset_clearance_lines"."final_paise" >= 0),
	CONSTRAINT "asset_clearance_lines_reason_ck" CHECK ("asset_clearance_lines"."final_paise" = "asset_clearance_lines"."computed_paise" or "asset_clearance_lines"."adjust_reason" is not null)
);
--> statement-breakpoint
ALTER TABLE "asset_clearance_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "asset_clearances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"clearance_date" date NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"note" text,
	"total_paise" bigint DEFAULT 0 NOT NULL,
	"returned_reason" text,
	"submitted_by" uuid,
	"submitted_at" timestamp with time zone,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_clearances_status_ck" CHECK ("asset_clearances"."status" in ('draft', 'pending', 'approved', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "asset_clearances" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "asset_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"on_date" date NOT NULL,
	"person_id" uuid,
	"actor_id" uuid,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "asset_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "asset_handovers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"issued_on" date NOT NULL,
	"status" text DEFAULT 'issued' NOT NULL,
	"note" text,
	"kit_id" uuid,
	"document_id" uuid,
	"signing_request_id" uuid,
	"acknowledged_at" timestamp with time zone,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_handovers_status_ck" CHECK ("asset_handovers"."status" in ('issued', 'acknowledged', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "asset_handovers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "asset_holdings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"handover_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"type_id" uuid NOT NULL,
	"family" "asset_family" NOT NULL,
	"asset_id" uuid,
	"quantity" integer DEFAULT 1 NOT NULL,
	"size" text,
	"system_name" text,
	"access_level" text,
	"issued_on" date NOT NULL,
	"issue_condition" text DEFAULT 'good' NOT NULL,
	"issue_note" text,
	"replacement_due_on" date,
	"outcome" text DEFAULT 'held' NOT NULL,
	"returned_on" date,
	"return_condition" text,
	"return_note" text,
	"clearance_id" uuid,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_holdings_quantity_ck" CHECK ("asset_holdings"."quantity" > 0),
	CONSTRAINT "asset_holdings_outcome_ck" CHECK ("asset_holdings"."outcome" in ('held', 'returned', 'returned_damaged', 'not_returned', 'cancelled')),
	CONSTRAINT "asset_holdings_dates_ck" CHECK ("asset_holdings"."returned_on" is null or "asset_holdings"."returned_on" >= "asset_holdings"."issued_on")
);
--> statement-breakpoint
ALTER TABLE "asset_holdings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "asset_kit_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kit_id" uuid NOT NULL,
	"type_id" uuid NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"access_level" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "asset_kit_items_quantity_ck" CHECK ("asset_kit_items"."quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "asset_kit_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "asset_kits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"designation_id" uuid,
	"grade_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_kits_org_name_uq" UNIQUE("org_id","name")
);
--> statement-breakpoint
ALTER TABLE "asset_kits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "asset_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ref_id" uuid NOT NULL,
	"due_on" date NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_reminders_uq" UNIQUE("org_id","kind","ref_id","due_on"),
	CONSTRAINT "asset_reminders_kind_ck" CHECK ("asset_reminders"."kind" in ('warranty', 'replacement'))
);
--> statement-breakpoint
ALTER TABLE "asset_reminders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "asset_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"holding_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"occurred_on" date NOT NULL,
	"description" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"resolution" text,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_reports_kind_ck" CHECK ("asset_reports"."kind" in ('lost', 'damaged')),
	CONSTRAINT "asset_reports_status_ck" CHECK ("asset_reports"."status" in ('open', 'closed'))
);
--> statement-breakpoint
ALTER TABLE "asset_reports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "asset_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"family" "asset_family" NOT NULL,
	"requires_serial" boolean DEFAULT false NOT NULL,
	"sizes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"replacement_days" integer,
	"system_name" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_types_org_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "asset_types_interval_ck" CHECK ("asset_types"."replacement_days" is null or "asset_types"."replacement_days" > 0)
);
--> statement-breakpoint
ALTER TABLE "asset_types" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "asset_write_offs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"to_status" "asset_status" NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"holding_id" uuid,
	"computed_paise" bigint,
	"recovery_paise" bigint,
	"recovery_reason" text,
	"recovery_basis" jsonb,
	"decided_at" timestamp with time zone,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_write_offs_to_ck" CHECK ("asset_write_offs"."to_status" in ('lost', 'retired')),
	CONSTRAINT "asset_write_offs_status_ck" CHECK ("asset_write_offs"."status" in ('pending', 'approved', 'rejected', 'withdrawn'))
);
--> statement-breakpoint
ALTER TABLE "asset_write_offs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"type_id" uuid NOT NULL,
	"tag" text NOT NULL,
	"serial_no" text,
	"name" text NOT NULL,
	"purchase_date" date,
	"purchase_value_paise" bigint,
	"warranty_end" date,
	"status" "asset_status" DEFAULT 'in_stock' NOT NULL,
	"location_id" uuid,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"custodian_person_id" uuid,
	"note" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assets_value_ck" CHECK ("assets"."purchase_value_paise" is null or "assets"."purchase_value_paise" >= 0)
);
--> statement-breakpoint
ALTER TABLE "assets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "movement_letters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"movement_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"document_id" uuid,
	"signing_request_id" uuid,
	"acknowledged_at" timestamp with time zone,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "movement_letters_movement_uq" UNIQUE("movement_id"),
	CONSTRAINT "movement_letters_status_ck" CHECK ("movement_letters"."status" in ('queued', 'waiting_for_template', 'ready', 'acknowledged'))
);
--> statement-breakpoint
ALTER TABLE "movement_letters" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "movement_pay_markers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"movement_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"effective_on" date NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"handled_by" uuid,
	"handled_at" timestamp with time zone,
	"handled_ref" text,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "movement_pay_markers_movement_uq" UNIQUE("movement_id"),
	CONSTRAINT "movement_pay_markers_status_ck" CHECK ("movement_pay_markers"."status" in ('pending', 'handled'))
);
--> statement-breakpoint
ALTER TABLE "movement_pay_markers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" "movement_kind" NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"effective_on" date NOT NULL,
	"from_employment_id" uuid NOT NULL,
	"from_position_id" uuid NOT NULL,
	"to_position_id" uuid,
	"changes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"before" jsonb NOT NULL,
	"after" jsonb NOT NULL,
	"team_handling" text,
	"team_to_position_id" uuid,
	"pay_revision" boolean DEFAULT false NOT NULL,
	"reason" text NOT NULL,
	"approved_by" uuid,
	"decided_at" timestamp with time zone,
	"applied_at" timestamp with time zone,
	"change_request_id" uuid,
	"apply_attempts" integer DEFAULT 0 NOT NULL,
	"failure_code" text,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "movements_status_ck" CHECK ("movements"."status" in ('pending', 'sent_back', 'scheduled', 'applied', 'rejected', 'withdrawn', 'cancelled', 'failed')),
	CONSTRAINT "movements_team_ck" CHECK ("movements"."team_handling" is null or "movements"."team_handling" in ('stay', 'follow', 'reassign'))
);
--> statement-breakpoint
ALTER TABLE "movements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "person_celebration_preferences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"hide_birthday" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "person_celebration_preferences" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "person_change_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"section" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"effective_from" date NOT NULL,
	"field_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"before" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sealed_record_id" uuid,
	"note" text,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_comment" text,
	"legal_entity_id" uuid,
	"department_id" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "person_change_requests_status_ck" CHECK ("person_change_requests"."status" in ('pending', 'sent_back', 'approved', 'rejected', 'withdrawn'))
);
--> statement-breakpoint
ALTER TABLE "person_change_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "employments" ADD COLUMN "continued_by_employment_id" uuid;--> statement-breakpoint
ALTER TABLE "asset_clearance_lines" ADD CONSTRAINT "asset_clearance_lines_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_clearance_lines" ADD CONSTRAINT "asset_clearance_lines_clearance_id_asset_clearances_id_fk" FOREIGN KEY ("clearance_id") REFERENCES "public"."asset_clearances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_clearance_lines" ADD CONSTRAINT "asset_clearance_lines_holding_id_asset_holdings_id_fk" FOREIGN KEY ("holding_id") REFERENCES "public"."asset_holdings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_clearances" ADD CONSTRAINT "asset_clearances_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_clearances" ADD CONSTRAINT "asset_clearances_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_clearances" ADD CONSTRAINT "asset_clearances_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_clearances" ADD CONSTRAINT "asset_clearances_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_events" ADD CONSTRAINT "asset_events_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_events" ADD CONSTRAINT "asset_events_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_events" ADD CONSTRAINT "asset_events_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_handovers" ADD CONSTRAINT "asset_handovers_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_handovers" ADD CONSTRAINT "asset_handovers_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_handovers" ADD CONSTRAINT "asset_handovers_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_handovers" ADD CONSTRAINT "asset_handovers_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_holdings" ADD CONSTRAINT "asset_holdings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_holdings" ADD CONSTRAINT "asset_holdings_handover_id_asset_handovers_id_fk" FOREIGN KEY ("handover_id") REFERENCES "public"."asset_handovers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_holdings" ADD CONSTRAINT "asset_holdings_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_holdings" ADD CONSTRAINT "asset_holdings_type_id_asset_types_id_fk" FOREIGN KEY ("type_id") REFERENCES "public"."asset_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_holdings" ADD CONSTRAINT "asset_holdings_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_holdings" ADD CONSTRAINT "asset_holdings_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_holdings" ADD CONSTRAINT "asset_holdings_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_kit_items" ADD CONSTRAINT "asset_kit_items_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_kit_items" ADD CONSTRAINT "asset_kit_items_kit_id_asset_kits_id_fk" FOREIGN KEY ("kit_id") REFERENCES "public"."asset_kits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_kit_items" ADD CONSTRAINT "asset_kit_items_type_id_asset_types_id_fk" FOREIGN KEY ("type_id") REFERENCES "public"."asset_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_kits" ADD CONSTRAINT "asset_kits_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_kits" ADD CONSTRAINT "asset_kits_designation_id_designations_id_fk" FOREIGN KEY ("designation_id") REFERENCES "public"."designations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_kits" ADD CONSTRAINT "asset_kits_grade_id_grades_id_fk" FOREIGN KEY ("grade_id") REFERENCES "public"."grades"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_reminders" ADD CONSTRAINT "asset_reminders_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_reports" ADD CONSTRAINT "asset_reports_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_reports" ADD CONSTRAINT "asset_reports_holding_id_asset_holdings_id_fk" FOREIGN KEY ("holding_id") REFERENCES "public"."asset_holdings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_reports" ADD CONSTRAINT "asset_reports_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_reports" ADD CONSTRAINT "asset_reports_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_reports" ADD CONSTRAINT "asset_reports_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_types" ADD CONSTRAINT "asset_types_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_write_offs" ADD CONSTRAINT "asset_write_offs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_write_offs" ADD CONSTRAINT "asset_write_offs_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_write_offs" ADD CONSTRAINT "asset_write_offs_holding_id_asset_holdings_id_fk" FOREIGN KEY ("holding_id") REFERENCES "public"."asset_holdings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_write_offs" ADD CONSTRAINT "asset_write_offs_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_write_offs" ADD CONSTRAINT "asset_write_offs_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_type_id_asset_types_id_fk" FOREIGN KEY ("type_id") REFERENCES "public"."asset_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_custodian_person_id_people_id_fk" FOREIGN KEY ("custodian_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movement_letters" ADD CONSTRAINT "movement_letters_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movement_letters" ADD CONSTRAINT "movement_letters_movement_id_movements_id_fk" FOREIGN KEY ("movement_id") REFERENCES "public"."movements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movement_letters" ADD CONSTRAINT "movement_letters_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movement_letters" ADD CONSTRAINT "movement_letters_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movement_letters" ADD CONSTRAINT "movement_letters_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movement_pay_markers" ADD CONSTRAINT "movement_pay_markers_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movement_pay_markers" ADD CONSTRAINT "movement_pay_markers_movement_id_movements_id_fk" FOREIGN KEY ("movement_id") REFERENCES "public"."movements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movement_pay_markers" ADD CONSTRAINT "movement_pay_markers_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movement_pay_markers" ADD CONSTRAINT "movement_pay_markers_employment_id_employments_id_fk" FOREIGN KEY ("employment_id") REFERENCES "public"."employments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movement_pay_markers" ADD CONSTRAINT "movement_pay_markers_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movement_pay_markers" ADD CONSTRAINT "movement_pay_markers_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movements" ADD CONSTRAINT "movements_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movements" ADD CONSTRAINT "movements_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movements" ADD CONSTRAINT "movements_from_employment_id_employments_id_fk" FOREIGN KEY ("from_employment_id") REFERENCES "public"."employments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movements" ADD CONSTRAINT "movements_from_position_id_positions_id_fk" FOREIGN KEY ("from_position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movements" ADD CONSTRAINT "movements_to_position_id_positions_id_fk" FOREIGN KEY ("to_position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movements" ADD CONSTRAINT "movements_team_to_position_id_positions_id_fk" FOREIGN KEY ("team_to_position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movements" ADD CONSTRAINT "movements_change_request_id_position_change_requests_id_fk" FOREIGN KEY ("change_request_id") REFERENCES "public"."position_change_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movements" ADD CONSTRAINT "movements_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movements" ADD CONSTRAINT "movements_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_celebration_preferences" ADD CONSTRAINT "person_celebration_preferences_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_celebration_preferences" ADD CONSTRAINT "person_celebration_preferences_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_change_requests" ADD CONSTRAINT "person_change_requests_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_change_requests" ADD CONSTRAINT "person_change_requests_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_change_requests" ADD CONSTRAINT "person_change_requests_legal_entity_id_legal_entities_id_fk" FOREIGN KEY ("legal_entity_id") REFERENCES "public"."legal_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_change_requests" ADD CONSTRAINT "person_change_requests_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "asset_clearances_person_idx" ON "asset_clearances" USING btree ("person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "asset_clearances_open_uq" ON "asset_clearances" USING btree ("person_id") WHERE "asset_clearances"."status" in ('draft', 'pending');--> statement-breakpoint
CREATE INDEX "asset_events_asset_idx" ON "asset_events" USING btree ("asset_id","created_at");--> statement-breakpoint
CREATE INDEX "asset_handovers_person_idx" ON "asset_handovers" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "asset_holdings_person_idx" ON "asset_holdings" USING btree ("person_id","outcome");--> statement-breakpoint
CREATE INDEX "asset_holdings_handover_idx" ON "asset_holdings" USING btree ("handover_id");--> statement-breakpoint
CREATE UNIQUE INDEX "asset_holdings_open_asset_uq" ON "asset_holdings" USING btree ("asset_id") WHERE "asset_holdings"."outcome" = 'held' and "asset_holdings"."asset_id" is not null;--> statement-breakpoint
CREATE INDEX "asset_kit_items_kit_idx" ON "asset_kit_items" USING btree ("kit_id");--> statement-breakpoint
CREATE INDEX "asset_reports_status_idx" ON "asset_reports" USING btree ("org_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "asset_reports_open_uq" ON "asset_reports" USING btree ("holding_id") WHERE "asset_reports"."status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "asset_write_offs_open_uq" ON "asset_write_offs" USING btree ("asset_id") WHERE "asset_write_offs"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "assets_tag_uq" ON "assets" USING btree ("org_id",lower("tag"));--> statement-breakpoint
CREATE UNIQUE INDEX "assets_serial_uq" ON "assets" USING btree ("org_id",lower("serial_no")) WHERE "assets"."serial_no" is not null;--> statement-breakpoint
CREATE INDEX "assets_status_idx" ON "assets" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "movements_person_idx" ON "movements" USING btree ("person_id","effective_on");--> statement-breakpoint
CREATE INDEX "movements_status_idx" ON "movements" USING btree ("org_id","status","effective_on");--> statement-breakpoint
CREATE UNIQUE INDEX "movements_open_uq" ON "movements" USING btree ("person_id") WHERE "movements"."status" in ('pending', 'sent_back', 'scheduled');--> statement-breakpoint
CREATE UNIQUE INDEX "person_celebration_preferences_person_uq" ON "person_celebration_preferences" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "person_change_requests_person_idx" ON "person_change_requests" USING btree ("person_id","status");--> statement-breakpoint
CREATE INDEX "person_change_requests_status_idx" ON "person_change_requests" USING btree ("org_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "person_change_requests_pending_uq" ON "person_change_requests" USING btree ("person_id","field_key") WHERE "person_change_requests"."status" = 'pending';--> statement-breakpoint
ALTER TABLE "employments" ADD CONSTRAINT "employments_continued_by_employment_id_employments_id_fk" FOREIGN KEY ("continued_by_employment_id") REFERENCES "public"."employments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "employments_continued_by_idx" ON "employments" USING btree ("continued_by_employment_id");--> statement-breakpoint
ALTER TABLE "employments" ADD CONSTRAINT "employments_continued_closed_ck" CHECK ("employments"."continued_by_employment_id" is null or "employments"."end_date" is not null);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "asset_clearance_lines" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("asset_clearance_lines"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("asset_clearance_lines"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "asset_clearances" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("asset_clearances"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("asset_clearances"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "asset_events" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("asset_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("asset_events"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "asset_handovers" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("asset_handovers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("asset_handovers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "asset_holdings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("asset_holdings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("asset_holdings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "asset_kit_items" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("asset_kit_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("asset_kit_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "asset_kits" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("asset_kits"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("asset_kits"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "asset_reminders" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("asset_reminders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("asset_reminders"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "asset_reports" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("asset_reports"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("asset_reports"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "asset_types" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("asset_types"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("asset_types"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "asset_write_offs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("asset_write_offs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("asset_write_offs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "assets" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("assets"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("assets"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "movement_letters" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("movement_letters"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("movement_letters"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "movement_pay_markers" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("movement_pay_markers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("movement_pay_markers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "movements" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("movements"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("movements"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "person_celebration_preferences" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("person_celebration_preferences"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("person_celebration_preferences"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "person_change_requests" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("person_change_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("person_change_requests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- Guards of WP-55. History is insert-only, a closed or decided row never changes, and the
-- application hard-deletes nothing except the lines of a kit being edited.
CREATE FUNCTION asset_holdings_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'holdings are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.org_id, NEW.handover_id, NEW.person_id, NEW.type_id, NEW.family, NEW.asset_id,
      NEW.quantity, NEW.size, NEW.system_name, NEW.access_level, NEW.issued_on,
      NEW.issue_condition, NEW.issue_note)
     IS DISTINCT FROM
     (OLD.org_id, OLD.handover_id, OLD.person_id, OLD.type_id, OLD.family, OLD.asset_id,
      OLD.quantity, OLD.size, OLD.system_name, OLD.access_level, OLD.issued_on,
      OLD.issue_condition, OLD.issue_note) THEN
    RAISE EXCEPTION 'what was issued cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.outcome <> 'held' AND (NEW.outcome, NEW.returned_on, NEW.return_condition)
     IS DISTINCT FROM (OLD.outcome, OLD.returned_on, OLD.return_condition) THEN
    RAISE EXCEPTION 'a closed holding cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER asset_holdings_guard_ck
  BEFORE UPDATE OR DELETE ON asset_holdings
  FOR EACH ROW EXECUTE FUNCTION asset_holdings_guard();
--> statement-breakpoint
-- Lines are written, and dropped when a thing comes back, while the clearance is a draft; once
-- submitted the figures stand.
CREATE FUNCTION asset_clearance_lines_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE parent text;
BEGIN
  SELECT status INTO parent FROM asset_clearances
   WHERE id = COALESCE(NEW.clearance_id, OLD.clearance_id);
  IF parent IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'the lines of a submitted clearance cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
--> statement-breakpoint
CREATE TRIGGER asset_clearance_lines_guard_ck
  BEFORE INSERT OR UPDATE OR DELETE ON asset_clearance_lines
  FOR EACH ROW EXECUTE FUNCTION asset_clearance_lines_guard();
--> statement-breakpoint
CREATE FUNCTION asset_clearances_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- Who may see it follows the person when they move; nothing else of a decided clearance changes.
  IF OLD.status IN ('approved', 'cancelled')
     AND (to_jsonb(NEW) - ARRAY['legal_entity_id', 'department_id', 'updated_at'])
         IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['legal_entity_id', 'department_id', 'updated_at']) THEN
    RAISE EXCEPTION 'a decided clearance cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'pending' AND NEW.status = 'pending' AND NEW.total_paise <> OLD.total_paise THEN
    RAISE EXCEPTION 'the total of a submitted clearance cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER asset_clearances_guard_ck
  BEFORE UPDATE ON asset_clearances
  FOR EACH ROW EXECUTE FUNCTION asset_clearances_guard();
--> statement-breakpoint
-- A decided write-off is history; only who may see it follows the person.
CREATE FUNCTION asset_write_offs_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'pending'
     AND (to_jsonb(NEW) - ARRAY['legal_entity_id', 'department_id', 'updated_at'])
         IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['legal_entity_id', 'department_id', 'updated_at']) THEN
    RAISE EXCEPTION 'a decided write-off cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER asset_write_offs_guard_ck
  BEFORE UPDATE ON asset_write_offs
  FOR EACH ROW EXECUTE FUNCTION asset_write_offs_guard();
--> statement-breakpoint
-- A finished movement is history.
CREATE FUNCTION movements_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('applied', 'rejected', 'withdrawn', 'cancelled') THEN
    RAISE EXCEPTION 'a finished movement cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER movements_guard_ck
  BEFORE UPDATE ON movements
  FOR EACH ROW EXECUTE FUNCTION movements_guard();
--> statement-breakpoint
CREATE FUNCTION person_change_requests_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('approved', 'rejected', 'withdrawn') THEN
    RAISE EXCEPTION 'a decided change request cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER person_change_requests_guard_ck
  BEFORE UPDATE ON person_change_requests
  FOR EACH ROW EXECUTE FUNCTION person_change_requests_guard();
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON asset_events, asset_reminders FROM solarhr_app;
--> statement-breakpoint
-- Draft lines may be deleted (the trigger above allows no other); the table is never truncated,
-- which neither triggers nor row security would see.
REVOKE TRUNCATE ON asset_clearance_lines FROM solarhr_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON asset_types, assets, asset_handovers, asset_holdings, asset_kits, asset_reports, asset_clearances, asset_write_offs, movements, movement_pay_markers, movement_letters, person_change_requests, person_celebration_preferences FROM solarhr_app;
--> statement-breakpoint
-- A closed seat period of a moved person is history: it is written once and never changed.
CREATE FUNCTION employments_history_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.continued_by_employment_id IS NOT NULL THEN
    RAISE EXCEPTION 'an earlier seat period cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER employments_history_guard_ck
  BEFORE UPDATE ON employments
  FOR EACH ROW EXECUTE FUNCTION employments_history_guard();
