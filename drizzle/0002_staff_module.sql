CREATE TABLE "role_default_limits" (
	"role_code" text PRIMARY KEY NOT NULL,
	"daily_limit_paise" bigint NOT NULL,
	"max_single_paise" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "society_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"registered_name" text NOT NULL,
	"staff_seat_limit" integer DEFAULT 15 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "society_settings_single_row_chk" CHECK ("society_settings"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "staff_drafts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"data" jsonb NOT NULL,
	"created_by_staff_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "branches" ADD COLUMN "sort_order" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "father_name" text;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "date_of_birth" date;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "gender" text;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "aadhaar_enc" text;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "aadhaar_last4" text;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "pan_enc" text;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "reports_to_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "joining_date" date;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "employment_type" text;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "login_hours" text;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "office_network_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "suggested_limit_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "max_single_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "limit_counts" jsonb;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "can_request_more" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "created_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "disabled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "disabled_reason" text;--> statement-breakpoint
ALTER TABLE "staff_credentials" ADD COLUMN "temp_password_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "role_default_limits" ADD CONSTRAINT "role_default_limits_role_code_roles_code_fk" FOREIGN KEY ("role_code") REFERENCES "public"."roles"("code") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_reports_to_staff_id_staff_id_fk" FOREIGN KEY ("reports_to_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_gender_chk" CHECK ("staff"."gender" is null or "staff"."gender" in ('male', 'female', 'other'));--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_employment_chk" CHECK ("staff"."employment_type" is null or "staff"."employment_type" in ('permanent', 'contract', 'probation'));--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_limits_chk" CHECK ("staff"."suggested_limit_paise" >= 0 and "staff"."max_single_paise" >= 0);