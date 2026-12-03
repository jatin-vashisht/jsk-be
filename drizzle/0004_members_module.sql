CREATE TABLE "member_bank_accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"member_id" uuid NOT NULL,
	"bank_name" text,
	"branch_name" text,
	"ifsc" text NOT NULL,
	"account_no_enc" text NOT NULL,
	"account_last4" text NOT NULL,
	"valid_from" timestamp with time zone DEFAULT now() NOT NULL,
	"valid_to" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "member_changes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"member_id" uuid NOT NULL,
	"field" text NOT NULL,
	"old_value" text,
	"new_value" text,
	"reason" text NOT NULL,
	"changed_by_staff_id" uuid NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member_nominees" (
	"id" uuid PRIMARY KEY NOT NULL,
	"member_id" uuid NOT NULL,
	"name" text NOT NULL,
	"relation" text NOT NULL,
	"date_of_birth" date,
	"mobile" text,
	"share_pct" integer DEFAULT 100 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_nominees_relation_chk" CHECK ("member_nominees"."relation" in ('spouse', 'son', 'daughter', 'father', 'mother', 'sibling', 'other'))
);
--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "date_of_birth" date;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "gender" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "marital_status" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "occupation" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "address_line" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "locality" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "city" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "state" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "pin_code" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "aadhaar_enc" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "aadhaar_last4" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "aadhaar_hash" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "pan_enc" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "pan_last4" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "pan_hash" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "shares_applied" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "registered_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "kyc_method" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "kyc_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "kyc_verified_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "approved_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "approval_resolution_no" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "rejected_on" date;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "rejection_reason" text;--> statement-breakpoint
ALTER TABLE "member_bank_accounts" ADD CONSTRAINT "member_bank_accounts_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_changes" ADD CONSTRAINT "member_changes_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_nominees" ADD CONSTRAINT "member_nominees_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "member_bank_member_idx" ON "member_bank_accounts" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "member_changes_member_idx" ON "member_changes" USING btree ("member_id","changed_at");--> statement-breakpoint
CREATE INDEX "member_nominees_member_idx" ON "member_nominees" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "members_mobile_idx" ON "members" USING btree ("mobile");--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_aadhaarHash_unique" UNIQUE("aadhaar_hash");--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_panHash_unique" UNIQUE("pan_hash");--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_gender_chk" CHECK ("members"."gender" is null or "members"."gender" in ('female', 'male', 'other'));--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_shares_chk" CHECK ("members"."shares_applied" >= 0);