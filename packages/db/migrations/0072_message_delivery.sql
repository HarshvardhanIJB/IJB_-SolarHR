CREATE TABLE "calendar_feed_settings" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"offered" boolean DEFAULT false NOT NULL,
	"changed_by" uuid NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "calendar_feed_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "calendar_feeds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"issued_db_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_feeds_user_uq" UNIQUE("org_id","user_id"),
	CONSTRAINT "calendar_feeds_token_uq" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "calendar_feeds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "notification_channel_states" (
	"org_id" uuid NOT NULL,
	"channel" "notification_channel" NOT NULL,
	"paused_at" timestamp with time zone,
	"reason" text,
	"resume_after" timestamp with time zone,
	"suspect_delivery_id" uuid,
	"last_success_at" timestamp with time zone,
	"test_confirmed_at" timestamp with time zone,
	"warned_at" timestamp with time zone,
	CONSTRAINT "notification_channel_states_org_id_channel_pk" PRIMARY KEY("org_id","channel")
);
--> statement-breakpoint
ALTER TABLE "notification_channel_states" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "notification_channel_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"channel" "notification_channel" NOT NULL,
	"template_id" text NOT NULL,
	"variables" jsonb NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_channel_templates_uq" UNIQUE("org_id","event_key","channel"),
	CONSTRAINT "notification_channel_templates_channel_ck" CHECK ("notification_channel_templates"."channel" in ('sms', 'whatsapp'))
);
--> statement-breakpoint
ALTER TABLE "notification_channel_templates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "notification_delivery_extras" (
	"delivery_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"template_vars" jsonb,
	"calendar_filename" text,
	"calendar" text,
	"sending_since" timestamp with time zone,
	"unconfirmed" integer DEFAULT 0 NOT NULL,
	"maybe_sent" boolean DEFAULT false NOT NULL,
	"held_at" timestamp with time zone,
	"requeues" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notification_delivery_extras" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "calendar_feed_settings" ADD CONSTRAINT "calendar_feed_settings_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_feeds" ADD CONSTRAINT "calendar_feeds_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_feeds" ADD CONSTRAINT "calendar_feeds_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_channel_states" ADD CONSTRAINT "notification_channel_states_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_channel_templates" ADD CONSTRAINT "notification_channel_templates_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_delivery_extras" ADD CONSTRAINT "notification_delivery_extras_delivery_id_notification_deliveries_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."notification_deliveries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_delivery_extras" ADD CONSTRAINT "notification_delivery_extras_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "org_isolation" ON "calendar_feed_settings" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("calendar_feed_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("calendar_feed_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "calendar_feeds" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("calendar_feeds"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("calendar_feeds"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "notification_channel_states" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("notification_channel_states"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("notification_channel_states"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "notification_channel_templates" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("notification_channel_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("notification_channel_templates"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "notification_delivery_extras" AS PERMISSIVE FOR ALL TO "solarhr_app" USING ("notification_delivery_extras"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("notification_delivery_extras"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- A login that is disabled loses its calendar address for good, by whatever path it was disabled.
-- The row stays, marked, so the person can be told; the code that disables then records the cause.
CREATE FUNCTION calendar_feed_dies_with_login() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE calendar_feeds SET ended_at = now(), ended_by = 'login_disabled'
   WHERE org_id = NEW.org_id AND user_id = NEW.id AND ended_at IS NULL;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER calendar_feeds_die_with_login AFTER UPDATE OF status ON users
FOR EACH ROW WHEN (NEW.status = 'disabled') EXECUTE FUNCTION calendar_feed_dies_with_login();
