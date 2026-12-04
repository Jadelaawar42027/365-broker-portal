CREATE TYPE "public"."checkin_kind" AS ENUM('welcome_nudge', 'checkin_day3', 'checkin_day30', 'checkin_day60', 'checkin_day90');--> statement-breakpoint
CREATE TYPE "public"."checkin_sentiment" AS ENUM('positive', 'needs_help', 'negative', 'unclassified');--> statement-breakpoint
CREATE TABLE "broker_checkins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"broker_id" uuid NOT NULL,
	"kind" "checkin_kind" NOT NULL,
	"sent_at" timestamp with time zone,
	"reply_text" text,
	"sentiment" "checkin_sentiment",
	"escalated" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "broker_checkins_broker_kind_unique" UNIQUE("broker_id","kind")
);
--> statement-breakpoint
ALTER TABLE "broker_checkins" ADD CONSTRAINT "broker_checkins_broker_id_brokers_id_fk" FOREIGN KEY ("broker_id") REFERENCES "public"."brokers"("id") ON DELETE cascade ON UPDATE no action;