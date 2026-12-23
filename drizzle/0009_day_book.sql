CREATE TABLE "day_books" (
	"id" uuid PRIMARY KEY NOT NULL,
	"business_date" date NOT NULL,
	"status" text NOT NULL,
	"opening_cash_paise" bigint NOT NULL,
	"cash_in_paise" bigint NOT NULL,
	"cash_out_paise" bigint NOT NULL,
	"expected_closing_paise" bigint NOT NULL,
	"counted_cash_paise" bigint,
	"difference_paise" bigint,
	"count_note" text,
	"counted_by_staff_id" uuid,
	"counted_at" timestamp with time zone,
	"approved_by_staff_id" uuid,
	"approved_at" timestamp with time zone,
	"approval_note" text,
	"reopened_by_staff_id" uuid,
	"reopened_at" timestamp with time zone,
	"reopen_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "day_books_businessDate_unique" UNIQUE("business_date"),
	CONSTRAINT "day_books_status_chk" CHECK ("day_books"."status" in ('open', 'counted', 'approved'))
);
--> statement-breakpoint
ALTER TABLE "day_books" ADD CONSTRAINT "day_books_counted_by_staff_id_staff_id_fk" FOREIGN KEY ("counted_by_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "day_books" ADD CONSTRAINT "day_books_approved_by_staff_id_staff_id_fk" FOREIGN KEY ("approved_by_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "day_books" ADD CONSTRAINT "day_books_reopened_by_staff_id_staff_id_fk" FOREIGN KEY ("reopened_by_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;