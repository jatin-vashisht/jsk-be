ALTER TABLE "loan_allocations" ADD COLUMN "late_fee_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "late_fee_bp" integer DEFAULT 25 NOT NULL;--> statement-breakpoint
ALTER TABLE "society_settings" ADD COLUMN "late_fee_grace_days" integer DEFAULT 15 NOT NULL;--> statement-breakpoint
-- Society rule (Dec 2026): a one-off late fee replaces penal interest; every loan scheme is 1.5 % a month.
-- Ledger lines can't change (append-only), so past penal income stays under its own head, renamed for clarity.
INSERT INTO "gl_heads" ("code", "name", "type", "sort_order")
SELECT 'LATE_FEE_INCOME', 'Late fees', 'income', "sort_order" FROM "gl_heads" WHERE "code" = 'PENAL_INCOME'
ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
UPDATE "gl_heads" SET "name" = 'Penal interest (before the late-fee rule)' WHERE "code" = 'PENAL_INCOME';--> statement-breakpoint
UPDATE "loan_allocations" SET "late_fee_paise" = "penal_paise" WHERE "penal_paise" <> 0;--> statement-breakpoint
UPDATE "loan_schemes" SET "rate_bp" = 1800;
