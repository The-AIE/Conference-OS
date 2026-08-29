-- #1584 durable refund reconciliation. Additive only: two new enums + one
-- new table + one index. No existing table, column, type, or constraint is
-- touched. subjectId is intentionally not a foreign key -- it can point to
-- either a Registration or a GroupOrder row (same polymorphic-subject
-- pattern DomainEvent already uses), and neither of those tables is
-- modified by this migration.

-- CreateEnum
CREATE TYPE "PendingRefundSubject" AS ENUM ('REGISTRATION', 'GROUP_ORDER');

-- CreateEnum
CREATE TYPE "PendingRefundStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "PendingRefund" (
    "id" TEXT NOT NULL,
    "stripeRefundId" TEXT NOT NULL,
    "paymentIntentId" TEXT NOT NULL,
    "subjectKind" "PendingRefundSubject" NOT NULL,
    "subjectId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "status" "PendingRefundStatus" NOT NULL DEFAULT 'PENDING',
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "PendingRefund_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PendingRefund_stripeRefundId_key" ON "PendingRefund"("stripeRefundId");

-- CreateIndex
CREATE INDEX "PendingRefund_status_createdAt_idx" ON "PendingRefund"("status", "createdAt");
