-- Members are identified by an account number: "10" + the 4-digit member number (JSV-M-0412 → 100412).
-- Upstream frontend, Dec 2026. Loan numbers, staff numbers and deposit account numbers are unchanged.
UPDATE "members" SET "member_no" = '10' || lpad(substring("member_no" from 7), 4, '0') WHERE "member_no" ~ '^JSV-M-[0-9]+$';
