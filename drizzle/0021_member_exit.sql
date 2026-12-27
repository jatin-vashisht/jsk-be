ALTER TABLE "members" ADD COLUMN "deactivation_reason" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "deactivation_notes" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "deactivation_requested_on" date;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "deactivated_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "closure_payout_mode" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "closure_reference" text;