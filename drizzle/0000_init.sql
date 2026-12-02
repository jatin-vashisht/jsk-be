CREATE TABLE "permissions" (
	"key" text PRIMARY KEY NOT NULL,
	"description" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "role_permissions" (
	"role_code" text NOT NULL,
	"permission_key" text NOT NULL,
	CONSTRAINT "role_permissions_role_code_permission_key_pk" PRIMARY KEY("role_code","permission_key")
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"code" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_no" text NOT NULL,
	"member_id" uuid NOT NULL,
	"product" text NOT NULL,
	"rate_bp" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"opened_on" date NOT NULL,
	"closed_on" date,
	"branch_id" uuid NOT NULL,
	"balance_paise" bigint DEFAULT 0 NOT NULL,
	"blocked_paise" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounts_accountNo_unique" UNIQUE("account_no"),
	CONSTRAINT "accounts_product_chk" CHECK ("accounts"."product" in ('SB', 'CD', 'RD', 'FD', 'SHARE')),
	CONSTRAINT "accounts_status_chk" CHECK ("accounts"."status" in ('active', 'closure_requested', 'matured', 'closed')),
	CONSTRAINT "accounts_balance_chk" CHECK ("accounts"."balance_paise" >= 0 and "accounts"."blocked_paise" >= 0 and "accounts"."blocked_paise" <= "accounts"."balance_paise")
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"actor_name" text,
	"actor_role" text,
	"action" text NOT NULL,
	"module" text NOT NULL,
	"record_type" text,
	"record_id" text,
	"otp_verified" boolean DEFAULT false NOT NULL,
	"ip" text,
	"user_agent" text,
	"session_id" uuid,
	"before" jsonb,
	"after" jsonb,
	"reason" text
);
--> statement-breakpoint
CREATE TABLE "otp_challenges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"channel" text NOT NULL,
	"provider" text NOT NULL,
	"destination_masked" text NOT NULL,
	"code_hash" text,
	"provider_ref" text,
	"context" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"resend_count" integer DEFAULT 0 NOT NULL,
	"last_sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"consumed_at" timestamp with time zone,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "otp_purpose_chk" CHECK ("otp_challenges"."purpose" in ('login', 'member_login', 'approval')),
	CONSTRAINT "otp_channel_chk" CHECK ("otp_challenges"."channel" in ('email', 'sms'))
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"ip" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"idle_expires_at" timestamp with time zone NOT NULL,
	"absolute_expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	CONSTRAINT "sessions_tokenHash_unique" UNIQUE("token_hash"),
	CONSTRAINT "sessions_subject_chk" CHECK ("sessions"."subject_type" in ('staff', 'member'))
);
--> statement-breakpoint
CREATE TABLE "loan_allocations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"txn_id" uuid NOT NULL,
	"loan_id" uuid NOT NULL,
	"installment_n" integer NOT NULL,
	"principal_paise" bigint DEFAULT 0 NOT NULL,
	"interest_paise" bigint DEFAULT 0 NOT NULL,
	"penal_paise" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transactions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"txn_no" text NOT NULL,
	"receipt_no" text,
	"business_date" date NOT NULL,
	"posted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"type" text NOT NULL,
	"mode" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"direction" text NOT NULL,
	"member_id" uuid,
	"account_id" uuid,
	"loan_id" uuid,
	"reference" text,
	"remarks" text,
	"status" text DEFAULT 'completed' NOT NULL,
	"posted_by_staff_id" uuid,
	"branch_id" uuid NOT NULL,
	"reversal_of_txn_id" uuid,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transactions_txnNo_unique" UNIQUE("txn_no"),
	CONSTRAINT "transactions_idempotencyKey_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "txn_type_chk" CHECK ("transactions"."type" in ('deposit', 'withdrawal', 'emi', 'disbursal', 'share', 'fee', 'interest', 'transfer', 'closure_payout', 'reversal')),
	CONSTRAINT "txn_mode_chk" CHECK ("transactions"."mode" in ('cash', 'upi', 'cheque', 'neft', 'transfer', 'auto_debit', 'system')),
	CONSTRAINT "txn_status_chk" CHECK ("transactions"."status" in ('completed', 'pending_clearance', 'pending_countersign', 'failed', 'reversed')),
	CONSTRAINT "txn_direction_chk" CHECK ("transactions"."direction" in ('in', 'out')),
	CONSTRAINT "txn_amount_chk" CHECK ("transactions"."amount_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "guarantor_notices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"loan_id" uuid NOT NULL,
	"guarantor_member_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "loan_guarantors" (
	"id" uuid PRIMARY KEY NOT NULL,
	"loan_id" uuid NOT NULL,
	"guarantor_member_id" uuid NOT NULL,
	"required_block_paise" bigint NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loan_guarantors_uq" UNIQUE("loan_id","guarantor_member_id"),
	CONSTRAINT "loan_guarantors_status_chk" CHECK ("loan_guarantors"."status" in ('proposed', 'blocked', 'released', 'replaced'))
);
--> statement-breakpoint
CREATE TABLE "loan_installments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"loan_id" uuid NOT NULL,
	"n" integer NOT NULL,
	"due_date" date NOT NULL,
	"emi_paise" bigint NOT NULL,
	"principal_paise" bigint NOT NULL,
	"interest_paise" bigint NOT NULL,
	"paid_paise" bigint DEFAULT 0 NOT NULL,
	"paid_on" date,
	CONSTRAINT "loan_installments_loan_n_uq" UNIQUE("loan_id","n"),
	CONSTRAINT "loan_installments_paid_chk" CHECK ("loan_installments"."paid_paise" >= 0 and "loan_installments"."paid_paise" <= "loan_installments"."emi_paise")
);
--> statement-breakpoint
CREATE TABLE "loans" (
	"id" uuid PRIMARY KEY NOT NULL,
	"loan_no" text NOT NULL,
	"member_id" uuid NOT NULL,
	"scheme_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"principal_paise" bigint NOT NULL,
	"rate_bp" integer NOT NULL,
	"tenure_months" integer NOT NULL,
	"emi_paise" bigint NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"applied_on" date NOT NULL,
	"approved_on" date,
	"issued_on" date,
	"closed_on" date,
	"principal_outstanding_paise" bigint DEFAULT 0 NOT NULL,
	"branch_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loans_loanNo_unique" UNIQUE("loan_no"),
	CONSTRAINT "loans_status_chk" CHECK ("loans"."status" in ('draft', 'block_pending', 'pending_approval', 'rejected', 'ready_to_issue', 'active', 'closed', 'foreclosed', 'written_off')),
	CONSTRAINT "loans_amounts_chk" CHECK ("loans"."principal_paise" > 0 and "loans"."principal_outstanding_paise" >= 0 and "loans"."principal_outstanding_paise" <= "loans"."principal_paise")
);
--> statement-breakpoint
CREATE TABLE "members" (
	"id" uuid PRIMARY KEY NOT NULL,
	"member_no" text NOT NULL,
	"full_name" text NOT NULL,
	"father_spouse_name" text,
	"mobile" text NOT NULL,
	"email" text,
	"membership_type" text DEFAULT 'ordinary' NOT NULL,
	"status" text DEFAULT 'pending_approval' NOT NULL,
	"kyc_status" text DEFAULT 'pending' NOT NULL,
	"branch_id" uuid NOT NULL,
	"joined_on" date NOT NULL,
	"approved_on" date,
	"deactivated_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "members_memberNo_unique" UNIQUE("member_no"),
	CONSTRAINT "members_status_chk" CHECK ("members"."status" in ('pending_approval', 'active', 'dormant', 'deactivated', 'rejected')),
	CONSTRAINT "members_kyc_chk" CHECK ("members"."kyc_status" in ('pending', 'verified', 'rekyc_due')),
	CONSTRAINT "members_type_chk" CHECK ("members"."membership_type" in ('ordinary', 'nominal'))
);
--> statement-breakpoint
CREATE TABLE "branches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'office' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "branches_code_unique" UNIQUE("code"),
	CONSTRAINT "branches_kind_chk" CHECK ("branches"."kind" in ('office', 'field_zone'))
);
--> statement-breakpoint
CREATE TABLE "loan_schemes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"rate_bp" integer NOT NULL,
	"max_amount_paise" bigint NOT NULL,
	"tenures_months" integer[] NOT NULL,
	"guarantors_required" integer DEFAULT 2 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loan_schemes_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "staff" (
	"id" uuid PRIMARY KEY NOT NULL,
	"staff_no" text NOT NULL,
	"username" text NOT NULL,
	"full_name" text NOT NULL,
	"mobile" text NOT NULL,
	"email" text NOT NULL,
	"role_code" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"counter_label" text,
	"name_on_receipts" text,
	"start_page" text DEFAULT 'dashboard' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_staffNo_unique" UNIQUE("staff_no"),
	CONSTRAINT "staff_username_unique" UNIQUE("username"),
	CONSTRAINT "staff_email_unique" UNIQUE("email"),
	CONSTRAINT "staff_status_chk" CHECK ("staff"."status" in ('draft', 'active', 'disabled'))
);
--> statement-breakpoint
CREATE TABLE "staff_credentials" (
	"staff_id" uuid PRIMARY KEY NOT NULL,
	"password_hash" text NOT NULL,
	"must_change" boolean DEFAULT false NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "staff_permission_overrides" (
	"staff_id" uuid NOT NULL,
	"permission_key" text NOT NULL,
	"effect" text NOT NULL,
	CONSTRAINT "staff_permission_overrides_staff_id_permission_key_pk" PRIMARY KEY("staff_id","permission_key"),
	CONSTRAINT "spo_effect_chk" CHECK ("staff_permission_overrides"."effect" in ('grant', 'revoke'))
);
--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_code_roles_code_fk" FOREIGN KEY ("role_code") REFERENCES "public"."roles"("code") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_key_permissions_key_fk" FOREIGN KEY ("permission_key") REFERENCES "public"."permissions"("key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_allocations" ADD CONSTRAINT "loan_allocations_txn_id_transactions_id_fk" FOREIGN KEY ("txn_id") REFERENCES "public"."transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_allocations" ADD CONSTRAINT "loan_allocations_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_posted_by_staff_id_staff_id_fk" FOREIGN KEY ("posted_by_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guarantor_notices" ADD CONSTRAINT "guarantor_notices_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guarantor_notices" ADD CONSTRAINT "guarantor_notices_guarantor_member_id_members_id_fk" FOREIGN KEY ("guarantor_member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_guarantors" ADD CONSTRAINT "loan_guarantors_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_guarantors" ADD CONSTRAINT "loan_guarantors_guarantor_member_id_members_id_fk" FOREIGN KEY ("guarantor_member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_installments" ADD CONSTRAINT "loan_installments_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_scheme_id_loan_schemes_id_fk" FOREIGN KEY ("scheme_id") REFERENCES "public"."loan_schemes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_role_code_roles_code_fk" FOREIGN KEY ("role_code") REFERENCES "public"."roles"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_credentials" ADD CONSTRAINT "staff_credentials_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_permission_overrides" ADD CONSTRAINT "staff_permission_overrides_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_permission_overrides" ADD CONSTRAINT "staff_permission_overrides_permission_key_permissions_key_fk" FOREIGN KEY ("permission_key") REFERENCES "public"."permissions"("key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_member_idx" ON "accounts" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "audit_at_idx" ON "audit_log" USING btree ("at");--> statement-breakpoint
CREATE INDEX "audit_record_idx" ON "audit_log" USING btree ("record_type","record_id");--> statement-breakpoint
CREATE INDEX "audit_actor_idx" ON "audit_log" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "otp_subject_idx" ON "otp_challenges" USING btree ("subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "sessions_subject_idx" ON "sessions" USING btree ("subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "loan_allocations_loan_idx" ON "loan_allocations" USING btree ("loan_id");--> statement-breakpoint
CREATE INDEX "loan_allocations_txn_idx" ON "loan_allocations" USING btree ("txn_id");--> statement-breakpoint
CREATE INDEX "txn_business_date_idx" ON "transactions" USING btree ("business_date");--> statement-breakpoint
CREATE INDEX "txn_member_idx" ON "transactions" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "txn_loan_idx" ON "transactions" USING btree ("loan_id");--> statement-breakpoint
CREATE INDEX "txn_account_idx" ON "transactions" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "txn_staff_date_idx" ON "transactions" USING btree ("posted_by_staff_id","business_date");--> statement-breakpoint
CREATE INDEX "guarantor_notices_loan_idx" ON "guarantor_notices" USING btree ("loan_id","guarantor_member_id");--> statement-breakpoint
CREATE INDEX "loan_guarantors_member_idx" ON "loan_guarantors" USING btree ("guarantor_member_id");--> statement-breakpoint
CREATE INDEX "loan_installments_due_idx" ON "loan_installments" USING btree ("due_date");--> statement-breakpoint
CREATE INDEX "loans_member_idx" ON "loans" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "loans_status_idx" ON "loans" USING btree ("status");--> statement-breakpoint
CREATE INDEX "members_branch_idx" ON "members" USING btree ("branch_id");--> statement-breakpoint
CREATE INDEX "members_joined_idx" ON "members" USING btree ("joined_on");--> statement-breakpoint
CREATE INDEX "staff_branch_idx" ON "staff" USING btree ("branch_id");