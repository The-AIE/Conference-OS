-- #20: Organization legal entity + statement descriptor fields.
--
-- Seller-of-record name (shown in checkout/terms/receipts) and optional Stripe
-- statement descriptor override. Both are organizer-filled at go-live; NULL
-- means "not configured yet" and the product keeps template placeholders /
-- platform defaults.
--
-- Purely additive — two NULLable columns on Organization. No existing table,
-- column, type, or constraint is touched.
--
-- Guarded (ADD COLUMN IF NOT EXISTS) to match house style for partially
-- reconciled migration histories.

ALTER TABLE "Organization"
  ADD COLUMN IF NOT EXISTS "legalEntityName" TEXT,
  ADD COLUMN IF NOT EXISTS "statementDescriptor" TEXT;
