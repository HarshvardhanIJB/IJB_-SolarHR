CREATE TABLE "petty_cash_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"float_id" uuid,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"legal_entity_id" uuid,
	"custodian_person_id" uuid,
	"proposed_custodian_person_id" uuid,
	"proposed_limit_paise" bigint,
	"amount_paise" bigint,
	"voucher_limit_paise" bigint,
	"variance_review_paise" bigint,
	"duplicate_needs_approval" boolean,
	"backdate_limit_days" integer,
	"target_change_id" uuid,
	"target_replenishment_id" uuid,
	"voucher_id" uuid,
	"reason" text,
	"denominations" jsonb,
	"book_paise" bigint,
	"counted_paise" bigint,
	"variance_paise" bigint,
	"outgoing_absent" boolean DEFAULT false NOT NULL,
	"outgoing_signed_by" uuid,
	"outgoing_signed_at" timestamp with time zone,
	"incoming_signed_by" uuid,
	"incoming_signed_at" timestamp with time zone,
	"requested_by" uuid NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"received_by" uuid,
	"received_at" timestamp with time zone,
	"approval_request_id" uuid,
	"applied" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "petty_cash_changes_target_ck" CHECK (num_nonnulls("petty_cash_changes"."target_change_id", "petty_cash_changes"."target_replenishment_id")
        = case when "petty_cash_changes"."kind" = 'call_off' then 1 else 0 end),
	CONSTRAINT "petty_cash_changes_kind_ck" CHECK ("petty_cash_changes"."kind" in ('open', 'limit', 'topup', 'handover', 'cancel', 'settings', 'call_off')),
	CONSTRAINT "petty_cash_changes_status_ck" CHECK ("petty_cash_changes"."status" in ('signing', 'pending', 'approved', 'rejected', 'withdrawn', 'called_off')),
	CONSTRAINT "petty_cash_changes_variance_ck" CHECK ("petty_cash_changes"."variance_paise" is null or ("petty_cash_changes"."variance_paise" = "petty_cash_changes"."counted_paise" - "petty_cash_changes"."book_paise"
        and ("petty_cash_changes"."variance_paise" = 0 or length(btrim(coalesce("petty_cash_changes"."reason", ''))) > 0))),
	CONSTRAINT "petty_cash_changes_float_ck" CHECK (("petty_cash_changes"."kind" = 'settings') = ("petty_cash_changes"."float_id" is null))
);
--> statement-breakpoint
ALTER TABLE "petty_cash_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "petty_cash_day_closes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"float_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"custodian_person_id" uuid NOT NULL,
	"day" date NOT NULL,
	"opening_paise" bigint DEFAULT 0 NOT NULL,
	"receipts_paise" bigint DEFAULT 0 NOT NULL,
	"payments_paise" bigint DEFAULT 0 NOT NULL,
	"closing_paise" bigint DEFAULT 0 NOT NULL,
	"denominations" jsonb NOT NULL,
	"counted_paise" bigint DEFAULT 0 NOT NULL,
	"variance_paise" bigint DEFAULT 0 NOT NULL,
	"reason" text,
	"review_status" text DEFAULT 'none' NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"closed_by" uuid NOT NULL,
	"approval_request_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "petty_cash_day_closes_day_uq" UNIQUE("float_id","day"),
	CONSTRAINT "petty_cash_day_closes_review_ck" CHECK ("petty_cash_day_closes"."review_status" in ('none', 'pending', 'accepted', 'not_accepted')),
	CONSTRAINT "petty_cash_day_closes_variance_ck" CHECK ("petty_cash_day_closes"."variance_paise" = "petty_cash_day_closes"."counted_paise" - "petty_cash_day_closes"."closing_paise"
        and "petty_cash_day_closes"."closing_paise" = "petty_cash_day_closes"."opening_paise" + "petty_cash_day_closes"."receipts_paise" - "petty_cash_day_closes"."payments_paise"),
	CONSTRAINT "petty_cash_day_closes_reason_ck" CHECK ("petty_cash_day_closes"."variance_paise" = 0 or length(btrim(coalesce("petty_cash_day_closes"."reason", ''))) > 0)
);
--> statement-breakpoint
ALTER TABLE "petty_cash_day_closes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "petty_cash_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"float_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"custodian_person_id" uuid NOT NULL,
	"type" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"txn_date" date NOT NULL,
	"party" text NOT NULL,
	"purpose" text NOT NULL,
	"category_code" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"bill_number" text,
	"document_id" uuid,
	"project_code" text,
	"cost_centre_code" text,
	"approval_flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"voucher_id" uuid,
	"approval_request_id" uuid,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "petty_cash_drafts_type_ck" CHECK ("petty_cash_drafts"."type" in ('payment', 'receipt')),
	CONSTRAINT "petty_cash_drafts_status_ck" CHECK ("petty_cash_drafts"."status" in ('draft', 'awaiting_approval', 'approved', 'rejected', 'posted', 'discarded')),
	CONSTRAINT "petty_cash_drafts_amount_ck" CHECK ("petty_cash_drafts"."amount_paise" > 0)
);
--> statement-breakpoint
ALTER TABLE "petty_cash_drafts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "petty_cash_floats" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"custodian_person_id" uuid NOT NULL,
	"limit_paise" bigint NOT NULL,
	"balance_paise" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"year_start_month" integer DEFAULT 0 NOT NULL,
	"applied_change_id" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "petty_cash_floats_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "petty_cash_floats_status_ck" CHECK ("petty_cash_floats"."status" in ('proposed', 'active', 'rejected')),
	CONSTRAINT "petty_cash_floats_amounts_ck" CHECK ("petty_cash_floats"."limit_paise" > 0 and "petty_cash_floats"."balance_paise" >= 0),
	CONSTRAINT "petty_cash_floats_month_ck" CHECK ("petty_cash_floats"."year_start_month" between 1 and 12)
);
--> statement-breakpoint
ALTER TABLE "petty_cash_floats" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "petty_cash_replenishment_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"replenishment_id" uuid NOT NULL,
	"voucher_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	"live" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
ALTER TABLE "petty_cash_replenishment_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "petty_cash_replenishments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"float_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"custodian_person_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"requested_by" uuid NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"received_by" uuid,
	"received_at" timestamp with time zone,
	"receipt_voucher_id" uuid,
	"approval_request_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "petty_cash_replenishments_status_ck" CHECK ("petty_cash_replenishments"."status" in ('requested', 'approved', 'rejected', 'withdrawn', 'received', 'called_off')),
	CONSTRAINT "petty_cash_replenishments_amount_ck" CHECK ("petty_cash_replenishments"."amount_paise" > 0)
);
--> statement-breakpoint
ALTER TABLE "petty_cash_replenishments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "petty_cash_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"voucher_limit_paise" bigint NOT NULL,
	"variance_review_paise" bigint NOT NULL,
	"duplicate_needs_approval" boolean DEFAULT true NOT NULL,
	"backdate_limit_days" integer DEFAULT 30 NOT NULL,
	"applied_change_id" uuid,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "petty_cash_settings_org_uq" UNIQUE("org_id"),
	CONSTRAINT "petty_cash_settings_amounts_ck" CHECK ("petty_cash_settings"."voucher_limit_paise" >= 0 and "petty_cash_settings"."variance_review_paise" >= 0
        and "petty_cash_settings"."backdate_limit_days" between 0 and 365)
);
--> statement-breakpoint
ALTER TABLE "petty_cash_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "petty_cash_vouchers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"float_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"custodian_person_id" uuid NOT NULL,
	"fy_start" integer DEFAULT 0 NOT NULL,
	"fy_label" text DEFAULT '' NOT NULL,
	"seq" integer DEFAULT 0 NOT NULL,
	"number" integer DEFAULT 0 NOT NULL,
	"type" text NOT NULL,
	"source" text NOT NULL,
	"posting_date" date NOT NULL,
	"txn_date" date NOT NULL,
	"party" text NOT NULL,
	"purpose" text NOT NULL,
	"category_code" text,
	"amount_paise" bigint NOT NULL,
	"balance_after_paise" bigint DEFAULT 0 NOT NULL,
	"bill_number" text,
	"bill_sha256" text,
	"document_id" uuid,
	"project_code" text,
	"cost_centre_code" text,
	"draft_id" uuid,
	"change_id" uuid,
	"replenishment_id" uuid,
	"reverses_voucher_id" uuid,
	"reason" text,
	"flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"posted_by" uuid NOT NULL,
	"approved_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "petty_cash_vouchers_number_uq" UNIQUE("float_id","fy_start","number"),
	CONSTRAINT "petty_cash_vouchers_seq_uq" UNIQUE("float_id","seq"),
	CONSTRAINT "petty_cash_vouchers_draft_uq" UNIQUE("draft_id"),
	CONSTRAINT "petty_cash_vouchers_change_uq" UNIQUE("change_id"),
	CONSTRAINT "petty_cash_vouchers_replenishment_uq" UNIQUE("replenishment_id"),
	CONSTRAINT "petty_cash_vouchers_reverses_uq" UNIQUE("reverses_voucher_id"),
	CONSTRAINT "petty_cash_vouchers_type_ck" CHECK ("petty_cash_vouchers"."type" in ('payment', 'receipt')),
	CONSTRAINT "petty_cash_vouchers_source_ck" CHECK ("petty_cash_vouchers"."source" in ('manual', 'opening', 'topup', 'replenishment', 'reversal')),
	CONSTRAINT "petty_cash_vouchers_amounts_ck" CHECK ("petty_cash_vouchers"."amount_paise" > 0 and "petty_cash_vouchers"."balance_after_paise" >= 0),
	CONSTRAINT "petty_cash_vouchers_dates_ck" CHECK ("petty_cash_vouchers"."txn_date" <= "petty_cash_vouchers"."posting_date")
);
--> statement-breakpoint
ALTER TABLE "petty_cash_vouchers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "petty_cash_changes" ADD CONSTRAINT "petty_cash_changes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_changes" ADD CONSTRAINT "petty_cash_changes_float_id_petty_cash_floats_id_fk" FOREIGN KEY ("float_id") REFERENCES "public"."petty_cash_floats"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_changes" ADD CONSTRAINT "petty_cash_changes_custodian_person_id_people_id_fk" FOREIGN KEY ("custodian_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_changes" ADD CONSTRAINT "petty_cash_changes_proposed_custodian_person_id_people_id_fk" FOREIGN KEY ("proposed_custodian_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_day_closes" ADD CONSTRAINT "petty_cash_day_closes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_day_closes" ADD CONSTRAINT "petty_cash_day_closes_float_id_petty_cash_floats_id_fk" FOREIGN KEY ("float_id") REFERENCES "public"."petty_cash_floats"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_day_closes" ADD CONSTRAINT "petty_cash_day_closes_custodian_person_id_people_id_fk" FOREIGN KEY ("custodian_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_drafts" ADD CONSTRAINT "petty_cash_drafts_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_drafts" ADD CONSTRAINT "petty_cash_drafts_float_id_petty_cash_floats_id_fk" FOREIGN KEY ("float_id") REFERENCES "public"."petty_cash_floats"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_drafts" ADD CONSTRAINT "petty_cash_drafts_custodian_person_id_people_id_fk" FOREIGN KEY ("custodian_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_floats" ADD CONSTRAINT "petty_cash_floats_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_floats" ADD CONSTRAINT "petty_cash_floats_custodian_person_id_people_id_fk" FOREIGN KEY ("custodian_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_replenishment_lines" ADD CONSTRAINT "petty_cash_replenishment_lines_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_replenishment_lines" ADD CONSTRAINT "petty_cash_replenishment_lines_replenishment_id_petty_cash_replenishments_id_fk" FOREIGN KEY ("replenishment_id") REFERENCES "public"."petty_cash_replenishments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_replenishment_lines" ADD CONSTRAINT "petty_cash_replenishment_lines_voucher_id_petty_cash_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."petty_cash_vouchers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_replenishments" ADD CONSTRAINT "petty_cash_replenishments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_replenishments" ADD CONSTRAINT "petty_cash_replenishments_float_id_petty_cash_floats_id_fk" FOREIGN KEY ("float_id") REFERENCES "public"."petty_cash_floats"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_replenishments" ADD CONSTRAINT "petty_cash_replenishments_custodian_person_id_people_id_fk" FOREIGN KEY ("custodian_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_settings" ADD CONSTRAINT "petty_cash_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_vouchers" ADD CONSTRAINT "petty_cash_vouchers_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_vouchers" ADD CONSTRAINT "petty_cash_vouchers_float_id_petty_cash_floats_id_fk" FOREIGN KEY ("float_id") REFERENCES "public"."petty_cash_floats"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_vouchers" ADD CONSTRAINT "petty_cash_vouchers_custodian_person_id_people_id_fk" FOREIGN KEY ("custodian_person_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_vouchers" ADD CONSTRAINT "petty_cash_vouchers_draft_id_petty_cash_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."petty_cash_drafts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_vouchers" ADD CONSTRAINT "petty_cash_vouchers_change_id_petty_cash_changes_id_fk" FOREIGN KEY ("change_id") REFERENCES "public"."petty_cash_changes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "petty_cash_changes_float_idx" ON "petty_cash_changes" USING btree ("org_id","float_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "petty_cash_changes_open_uq" ON "petty_cash_changes" USING btree ("org_id","float_id","kind") WHERE "petty_cash_changes"."status" in ('signing', 'pending') and "petty_cash_changes"."kind" <> 'cancel';--> statement-breakpoint
CREATE UNIQUE INDEX "petty_cash_changes_open_settings_uq" ON "petty_cash_changes" USING btree ("org_id","kind") WHERE "petty_cash_changes"."status" = 'pending' and "petty_cash_changes"."kind" = 'settings';--> statement-breakpoint
CREATE UNIQUE INDEX "petty_cash_changes_open_cancel_uq" ON "petty_cash_changes" USING btree ("org_id","voucher_id") WHERE "petty_cash_changes"."status" in ('pending', 'approved') and "petty_cash_changes"."kind" = 'cancel';--> statement-breakpoint
CREATE UNIQUE INDEX "petty_cash_changes_call_off_change_uq" ON "petty_cash_changes" USING btree ("org_id","target_change_id") WHERE "petty_cash_changes"."status" in ('pending', 'approved') and "petty_cash_changes"."target_change_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "petty_cash_changes_call_off_replenishment_uq" ON "petty_cash_changes" USING btree ("org_id","target_replenishment_id") WHERE "petty_cash_changes"."status" in ('pending', 'approved') and "petty_cash_changes"."target_replenishment_id" is not null;--> statement-breakpoint
CREATE INDEX "petty_cash_drafts_float_idx" ON "petty_cash_drafts" USING btree ("org_id","float_id","status");--> statement-breakpoint
CREATE INDEX "petty_cash_floats_custodian_idx" ON "petty_cash_floats" USING btree ("org_id","custodian_person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "petty_cash_replenishment_lines_voucher_uq" ON "petty_cash_replenishment_lines" USING btree ("org_id","voucher_id") WHERE "petty_cash_replenishment_lines"."live";--> statement-breakpoint
CREATE INDEX "petty_cash_replenishment_lines_request_idx" ON "petty_cash_replenishment_lines" USING btree ("org_id","replenishment_id");--> statement-breakpoint
CREATE INDEX "petty_cash_replenishments_float_idx" ON "petty_cash_replenishments" USING btree ("org_id","float_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "petty_cash_replenishments_open_uq" ON "petty_cash_replenishments" USING btree ("org_id","float_id") WHERE "petty_cash_replenishments"."status" in ('requested', 'approved');--> statement-breakpoint
CREATE INDEX "petty_cash_vouchers_day_idx" ON "petty_cash_vouchers" USING btree ("org_id","float_id","posting_date");--> statement-breakpoint
CREATE INDEX "petty_cash_vouchers_bill_idx" ON "petty_cash_vouchers" USING btree ("org_id","bill_sha256");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "petty_cash_changes" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("petty_cash_changes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("petty_cash_changes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "petty_cash_day_closes" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("petty_cash_day_closes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("petty_cash_day_closes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "petty_cash_drafts" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("petty_cash_drafts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("petty_cash_drafts"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "petty_cash_floats" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("petty_cash_floats"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("petty_cash_floats"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "petty_cash_replenishment_lines" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("petty_cash_replenishment_lines"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("petty_cash_replenishment_lines"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "petty_cash_replenishments" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("petty_cash_replenishments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("petty_cash_replenishments"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "petty_cash_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("petty_cash_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("petty_cash_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "petty_cash_vouchers" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("petty_cash_vouchers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("petty_cash_vouchers"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- ===== Petty cash guards (WP-43), written by hand after the generated statements =====
-- Nothing of petty cash is deleted by the application role; the ledger is never updated either.
REVOKE DELETE ON petty_cash_floats, petty_cash_changes, petty_cash_settings, petty_cash_drafts,
  petty_cash_day_closes, petty_cash_replenishments, petty_cash_replenishment_lines
  FROM solarhr_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON petty_cash_vouchers FROM solarhr_app;
--> statement-breakpoint
-- The first settings row is the product's default, written by reference data on the owner connection.
REVOKE INSERT ON petty_cash_settings FROM solarhr_app;
--> statement-breakpoint
-- A posted voucher is never edited or deleted, by anybody (the owner connection included).
CREATE FUNCTION petty_cash_voucher_frozen() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'petty_cash: a posted voucher is never edited or deleted'
    USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER petty_cash_vouchers_frozen BEFORE UPDATE OR DELETE ON petty_cash_vouchers
  FOR EACH ROW EXECUTE FUNCTION petty_cash_voucher_frozen();
--> statement-breakpoint
CREATE TRIGGER petty_cash_vouchers_no_truncate BEFORE TRUNCATE ON petty_cash_vouchers
  FOR EACH STATEMENT EXECUTE FUNCTION petty_cash_voucher_frozen();
--> statement-breakpoint
-- Is this login one of these people? (custodians never decide about their own float)
CREATE FUNCTION petty_cash_user_is(p_user uuid, VARIADIC p_people uuid[]) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM people WHERE user_id = p_user AND id = ANY (p_people))
$$;
--> statement-breakpoint
-- Was this record decided this way, by this person, through the approval engine?
CREATE FUNCTION petty_cash_decided(p_record uuid, p_user uuid, p_action text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM approval_requests r
      JOIN approval_actions a ON a.request_id = r.id
     WHERE r.entity_id = p_record AND r.entity_type LIKE 'pettycash.%'
       AND r.status::text = CASE p_action WHEN 'approve' THEN 'approved' ELSE 'rejected' END
       AND a.action::text = p_action AND a.actor_id = p_user)
$$;
--> statement-breakpoint
-- Posting. The float's row lock serialises every posting on it: the number (next in the float and
-- financial year) and the running balance are computed here, so neither depends on the caller.
CREATE FUNCTION petty_cash_voucher_post() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  f petty_cash_floats%ROWTYPE;
  s petty_cash_settings%ROWTYPE;
  d petty_cash_drafts%ROWTYPE;
  c petty_cash_changes%ROWTYPE;
  r petty_cash_replenishments%ROWTYPE;
  o petty_cash_vouchers%ROWTYPE;
  last_balance bigint;
  last_day date;
  closed date;
BEGIN
  SELECT * INTO f FROM petty_cash_floats
   WHERE id = NEW.float_id AND org_id = NEW.org_id FOR UPDATE;
  IF NOT FOUND OR f.status <> 'active' THEN
    RAISE EXCEPTION 'petty_cash: the float is not open' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM petty_cash_changes
              WHERE float_id = f.id AND kind = 'handover' AND status IN ('signing', 'pending')) THEN
    RAISE EXCEPTION 'petty_cash: the float takes no voucher while a handover is open'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT max(day) INTO closed FROM petty_cash_day_closes WHERE float_id = f.id;
  IF closed IS NOT NULL AND NEW.posting_date <= closed THEN
    RAISE EXCEPTION 'petty_cash: a closed day takes no voucher' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM petty_cash_vouchers
              WHERE float_id = f.id AND posting_date < NEW.posting_date
                AND (closed IS NULL OR posting_date > closed)) THEN
    RAISE EXCEPTION 'petty_cash: an earlier day is still open' USING ERRCODE = 'check_violation';
  END IF;
  SELECT balance_after_paise, posting_date INTO last_balance, last_day FROM petty_cash_vouchers
   WHERE float_id = f.id ORDER BY seq DESC LIMIT 1;
  IF last_day IS NOT NULL AND NEW.posting_date < last_day THEN
    RAISE EXCEPTION 'petty_cash: the cash book runs forward only' USING ERRCODE = 'check_violation';
  END IF;

  -- The year starts in the month the float was opened with.
  NEW.fy_start := extract(year FROM NEW.posting_date)::int
    - (CASE WHEN extract(month FROM NEW.posting_date) < f.year_start_month THEN 1 ELSE 0 END);
  NEW.fy_label := lpad((NEW.fy_start % 100)::text, 2, '0')
    || (CASE WHEN f.year_start_month = 1 THEN ''
             ELSE '-' || lpad(((NEW.fy_start + 1) % 100)::text, 2, '0') END);
  SELECT coalesce(max(seq), 0) + 1 INTO NEW.seq FROM petty_cash_vouchers WHERE float_id = f.id;
  -- Only the custodian writes a voucher or confirms cash; a reversal is posted by its approver.
  IF NEW.source <> 'reversal' AND NOT petty_cash_user_is(NEW.posted_by, f.custodian_person_id) THEN
    RAISE EXCEPTION 'petty_cash: only the custodian posts a voucher or confirms cash'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT coalesce(max(number), 0) + 1 INTO NEW.number FROM petty_cash_vouchers
   WHERE float_id = f.id AND fy_start = NEW.fy_start;
  NEW.balance_after_paise := coalesce(last_balance, 0)
    + CASE WHEN NEW.type = 'receipt' THEN NEW.amount_paise ELSE -NEW.amount_paise END;
  IF NEW.balance_after_paise < 0 THEN
    RAISE EXCEPTION 'petty_cash: the balance cannot go below zero' USING ERRCODE = 'check_violation';
  END IF;
  NEW.legal_entity_id := f.legal_entity_id;
  NEW.custodian_person_id := f.custodian_person_id;

  -- Every voucher names what allows it.
  IF (NEW.source = 'manual') <> (NEW.draft_id IS NOT NULL)
     OR (NEW.source IN ('opening', 'topup', 'reversal')) <> (NEW.change_id IS NOT NULL)
     OR (NEW.source = 'replenishment') <> (NEW.replenishment_id IS NOT NULL)
     OR (NEW.source = 'reversal') <> (NEW.reverses_voucher_id IS NOT NULL) THEN
    RAISE EXCEPTION 'petty_cash: a voucher of this source names something else'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.source = 'manual' THEN
    SELECT * INTO d FROM petty_cash_drafts WHERE id = NEW.draft_id FOR UPDATE;
    IF NOT FOUND OR d.float_id <> f.id OR d.status NOT IN ('draft', 'approved')
       OR d.type <> NEW.type OR d.amount_paise <> NEW.amount_paise OR d.party <> NEW.party
       OR d.txn_date <> NEW.txn_date OR d.category_code IS DISTINCT FROM NEW.category_code
       OR d.document_id IS DISTINCT FROM NEW.document_id THEN
      RAISE EXCEPTION 'petty_cash: the voucher does not match its draft'
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO s FROM petty_cash_settings WHERE org_id = f.org_id;
    IF NEW.type = 'payment' AND d.status <> 'approved'
       AND (s.id IS NULL OR NEW.amount_paise > s.voucher_limit_paise
            OR (s.duplicate_needs_approval AND jsonb_array_length(NEW.flags) > 0)) THEN
      RAISE EXCEPTION 'petty_cash: this payment needs approval before it is posted'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NEW.source IN ('opening', 'topup') THEN
    SELECT * INTO c FROM petty_cash_changes WHERE id = NEW.change_id;
    IF NOT FOUND OR c.float_id <> f.id OR c.status <> 'approved' OR NEW.type <> 'receipt'
       OR c.kind <> (CASE NEW.source WHEN 'opening' THEN 'open' ELSE 'topup' END)
       OR c.amount_paise <> NEW.amount_paise THEN
      RAISE EXCEPTION 'petty_cash: no approved change brings this cash'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NEW.source = 'replenishment' THEN
    SELECT * INTO r FROM petty_cash_replenishments WHERE id = NEW.replenishment_id;
    IF NOT FOUND OR r.float_id <> f.id OR r.status <> 'approved' OR NEW.type <> 'receipt'
       OR r.amount_paise <> NEW.amount_paise THEN
      RAISE EXCEPTION 'petty_cash: no approved replenishment brings this cash'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    SELECT * INTO c FROM petty_cash_changes WHERE id = NEW.change_id;
    SELECT * INTO o FROM petty_cash_vouchers WHERE id = NEW.reverses_voucher_id;
    IF c.id IS NULL OR o.id IS NULL OR c.kind <> 'cancel' OR c.status <> 'approved'
       OR c.voucher_id <> o.id OR o.float_id <> f.id OR o.source <> 'manual'
       OR NEW.type = o.type OR NEW.amount_paise <> o.amount_paise
       OR length(btrim(coalesce(NEW.reason, ''))) = 0 THEN
      RAISE EXCEPTION 'petty_cash: this reversal is not an approved cancellation'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER petty_cash_vouchers_post BEFORE INSERT ON petty_cash_vouchers
  FOR EACH ROW EXECUTE FUNCTION petty_cash_voucher_post();
--> statement-breakpoint
CREATE FUNCTION petty_cash_voucher_balance() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE petty_cash_floats SET balance_paise = NEW.balance_after_paise, updated_at = now()
   WHERE id = NEW.float_id;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER petty_cash_vouchers_balance AFTER INSERT ON petty_cash_vouchers
  FOR EACH ROW EXECUTE FUNCTION petty_cash_voucher_balance();
--> statement-breakpoint
-- A float starts proposed and empty. Its balance is only ever the last voucher's; its custodian,
-- limit and status change only under a change that a second user decided.
CREATE FUNCTION petty_cash_float_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  c petty_cash_changes%ROWTYPE;
  ok boolean := false;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'petty_cash: a float is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'proposed' OR NEW.balance_paise <> 0 OR NEW.applied_change_id IS NOT NULL THEN
      RAISE EXCEPTION 'petty_cash: a float starts proposed and empty'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- The year start in force now, from the petty cash number format of the entity, else the org's.
    SELECT year_start_month INTO NEW.year_start_month FROM sequence_formats
     WHERE org_id = NEW.org_id AND kind = 'petty_cash_voucher'
       AND (legal_entity_id = NEW.legal_entity_id OR legal_entity_id IS NULL)
     ORDER BY legal_entity_id NULLS LAST LIMIT 1;
    IF NEW.year_start_month IS NULL THEN
      RAISE EXCEPTION 'petty_cash: no number format says when the financial year starts'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.org_id, NEW.code, NEW.legal_entity_id, NEW.location_id, NEW.year_start_month)
     IS DISTINCT FROM
     (OLD.org_id, OLD.code, OLD.legal_entity_id, OLD.location_id, OLD.year_start_month) THEN
    RAISE EXCEPTION 'petty_cash: a float keeps its code, entity and location'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.balance_paise IS DISTINCT FROM OLD.balance_paise AND NEW.balance_paise IS DISTINCT FROM
     coalesce((SELECT balance_after_paise FROM petty_cash_vouchers WHERE float_id = NEW.id
                ORDER BY seq DESC LIMIT 1), 0) THEN
    RAISE EXCEPTION 'petty_cash: the balance is the last voucher''s balance'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.custodian_person_id, NEW.limit_paise, NEW.status, NEW.applied_change_id)
     IS NOT DISTINCT FROM
     (OLD.custodian_person_id, OLD.limit_paise, OLD.status, OLD.applied_change_id) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO c FROM petty_cash_changes WHERE id = NEW.applied_change_id AND float_id = NEW.id;
  IF c.id IS NOT NULL AND NOT c.applied
     AND NEW.applied_change_id IS DISTINCT FROM OLD.applied_change_id THEN
    ok := CASE
      WHEN c.kind = 'open' AND c.status = 'approved' THEN
        OLD.status = 'proposed' AND NEW.status = 'active'
        AND NEW.custodian_person_id = c.proposed_custodian_person_id
        AND NEW.limit_paise = c.proposed_limit_paise
      WHEN c.kind = 'open' AND c.status IN ('rejected', 'withdrawn') THEN
        OLD.status = 'proposed' AND NEW.status = 'rejected'
        AND NEW.custodian_person_id = OLD.custodian_person_id AND NEW.limit_paise = OLD.limit_paise
      WHEN c.kind = 'limit' AND c.status = 'approved' THEN
        NEW.status = OLD.status AND NEW.custodian_person_id = OLD.custodian_person_id
        AND NEW.limit_paise = c.proposed_limit_paise
      WHEN c.kind = 'handover' AND c.status = 'approved' THEN
        NEW.status = OLD.status AND NEW.limit_paise = OLD.limit_paise
        AND NEW.custodian_person_id = c.proposed_custodian_person_id
      ELSE false
    END;
  END IF;
  IF NOT coalesce(ok, false) THEN
    RAISE EXCEPTION 'petty_cash: custodian, limit and status change only under an approved change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE petty_cash_changes SET applied = true WHERE id = c.id;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER petty_cash_floats_guard BEFORE INSERT OR UPDATE OR DELETE ON petty_cash_floats
  FOR EACH ROW EXECUTE FUNCTION petty_cash_float_guard();
--> statement-breakpoint
-- Can this person still sign? Not once they have left or their login is closed.
CREATE FUNCTION petty_cash_can_sign(p_person uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM people p JOIN users u ON u.id = p.user_id
                  WHERE p.id = p_person AND p.active AND u.status::text = 'active')
$$;
--> statement-breakpoint
-- What a change asks never alters; the decision is a second user's, never a custodian's.
CREATE FUNCTION petty_cash_change_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  current_custodian uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'petty_cash: a change is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> (CASE NEW.kind WHEN 'handover' THEN 'signing' ELSE 'pending' END)
       OR NEW.decided_by IS NOT NULL OR NEW.received_at IS NOT NULL
       OR NEW.outgoing_signed_at IS NOT NULL OR NEW.incoming_signed_at IS NOT NULL OR NEW.applied
       OR (NEW.outgoing_absent
           AND (NEW.kind <> 'handover' OR petty_cash_can_sign(NEW.custodian_person_id))) THEN
      RAISE EXCEPTION 'petty_cash: a change starts undecided' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (NEW.kind IN ('open', 'limit', 'topup', 'call_off')
        AND petty_cash_user_is(NEW.requested_by, NEW.custodian_person_id,
              NEW.proposed_custodian_person_id,
              (SELECT custodian_person_id FROM petty_cash_floats WHERE id = NEW.float_id)))
       OR (NEW.kind = 'settings' AND EXISTS (
             SELECT 1 FROM petty_cash_floats pf JOIN people p ON p.id = pf.custodian_person_id
              WHERE pf.org_id = NEW.org_id AND pf.status = 'active' AND p.user_id = NEW.requested_by))
    THEN
      RAISE EXCEPTION 'petty_cash: a custodian does not ask for money or limits of their own float'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.kind = 'call_off' AND NOT EXISTS (
         SELECT 1 FROM petty_cash_changes x
          WHERE x.id = NEW.target_change_id AND x.float_id = NEW.float_id AND x.status = 'approved'
            AND x.kind IN ('open', 'topup') AND x.received_at IS NULL
         UNION ALL
         SELECT 1 FROM petty_cash_replenishments r
          WHERE r.id = NEW.target_replenishment_id AND r.float_id = NEW.float_id
            AND r.status = 'approved') THEN
      RAISE EXCEPTION 'petty_cash: only approved cash that has not arrived is called off'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.org_id, NEW.float_id, NEW.kind, NEW.legal_entity_id, NEW.custodian_person_id,
      NEW.proposed_custodian_person_id, NEW.proposed_limit_paise, NEW.amount_paise,
      NEW.voucher_limit_paise, NEW.variance_review_paise, NEW.duplicate_needs_approval,
      NEW.backdate_limit_days, NEW.target_change_id, NEW.target_replenishment_id, NEW.voucher_id, NEW.reason, NEW.denominations, NEW.book_paise, NEW.counted_paise,
      NEW.variance_paise, NEW.outgoing_absent, NEW.requested_by)
     IS DISTINCT FROM
     (OLD.org_id, OLD.float_id, OLD.kind, OLD.legal_entity_id, OLD.custodian_person_id,
      OLD.proposed_custodian_person_id, OLD.proposed_limit_paise, OLD.amount_paise,
      OLD.voucher_limit_paise, OLD.variance_review_paise, OLD.duplicate_needs_approval,
      OLD.backdate_limit_days, OLD.target_change_id, OLD.target_replenishment_id, OLD.voucher_id, OLD.reason, OLD.denominations, OLD.book_paise, OLD.counted_paise,
      OLD.variance_paise, OLD.outgoing_absent, OLD.requested_by) THEN
    RAISE EXCEPTION 'petty_cash: what a change asks does not alter'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.outgoing_signed_by, NEW.outgoing_signed_at, NEW.incoming_signed_by, NEW.incoming_signed_at)
     IS DISTINCT FROM
     (OLD.outgoing_signed_by, OLD.outgoing_signed_at, OLD.incoming_signed_by, OLD.incoming_signed_at)
  THEN
    IF OLD.status <> 'signing'
       OR (OLD.outgoing_signed_at IS NOT NULL AND (NEW.outgoing_signed_by, NEW.outgoing_signed_at)
           IS DISTINCT FROM (OLD.outgoing_signed_by, OLD.outgoing_signed_at))
       OR (OLD.incoming_signed_at IS NOT NULL AND (NEW.incoming_signed_by, NEW.incoming_signed_at)
           IS DISTINCT FROM (OLD.incoming_signed_by, OLD.incoming_signed_at))
       OR (NEW.outgoing_signed_by IS NOT NULL
           AND NOT petty_cash_user_is(NEW.outgoing_signed_by, NEW.custodian_person_id))
       OR (NEW.incoming_signed_by IS NOT NULL
           AND NOT petty_cash_user_is(NEW.incoming_signed_by, NEW.proposed_custodian_person_id))
    THEN
      RAISE EXCEPTION 'petty_cash: each custodian signs a handover once, for themself'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF NEW.applied IS DISTINCT FROM OLD.applied
     AND (OLD.applied OR NEW.status NOT IN ('approved', 'rejected', 'withdrawn')) THEN
    RAISE EXCEPTION 'petty_cash: a change is applied once, after its decision'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'signing' AND NEW.status = 'pending'
             AND NEW.incoming_signed_at IS NOT NULL
             AND (NEW.outgoing_signed_at IS NOT NULL
                  OR (NEW.outgoing_absent AND NOT petty_cash_can_sign(NEW.custodian_person_id))))
         OR (OLD.status = 'signing' AND NEW.status = 'withdrawn')
         OR (OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected', 'withdrawn'))
         OR (OLD.status = 'approved' AND NEW.status = 'called_off' AND NEW.kind IN ('open', 'topup')
             AND OLD.received_at IS NULL AND NEW.received_at IS NULL
             AND (NEW.decided_by, NEW.decided_at) IS NOT DISTINCT FROM (OLD.decided_by, OLD.decided_at)
             AND EXISTS (SELECT 1 FROM petty_cash_changes x
                          WHERE x.target_change_id = NEW.id AND x.kind = 'call_off'
                            AND x.status = 'approved'))) THEN
      RAISE EXCEPTION 'petty_cash: a decided change does not change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF (NEW.decided_by, NEW.decided_at) IS DISTINCT FROM (OLD.decided_by, OLD.decided_at) THEN
    RAISE EXCEPTION 'petty_cash: a change is decided once' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = 'approved' AND OLD.status <> 'approved' THEN
    SELECT custodian_person_id INTO current_custodian FROM petty_cash_floats WHERE id = NEW.float_id;
    IF NEW.decided_by IS NULL OR NEW.decided_by = OLD.requested_by
       OR petty_cash_user_is(NEW.decided_by, NEW.custodian_person_id,
                             NEW.proposed_custodian_person_id, current_custodian)
       OR (NEW.kind = 'settings' AND EXISTS (
             SELECT 1 FROM petty_cash_floats pf JOIN people p ON p.id = pf.custodian_person_id
              WHERE pf.org_id = NEW.org_id AND pf.status = 'active' AND p.user_id = NEW.decided_by))
    THEN
      RAISE EXCEPTION 'petty_cash: a change is approved by a second user who holds no part of it'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT petty_cash_decided(NEW.id, NEW.decided_by, 'approve') THEN
      RAISE EXCEPTION 'petty_cash: no approval request stands behind this decision'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF (NEW.received_by, NEW.received_at) IS DISTINCT FROM (OLD.received_by, OLD.received_at)
     AND (OLD.received_at IS NOT NULL OR NEW.status <> 'approved') THEN
    RAISE EXCEPTION 'petty_cash: cash is received once, on an approved change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER petty_cash_changes_guard BEFORE INSERT OR UPDATE OR DELETE ON petty_cash_changes
  FOR EACH ROW EXECUTE FUNCTION petty_cash_change_guard();
--> statement-breakpoint
CREATE FUNCTION petty_cash_settings_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'petty_cash: settings are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The first row is the product's default; after that only an approved change writes.
  IF TG_OP = 'INSERT' THEN
    IF NEW.applied_change_id IS NOT NULL THEN
      RAISE EXCEPTION 'petty_cash: settings start as the default'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.applied_change_id IS NOT DISTINCT FROM OLD.applied_change_id OR NOT EXISTS (
       SELECT 1 FROM petty_cash_changes c
        WHERE c.id = NEW.applied_change_id AND c.org_id = NEW.org_id AND c.kind = 'settings'
          AND c.status = 'approved' AND NOT c.applied
          AND c.voucher_limit_paise = NEW.voucher_limit_paise
          AND c.variance_review_paise = NEW.variance_review_paise
          AND c.duplicate_needs_approval = NEW.duplicate_needs_approval
          AND c.backdate_limit_days = NEW.backdate_limit_days) THEN
    RAISE EXCEPTION 'petty_cash: settings change only under an approved change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE petty_cash_changes SET applied = true WHERE id = NEW.applied_change_id;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER petty_cash_settings_guard BEFORE INSERT OR UPDATE OR DELETE ON petty_cash_settings
  FOR EACH ROW EXECUTE FUNCTION petty_cash_settings_guard();
--> statement-breakpoint
-- A draft is edited only while it is a draft; a custodian never approves their own payment.
CREATE FUNCTION petty_cash_draft_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'petty_cash: a draft is discarded, not deleted'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.voucher_id IS NOT NULL OR NEW.decided_by IS NOT NULL THEN
      RAISE EXCEPTION 'petty_cash: a draft starts as a draft' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'draft' AND
     (NEW.org_id, NEW.float_id, NEW.type, NEW.txn_date, NEW.party, NEW.purpose, NEW.category_code,
      NEW.amount_paise, NEW.bill_number, NEW.document_id, NEW.project_code, NEW.cost_centre_code,
      NEW.created_by, NEW.custodian_person_id)
     IS DISTINCT FROM
     (OLD.org_id, OLD.float_id, OLD.type, OLD.txn_date, OLD.party, OLD.purpose, OLD.category_code,
      OLD.amount_paise, OLD.bill_number, OLD.document_id, OLD.project_code, OLD.cost_centre_code,
      OLD.created_by, OLD.custodian_person_id) THEN
    RAISE EXCEPTION 'petty_cash: a draft that was sent is not edited'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status IN ('awaiting_approval', 'posted', 'discarded'))
    OR (OLD.status = 'awaiting_approval' AND NEW.status IN ('approved', 'rejected', 'draft'))
    OR (OLD.status = 'approved' AND NEW.status IN ('posted', 'discarded', 'draft'))) THEN
    RAISE EXCEPTION 'petty_cash: this draft cannot move there' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = 'approved' AND OLD.status <> 'approved' AND (
       NEW.decided_by IS NULL OR NEW.decided_by IS NOT DISTINCT FROM NEW.created_by
       OR petty_cash_user_is(NEW.decided_by, NEW.custodian_person_id,
            (SELECT custodian_person_id FROM petty_cash_floats WHERE id = NEW.float_id))) THEN
    RAISE EXCEPTION 'petty_cash: a payment is approved by a second user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = 'approved' AND OLD.status <> 'approved'
     AND NOT petty_cash_decided(NEW.id, NEW.decided_by, 'approve') THEN
    RAISE EXCEPTION 'petty_cash: no approval request stands behind this decision'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = 'posted' AND NOT EXISTS (
       SELECT 1 FROM petty_cash_vouchers WHERE id = NEW.voucher_id AND draft_id = NEW.id) THEN
    RAISE EXCEPTION 'petty_cash: a posted draft names its voucher'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER petty_cash_drafts_guard BEFORE INSERT OR UPDATE OR DELETE ON petty_cash_drafts
  FOR EACH ROW EXECUTE FUNCTION petty_cash_draft_guard();
--> statement-breakpoint
-- Closing a day: in order, computed from the ledger and the notes counted, and then frozen.
CREATE FUNCTION petty_cash_day_close_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  f petty_cash_floats%ROWTYPE;
  closed date;
  threshold bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'petty_cash: a closed day is never reopened'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'review_status' - 'reviewed_by' - 'reviewed_at' - 'approval_request_id')
       IS DISTINCT FROM
       (to_jsonb(OLD) - 'review_status' - 'reviewed_by' - 'reviewed_at' - 'approval_request_id')
       OR (OLD.approval_request_id IS NOT NULL
           AND NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id) THEN
      RAISE EXCEPTION 'petty_cash: a closed day is not changed'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (NEW.review_status, NEW.reviewed_by, NEW.reviewed_at)
       IS DISTINCT FROM (OLD.review_status, OLD.reviewed_by, OLD.reviewed_at) THEN
      IF OLD.review_status <> 'pending' OR NEW.review_status NOT IN ('accepted', 'not_accepted')
         OR NEW.reviewed_by IS NULL OR NEW.reviewed_by = OLD.closed_by
         OR petty_cash_user_is(NEW.reviewed_by, OLD.custodian_person_id,
              (SELECT custodian_person_id FROM petty_cash_floats WHERE id = OLD.float_id)) THEN
        RAISE EXCEPTION 'petty_cash: a difference is reviewed once, by a second user'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF NOT petty_cash_decided(NEW.id, NEW.reviewed_by,
           CASE NEW.review_status WHEN 'accepted' THEN 'approve' ELSE 'reject' END) THEN
        RAISE EXCEPTION 'petty_cash: no approval request stands behind this decision'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO f FROM petty_cash_floats
   WHERE id = NEW.float_id AND org_id = NEW.org_id FOR UPDATE;
  IF NOT FOUND OR f.status <> 'active' THEN
    RAISE EXCEPTION 'petty_cash: the float is not open' USING ERRCODE = 'check_violation';
  END IF;
  SELECT max(day) INTO closed FROM petty_cash_day_closes WHERE float_id = f.id;
  IF (closed IS NOT NULL AND NEW.day <= closed)
     OR EXISTS (SELECT 1 FROM petty_cash_vouchers WHERE float_id = f.id
                 AND (posting_date > NEW.day
                      OR (posting_date < NEW.day AND (closed IS NULL OR posting_date > closed)))) THEN
    RAISE EXCEPTION 'petty_cash: days are closed in order' USING ERRCODE = 'check_violation';
  END IF;
  NEW.legal_entity_id := f.legal_entity_id;
  NEW.custodian_person_id := f.custodian_person_id;
  SELECT coalesce((SELECT balance_after_paise FROM petty_cash_vouchers
                    WHERE float_id = f.id AND posting_date < NEW.day
                    ORDER BY seq DESC LIMIT 1), 0) INTO NEW.opening_paise;
  SELECT coalesce(sum(amount_paise) FILTER (WHERE type = 'receipt'), 0),
         coalesce(sum(amount_paise) FILTER (WHERE type = 'payment'), 0)
    INTO NEW.receipts_paise, NEW.payments_paise
    FROM petty_cash_vouchers WHERE float_id = f.id AND posting_date = NEW.day;
  NEW.closing_paise := NEW.opening_paise + NEW.receipts_paise - NEW.payments_paise;
  IF EXISTS (SELECT 1 FROM jsonb_each_text(NEW.denominations)
              WHERE key !~ '^[1-9][0-9]{0,6}$' OR value !~ '^[0-9]{1,6}$') THEN
    RAISE EXCEPTION 'petty_cash: a count is notes and coins' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(key::bigint * value::bigint), 0) INTO NEW.counted_paise
    FROM jsonb_each_text(NEW.denominations);
  NEW.variance_paise := NEW.counted_paise - NEW.closing_paise;
  SELECT variance_review_paise INTO threshold FROM petty_cash_settings WHERE org_id = f.org_id;
  NEW.review_status := CASE WHEN abs(NEW.variance_paise) > coalesce(threshold, 0)
                            THEN 'pending' ELSE 'none' END;
  NEW.reviewed_by := NULL;
  NEW.reviewed_at := NULL;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER petty_cash_day_closes_guard BEFORE INSERT OR UPDATE OR DELETE ON petty_cash_day_closes
  FOR EACH ROW EXECUTE FUNCTION petty_cash_day_close_guard();
--> statement-breakpoint
CREATE FUNCTION petty_cash_replenishment_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'petty_cash: a replenishment is never deleted'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'requested' OR NEW.decided_by IS NOT NULL OR NEW.received_at IS NOT NULL THEN
      RAISE EXCEPTION 'petty_cash: a replenishment starts as a request'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.org_id, NEW.float_id, NEW.amount_paise, NEW.requested_by, NEW.custodian_person_id)
     IS DISTINCT FROM
     (OLD.org_id, OLD.float_id, OLD.amount_paise, OLD.requested_by, OLD.custodian_person_id) THEN
    RAISE EXCEPTION 'petty_cash: what a replenishment asks does not alter'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'requested' AND NEW.status IN ('approved', 'rejected', 'withdrawn'))
    OR (OLD.status = 'approved' AND NEW.status = 'received')
    OR (OLD.status = 'approved' AND NEW.status = 'called_off' AND NEW.receipt_voucher_id IS NULL
        AND EXISTS (SELECT 1 FROM petty_cash_changes x
                     WHERE x.target_replenishment_id = NEW.id AND x.kind = 'call_off'
                       AND x.status = 'approved'))) THEN
    RAISE EXCEPTION 'petty_cash: this replenishment cannot move there'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = 'approved' AND OLD.status <> 'approved' THEN
    IF NEW.decided_by IS NULL OR NEW.decided_by = OLD.requested_by
       OR petty_cash_user_is(NEW.decided_by, NEW.custodian_person_id,
            (SELECT custodian_person_id FROM petty_cash_floats WHERE id = NEW.float_id)) THEN
      RAISE EXCEPTION 'petty_cash: a replenishment is approved by a second user'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT petty_cash_decided(NEW.id, NEW.decided_by, 'approve') THEN
      RAISE EXCEPTION 'petty_cash: no approval request stands behind this decision'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.amount_paise IS DISTINCT FROM (SELECT coalesce(sum(amount_paise), 0)
          FROM petty_cash_replenishment_lines WHERE replenishment_id = NEW.id AND live) THEN
      RAISE EXCEPTION 'petty_cash: the amount is the sum of its vouchers'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.status = 'received' AND NOT EXISTS (SELECT 1 FROM petty_cash_vouchers
       WHERE id = NEW.receipt_voucher_id AND replenishment_id = NEW.id) THEN
    RAISE EXCEPTION 'petty_cash: a received replenishment names its receipt voucher'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER petty_cash_replenishments_guard
  BEFORE INSERT OR UPDATE OR DELETE ON petty_cash_replenishments
  FOR EACH ROW EXECUTE FUNCTION petty_cash_replenishment_guard();
--> statement-breakpoint
CREATE FUNCTION petty_cash_replenishment_line_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'petty_cash: a replenishment line is never deleted'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT NEW.live OR NOT EXISTS (
         SELECT 1 FROM petty_cash_replenishments r
           JOIN petty_cash_vouchers v ON v.id = NEW.voucher_id AND v.float_id = r.float_id
          WHERE r.id = NEW.replenishment_id AND r.status = 'requested'
            AND NEW.amount_paise =
                CASE v.type WHEN 'payment' THEN v.amount_paise ELSE -v.amount_paise END
            AND v.source IN ('manual', 'reversal')) THEN
      RAISE EXCEPTION 'petty_cash: a line is a voucher of this float at its own amount'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.org_id, NEW.replenishment_id, NEW.voucher_id, NEW.amount_paise)
     IS DISTINCT FROM (OLD.org_id, OLD.replenishment_id, OLD.voucher_id, OLD.amount_paise)
     OR (NEW.live AND NOT OLD.live)
     OR (NOT NEW.live AND NOT EXISTS (SELECT 1 FROM petty_cash_replenishments r
          WHERE r.id = NEW.replenishment_id
            AND r.status IN ('rejected', 'withdrawn', 'called_off'))) THEN
    RAISE EXCEPTION 'petty_cash: a line is released only with its refused request'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER petty_cash_replenishment_lines_guard
  BEFORE INSERT OR UPDATE OR DELETE ON petty_cash_replenishment_lines
  FOR EACH ROW EXECUTE FUNCTION petty_cash_replenishment_line_guard();
-- ===== end of the petty cash guards =====
