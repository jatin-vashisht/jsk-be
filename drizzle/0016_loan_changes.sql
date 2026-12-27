CREATE TABLE "loan_changes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"ref" text,
	"loan_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"choice" text,
	"months" integer,
	"emi_day" integer,
	"first_due_date" date,
	"purpose" text,
	"fee_paise" bigint,
	"next_n" integer NOT NULL,
	"outstanding_before_paise" bigint NOT NULL,
	"emi_before_paise" bigint NOT NULL,
	"blocks" jsonb,
	"txn_id" uuid,
	"requested_by_staff_id" uuid NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"decided_by_staff_id" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loan_changes_ref_unique" UNIQUE("ref"),
	CONSTRAINT "loan_changes_kind_chk" CHECK ("loan_changes"."kind" in ('part_payment', 'top_up')),
	CONSTRAINT "loan_changes_status_chk" CHECK ("loan_changes"."status" in ('done', 'pending', 'approved', 'cancelled')),
	CONSTRAINT "loan_changes_amount_chk" CHECK ("loan_changes"."amount_paise" > 0)
);
--> statement-breakpoint
ALTER TABLE "transactions" DROP CONSTRAINT "txn_type_chk";--> statement-breakpoint
ALTER TABLE "loan_changes" ADD CONSTRAINT "loan_changes_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_changes" ADD CONSTRAINT "loan_changes_txn_id_transactions_id_fk" FOREIGN KEY ("txn_id") REFERENCES "public"."transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_changes" ADD CONSTRAINT "loan_changes_requested_by_staff_id_staff_id_fk" FOREIGN KEY ("requested_by_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_changes" ADD CONSTRAINT "loan_changes_decided_by_staff_id_staff_id_fk" FOREIGN KEY ("decided_by_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "loan_changes_loan_idx" ON "loan_changes" USING btree ("loan_id");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "txn_type_chk" CHECK ("transactions"."type" in ('deposit', 'withdrawal', 'emi', 'part_payment', 'disbursal', 'share', 'fee', 'interest', 'transfer', 'closure_payout', 'reversal'));