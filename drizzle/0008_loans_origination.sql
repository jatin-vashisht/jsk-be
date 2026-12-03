CREATE TABLE "account_liens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"loan_id" uuid NOT NULL,
	"guarantor_member_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by_staff_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	CONSTRAINT "account_liens_amount_chk" CHECK ("account_liens"."amount_paise" > 0),
	CONSTRAINT "account_liens_status_chk" CHECK ("account_liens"."status" in ('active', 'released'))
);
--> statement-breakpoint
ALTER TABLE "loans" ADD COLUMN "emi_day" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "loans" ADD COLUMN "created_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "loans" ADD COLUMN "approved_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "loans" ADD COLUMN "issued_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "loans" ADD COLUMN "decision_reason" text;--> statement-breakpoint
ALTER TABLE "loans" ADD COLUMN "payout_mode" text;--> statement-breakpoint
ALTER TABLE "loans" ADD COLUMN "fee_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "loans" ADD COLUMN "shares_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "loans" ADD COLUMN "net_paid_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "account_liens" ADD CONSTRAINT "account_liens_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_liens" ADD CONSTRAINT "account_liens_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_liens" ADD CONSTRAINT "account_liens_guarantor_member_id_members_id_fk" FOREIGN KEY ("guarantor_member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_liens" ADD CONSTRAINT "account_liens_created_by_staff_id_staff_id_fk" FOREIGN KEY ("created_by_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_liens_loan_idx" ON "account_liens" USING btree ("loan_id");--> statement-breakpoint
CREATE INDEX "account_liens_account_idx" ON "account_liens" USING btree ("account_id");--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_created_by_staff_id_staff_id_fk" FOREIGN KEY ("created_by_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_approved_by_staff_id_staff_id_fk" FOREIGN KEY ("approved_by_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_issued_by_staff_id_staff_id_fk" FOREIGN KEY ("issued_by_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;