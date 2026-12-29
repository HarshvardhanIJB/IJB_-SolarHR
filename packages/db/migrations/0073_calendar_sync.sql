CREATE TABLE "calendar_sync_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"source_id" uuid NOT NULL,
	"mailbox" text NOT NULL,
	"wanted" jsonb,
	"wanted_hash" text,
	"sent_hash" text,
	"event_id" text,
	"maybe_created" boolean DEFAULT false NOT NULL,
	"generation" integer DEFAULT 0 NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"claimed_at" timestamp with time zone,
	"last_error" text,
	"ends_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_sync_items_source_uq" UNIQUE("org_id","user_id","kind","source_id","mailbox"),
	CONSTRAINT "calendar_sync_items_kind_ck" CHECK ("calendar_sync_items"."kind" in ('leave', 'holiday', 'interview', 'training', 'check')),
	CONSTRAINT "calendar_sync_items_state_ck" CHECK ("calendar_sync_items"."state" in ('pending', 'written', 'failed', 'removed'))
);
--> statement-breakpoint
ALTER TABLE "calendar_sync_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "calendar_sync_people" (
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"opted_out" boolean DEFAULT false NOT NULL,
	"noticed_at" timestamp with time zone,
	"problem" text,
	"problem_at" timestamp with time zone,
	"problem_detail" text,
	"problem_mailbox" text,
	"not_before" timestamp with time zone,
	"held_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_sync_people_org_id_user_id_pk" PRIMARY KEY("org_id","user_id"),
	CONSTRAINT "calendar_sync_people_problem_ck" CHECK ("calendar_sync_people"."problem" in ('mailbox', 'denied'))
);
--> statement-breakpoint
ALTER TABLE "calendar_sync_people" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "calendar_sync_settings" (
	"org_id" uuid NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"holidays" boolean DEFAULT false NOT NULL,
	"paused_at" timestamp with time zone,
	"reason" text,
	"resume_after" timestamp with time zone,
	"suspect_user_id" uuid,
	"last_success_at" timestamp with time zone,
	"check_requested_at" timestamp with time zone,
	"check_requested_by" uuid,
	"checked_at" timestamp with time zone,
	"check_error" text,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_sync_settings_org_id_pk" PRIMARY KEY("org_id")
);
--> statement-breakpoint
ALTER TABLE "calendar_sync_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "calendar_sync_items" ADD CONSTRAINT "calendar_sync_items_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_sync_items" ADD CONSTRAINT "calendar_sync_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_sync_people" ADD CONSTRAINT "calendar_sync_people_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_sync_people" ADD CONSTRAINT "calendar_sync_people_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_sync_settings" ADD CONSTRAINT "calendar_sync_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_sync_settings" ADD CONSTRAINT "calendar_sync_settings_check_requested_by_users_id_fk" FOREIGN KEY ("check_requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "calendar_sync_items_due_idx" ON "calendar_sync_items" USING btree ("org_id","state");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "calendar_sync_items" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("calendar_sync_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("calendar_sync_items"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "calendar_sync_people" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("calendar_sync_people"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("calendar_sync_people"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "calendar_sync_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("calendar_sync_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("calendar_sync_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);