CREATE TABLE "requisition_costs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"requisition_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"incurred_on" date NOT NULL,
	"note" text,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "requisition_costs_kind_ck" CHECK ("requisition_costs"."kind" in ('agency_fee','job_board','referral_bonus')),
	CONSTRAINT "requisition_costs_amount_ck" CHECK ("requisition_costs"."amount_paise" > 0),
	CONSTRAINT "requisition_costs_void_ck" CHECK (("requisition_costs"."voided_at" is null) = ("requisition_costs"."void_reason" is null) and ("requisition_costs"."voided_at" is null) = ("requisition_costs"."voided_by" is null))
);
--> statement-breakpoint
ALTER TABLE "requisition_costs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "application_stage_events" ADD COLUMN "seq" bigint NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "application_stage_events_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1);--> statement-breakpoint
ALTER TABLE "requisition_costs" ADD CONSTRAINT "requisition_costs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requisition_costs" ADD CONSTRAINT "requisition_costs_requisition_id_requisitions_id_fk" FOREIGN KEY ("requisition_id") REFERENCES "public"."requisitions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "requisition_costs_requisition_idx" ON "requisition_costs" USING btree ("org_id","requisition_id");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "requisition_costs" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("requisition_costs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("requisition_costs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);
--> statement-breakpoint
-- >>> hand-written (WP-19): keep this block after the generated statements when renumbering >>>
-- A cost entry is never deleted or edited. The one change the app role may make is to void it, once,
-- in its own name.
REVOKE DELETE, TRUNCATE ON requisition_costs FROM solarhr_app;
--> statement-breakpoint
CREATE FUNCTION requisition_costs_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user = 'solarhr_app' AND (
       OLD.voided_at IS NOT NULL
       OR NEW.voided_at IS NULL
       OR NEW.voided_by IS DISTINCT FROM nullif(current_setting('app.user_id', true), '')::uuid
       OR NEW.id IS DISTINCT FROM OLD.id
       OR NEW.org_id IS DISTINCT FROM OLD.org_id
       OR NEW.requisition_id IS DISTINCT FROM OLD.requisition_id
       OR NEW.kind IS DISTINCT FROM OLD.kind
       OR NEW.amount_paise IS DISTINCT FROM OLD.amount_paise
       OR NEW.incurred_on IS DISTINCT FROM OLD.incurred_on
       OR NEW.note IS DISTINCT FROM OLD.note
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at) THEN
    RAISE EXCEPTION 'requisition_costs: an entry is only ever voided, once, by the person voiding it'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER requisition_costs_guard BEFORE UPDATE ON requisition_costs
  FOR EACH ROW EXECUTE FUNCTION requisition_costs_guard();
-- <<< hand-written (WP-19) <<<
