CREATE TABLE "limit_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"staff_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"amount_paise" bigint NOT NULL,
	"message" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by_staff_id" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "limit_requests_amount_chk" CHECK ("limit_requests"."amount_paise" > 0),
	CONSTRAINT "limit_requests_status_chk" CHECK ("limit_requests"."status" in ('pending', 'approved', 'declined'))
);
--> statement-breakpoint
CREATE TABLE "limit_topups" (
	"id" uuid PRIMARY KEY NOT NULL,
	"staff_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"amount_paise" bigint NOT NULL,
	"reason" text NOT NULL,
	"source" text NOT NULL,
	"request_id" uuid,
	"by_staff_id" uuid NOT NULL,
	"otp_verified" boolean NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "limit_topups_amount_chk" CHECK ("limit_topups"."amount_paise" > 0),
	CONSTRAINT "limit_topups_source_chk" CHECK ("limit_topups"."source" in ('manual', 'copy_yesterday', 'request'))
);
--> statement-breakpoint
CREATE TABLE "staff_daily_limits" (
	"id" uuid PRIMARY KEY NOT NULL,
	"staff_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"limit_paise" bigint DEFAULT 0 NOT NULL,
	"used_paise" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_daily_limits_amounts_chk" CHECK ("staff_daily_limits"."limit_paise" >= 0 and "staff_daily_limits"."used_paise" >= 0)
);
--> statement-breakpoint
ALTER TABLE "limit_requests" ADD CONSTRAINT "limit_requests_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "limit_requests" ADD CONSTRAINT "limit_requests_decided_by_staff_id_staff_id_fk" FOREIGN KEY ("decided_by_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "limit_topups" ADD CONSTRAINT "limit_topups_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "limit_topups" ADD CONSTRAINT "limit_topups_request_id_limit_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."limit_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "limit_topups" ADD CONSTRAINT "limit_topups_by_staff_id_staff_id_fk" FOREIGN KEY ("by_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_daily_limits" ADD CONSTRAINT "staff_daily_limits_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "limit_requests_date_idx" ON "limit_requests" USING btree ("business_date");--> statement-breakpoint
CREATE UNIQUE INDEX "limit_requests_one_pending_uq" ON "limit_requests" USING btree ("staff_id","business_date") WHERE "limit_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "limit_topups_date_idx" ON "limit_topups" USING btree ("business_date");--> statement-breakpoint
CREATE INDEX "limit_topups_staff_idx" ON "limit_topups" USING btree ("staff_id","business_date");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_daily_limits_staff_date_uq" ON "staff_daily_limits" USING btree ("staff_id","business_date");--> statement-breakpoint
CREATE INDEX "staff_daily_limits_date_idx" ON "staff_daily_limits" USING btree ("business_date");