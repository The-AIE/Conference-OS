-- Align CrmContact.updatedAt with @default(now()) @updatedAt so environments
-- that applied 20260728021500 without a DB default (and those that applied
-- an intermediate revision WITH a default) converge without DROP DEFAULT.
ALTER TABLE "CrmContact" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
