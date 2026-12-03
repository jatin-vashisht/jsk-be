CREATE TABLE "known_devices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"device_hash" text NOT NULL,
	"label" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "known_devices_subject_device_uq" UNIQUE("subject_type","subject_id","device_hash")
);
--> statement-breakpoint
CREATE TABLE "deposit_schemes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"product" text NOT NULL,
	"rate_bp" integer NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deposit_schemes_code_unique" UNIQUE("code"),
	CONSTRAINT "deposit_schemes_product_chk" CHECK ("deposit_schemes"."product" in ('SB', 'CD', 'RD', 'FD'))
);
--> statement-breakpoint
CREATE TABLE "limit_rules" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"enforce" boolean DEFAULT true NOT NULL,
	"reset_at" text DEFAULT '23:59' NOT NULL,
	"max_top_up_paise" bigint DEFAULT 30000000 NOT NULL,
	"carry_forward" boolean DEFAULT false NOT NULL,
	"counts" jsonb DEFAULT '{"deposits":true,"withdrawals":true,"emis":true,"loanPayouts":true,"fees":true,"transfers":false}'::jsonb NOT NULL,
	"top_up_by" text DEFAULT 'superadmin' NOT NULL,
	"bm_top_up_cap_paise" bigint DEFAULT 10000000 NOT NULL,
	"require_otp" boolean DEFAULT true NOT NULL,
	"allow_requests" boolean DEFAULT true NOT NULL,
	"warn_at_percent" integer DEFAULT 90 NOT NULL,
	"prepare_at" text DEFAULT '09:00' NOT NULL,
	"cash_payout_cap_paise" bigint DEFAULT 2000000 NOT NULL,
	"updated_by_staff_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "limit_rules_single_row_chk" CHECK ("limit_rules"."id" = 1),
	CONSTRAINT "limit_rules_reset_chk" CHECK ("limit_rules"."reset_at" in ('23:59', '21:00', '06:00')),
	CONSTRAINT "limit_rules_prepare_chk" CHECK ("limit_rules"."prepare_at" in ('08:30', '09:00', '09:30')),
	CONSTRAINT "limit_rules_topup_by_chk" CHECK ("limit_rules"."top_up_by" in ('superadmin', 'superadmin_and_bm'))
);
--> statement-breakpoint
CREATE TABLE "staff_notification_preferences" (
	"staff_id" uuid NOT NULL,
	"event_code" text NOT NULL,
	"in_app" boolean NOT NULL,
	"email" boolean NOT NULL,
	"sms" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_notification_preferences_staff_id_event_code_pk" PRIMARY KEY("staff_id","event_code")
);
--> statement-breakpoint
ALTER TABLE "branches" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "branches" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "loan_schemes" ADD COLUMN "sort_order" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "loan_schemes" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "registration_no" text;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "head_office" text DEFAULT 'Head Office, Badli' NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "office_phone" text;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "office_email" text;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "admission_fee_paise" bigint DEFAULT 10000 NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "share_value_paise" bigint DEFAULT 10000 NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "first_compulsory_deposit_paise" bigint DEFAULT 50000 NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "passbook_fee_paise" bigint DEFAULT 5000 NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "loan_processing_fee_bp" integer DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "loan_processing_min_paise" bigint DEFAULT 25000 NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "late_emi_penalty_bp_per_month" integer DEFAULT 200 NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "sms_after_transaction" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "emi_reminder" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "emi_reminder_days_before" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "guarantor_alert" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "guarantor_alert_days_overdue" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "branch_cash_summary" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "branch_cash_summary_at" text DEFAULT '18:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "inactivity_minutes" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "withdrawal_approval_above_paise" bigint DEFAULT 5000000 NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "collection_target_bp" integer DEFAULT 9500 NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "updated_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "language" text DEFAULT 'en' NOT NULL;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "sign_in_alerts" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "staff_notification_preferences" ADD CONSTRAINT "staff_notification_preferences_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "society_settings" ADD CONSTRAINT "society_settings_inactivity_chk" CHECK ("society_settings"."inactivity_minutes" in (15, 30, 60));--> statement-breakpoint
-- Existing databases: show the loan schemes in the PRD order (new ones get it from the seed).
UPDATE "loan_schemes" SET "sort_order" = CASE "code" WHEN 'PERSONAL' THEN 0 WHEN 'BUSINESS' THEN 1 WHEN 'EDUCATION' THEN 2 WHEN 'HOUSING' THEN 3 WHEN 'VEHICLE' THEN 4 WHEN 'EMERGENCY' THEN 5 ELSE 6 END;
