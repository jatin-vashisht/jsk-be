ALTER TABLE "transactions" ADD COLUMN "countersigned_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "countersigned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "status_reason" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_countersigned_by_staff_id_staff_id_fk" FOREIGN KEY ("countersigned_by_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "txn_receipt_idx" ON "transactions" USING btree ("receipt_no");--> statement-breakpoint
CREATE INDEX "txn_status_idx" ON "transactions" USING btree ("status");--> statement-breakpoint
CREATE INDEX "txn_reversal_of_idx" ON "transactions" USING btree ("reversal_of_txn_id");