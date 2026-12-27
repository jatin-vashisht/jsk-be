ALTER TABLE "members" ALTER COLUMN "shares_applied" SET DEFAULT 0;--> statement-breakpoint
ALTER TABLE "member_bank_accounts" ADD COLUMN "account_holder" text;--> statement-breakpoint
ALTER TABLE "member_bank_accounts" ADD COLUMN "account_type" text;--> statement-breakpoint
ALTER TABLE "member_nominees" ADD COLUMN "guardian_name" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "alt_mobile" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "monthly_income" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "employer" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "district" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "landmark" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "residence_type" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "current_address_line" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "current_city" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "current_pin_code" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "home_lat" double precision;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "home_lng" double precision;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "home_accuracy_m" double precision;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "home_located_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "home_maps_link" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "form60" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "extra_id_type" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "extra_id_enc" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "extra_id_last4" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "upi_id" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "introducer_member_id" uuid;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "compulsory_monthly_paise" bigint;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "registration_fee_paise" bigint;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "monthly_deposit_paise" bigint;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "first_compulsory_deposit_paise" bigint;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "passbook_fee_paise" bigint;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "registration_fee_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "monthly_deposit_paise" bigint DEFAULT 100000 NOT NULL;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_introducer_member_id_members_id_fk" FOREIGN KEY ("introducer_member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- The admission fee becomes the registration fee (same amount); share value goes in the next migration (no share capital).
UPDATE "society_settings" SET "registration_fee_paise" = "admission_fee_paise";
