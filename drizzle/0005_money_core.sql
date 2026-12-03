CREATE TABLE "account_fd_terms" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"principal_paise" bigint NOT NULL,
	"term_months" integer NOT NULL,
	"maturity_date" date NOT NULL,
	"maturity_instruction" text DEFAULT 'payout_sb' NOT NULL,
	CONSTRAINT "fd_terms_chk" CHECK ("account_fd_terms"."principal_paise" > 0 and "account_fd_terms"."term_months" between 6 and 120),
	CONSTRAINT "fd_instruction_chk" CHECK ("account_fd_terms"."maturity_instruction" in ('renew', 'payout_sb', 'payout_bank'))
);
--> statement-breakpoint
CREATE TABLE "account_rd_terms" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"instalment_paise" bigint NOT NULL,
	"tenure_months" integer NOT NULL,
	"instalment_day" integer NOT NULL,
	"maturity_date" date NOT NULL,
	CONSTRAINT "rd_terms_chk" CHECK ("account_rd_terms"."instalment_paise" > 0 and "account_rd_terms"."tenure_months" between 12 and 60 and "account_rd_terms"."instalment_day" between 1 and 28)
);
--> statement-breakpoint
CREATE TABLE "gl_heads" (
	"code" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "gl_heads_type_chk" CHECK ("gl_heads"."type" in ('asset', 'liability', 'equity', 'income', 'expense'))
);
--> statement-breakpoint
CREATE TABLE "journal_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"txn_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"narration" text NOT NULL,
	"posted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "journal_entries_txnId_unique" UNIQUE("txn_id")
);
--> statement-breakpoint
CREATE TABLE "journal_lines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"entry_id" uuid NOT NULL,
	"gl_code" text NOT NULL,
	"account_id" uuid,
	"loan_id" uuid,
	"debit_paise" bigint DEFAULT 0 NOT NULL,
	"credit_paise" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "journal_lines_one_side_chk" CHECK (("journal_lines"."debit_paise" > 0 and "journal_lines"."credit_paise" = 0) or ("journal_lines"."credit_paise" > 0 and "journal_lines"."debit_paise" = 0))
);
--> statement-breakpoint
CREATE TABLE "receipt_sequences" (
	"series" text NOT NULL,
	"fiscal_year" text NOT NULL,
	"next_value" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "receipt_sequences_series_fiscal_year_pk" PRIMARY KEY("series","fiscal_year")
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "scheme_id" uuid;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "fees_receipt_no" text;--> statement-breakpoint
ALTER TABLE "account_fd_terms" ADD CONSTRAINT "account_fd_terms_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_rd_terms" ADD CONSTRAINT "account_rd_terms_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_txn_id_transactions_id_fk" FOREIGN KEY ("txn_id") REFERENCES "public"."transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_gl_code_gl_heads_code_fk" FOREIGN KEY ("gl_code") REFERENCES "public"."gl_heads"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "journal_entries_date_idx" ON "journal_entries" USING btree ("business_date");--> statement-breakpoint
CREATE INDEX "journal_lines_entry_idx" ON "journal_lines" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "journal_lines_account_idx" ON "journal_lines" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "journal_lines_gl_idx" ON "journal_lines" USING btree ("gl_code");--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_scheme_id_deposit_schemes_id_fk" FOREIGN KEY ("scheme_id") REFERENCES "public"."deposit_schemes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Every journal entry must balance (debits = credits). Checked at commit, so all lines of an entry
-- can be inserted first.
CREATE OR REPLACE FUNCTION journal_entry_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE d bigint; c bigint;
BEGIN
  SELECT coalesce(sum(debit_paise), 0), coalesce(sum(credit_paise), 0) INTO d, c FROM journal_lines WHERE entry_id = NEW.entry_id;
  IF d <> c THEN
    RAISE EXCEPTION 'journal entry % does not balance (debits %, credits %)', NEW.entry_id, d, c
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_lines_balanced
  AFTER INSERT ON journal_lines DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION journal_entry_balanced();
--> statement-breakpoint
-- The ledger is append-only: a correction is a new (reversal) entry, never an edit.
CREATE OR REPLACE FUNCTION ledger_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% not allowed)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER journal_entries_no_update_delete
  BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION ledger_reject_change();
--> statement-breakpoint
CREATE TRIGGER journal_lines_no_update_delete
  BEFORE UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION ledger_reject_change();
--> statement-breakpoint
-- Transaction numbers for postings (TXN-200001…); demo data uses lower numbers.
CREATE SEQUENCE IF NOT EXISTS txn_no_seq START 200001;
