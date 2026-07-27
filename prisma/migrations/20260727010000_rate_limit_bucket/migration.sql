-- #688: durable shared rate-limit counters for multi-instance serverless.
-- Additive CREATE TABLE only; operational state, safe to prune by resetAt.

CREATE TABLE "RateLimitBucket" (
    "id" VARCHAR(256) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "resetAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RateLimitBucket_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RateLimitBucket_resetAt_idx" ON "RateLimitBucket"("resetAt");
