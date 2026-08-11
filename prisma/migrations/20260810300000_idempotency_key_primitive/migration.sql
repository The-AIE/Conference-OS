-- F-4 §3: shared idempotency-key claim ledger.
--
-- Additive only: one new table + enum + indexes. No changes to existing
-- tables, columns, or constraints. Generalized from SlackDelivery /
-- DiscordDelivery's event-scoped unique claim; domain adoption is later.

-- CreateEnum
DO $$
BEGIN
    CREATE TYPE "IdempotencyClaimStatus" AS ENUM ('CLAIMED', 'COMPLETED', 'FAILED');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "IdempotencyClaim" (
    "id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "status" "IdempotencyClaimStatus" NOT NULL DEFAULT 'CLAIMED',
    "result" JSONB,
    "lastError" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdempotencyClaim_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "IdempotencyClaim_scope_idempotencyKey_key"
    ON "IdempotencyClaim"("scope", "idempotencyKey");

CREATE INDEX IF NOT EXISTS "IdempotencyClaim_createdAt_idx"
    ON "IdempotencyClaim"("createdAt");

CREATE INDEX IF NOT EXISTS "IdempotencyClaim_status_createdAt_idx"
    ON "IdempotencyClaim"("status", "createdAt");
