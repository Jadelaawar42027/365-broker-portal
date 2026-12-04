ALTER TYPE "public"."provisioning_action" ADD VALUE 'remove';--> statement-breakpoint
ALTER TYPE "public"."provisioning_system" ADD VALUE 'ai_roster';--> statement-breakpoint
ALTER TABLE "provisioning_tasks" ALTER COLUMN "broker_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "brokers" ADD COLUMN "ai_roster_phone" text;--> statement-breakpoint
ALTER TABLE "provisioning_tasks" ADD COLUMN "target_phone" text;