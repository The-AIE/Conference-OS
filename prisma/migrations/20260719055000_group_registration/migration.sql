-- Additive CI/future-environment migration for issue #135.
-- Production remains on the guarded db-push path documented in docs/DEPLOYMENT.md.

CREATE TYPE "GroupOrderStatus" AS ENUM ('PENDING', 'ACTIVE', 'CANCELLED', 'EXPIRED');
ALTER TYPE "RegistrationStatus" ADD VALUE 'GROUP_RESERVED';

CREATE TABLE "GroupOrder" (
  "id" TEXT NOT NULL, "requestKey" TEXT NOT NULL, "accessToken" TEXT NOT NULL,
  "eventId" TEXT NOT NULL, "ticketTypeId" TEXT NOT NULL, "ticketOrderId" TEXT,
  "purchaserFirstName" TEXT NOT NULL, "purchaserLastName" TEXT NOT NULL, "purchaserEmail" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL, "unitPriceCents" INTEGER NOT NULL, "amountCents" INTEGER NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'usd', "paymentMethod" "TicketPaymentMethod" NOT NULL,
  "paymentStatus" "TicketPaymentStatus" NOT NULL DEFAULT 'PENDING',
  "status" "GroupOrderStatus" NOT NULL DEFAULT 'PENDING', "discountCodeId" TEXT,
  "stripeCheckoutSessionId" TEXT, "stripePaymentId" TEXT, "claimExpiresAt" TIMESTAMP(3) NOT NULL,
  "paidAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL, CONSTRAINT "GroupOrder_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "GroupSeat" (
  "id" TEXT NOT NULL, "groupOrderId" TEXT NOT NULL, "claimToken" TEXT NOT NULL,
  "registrationId" TEXT, "inviteEmail" TEXT, "claimedAt" TIMESTAMP(3), "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GroupSeat_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GroupOrder_requestKey_key" ON "GroupOrder"("requestKey");
CREATE UNIQUE INDEX "GroupOrder_accessToken_key" ON "GroupOrder"("accessToken");
CREATE UNIQUE INDEX "GroupOrder_ticketOrderId_key" ON "GroupOrder"("ticketOrderId");
CREATE UNIQUE INDEX "GroupOrder_stripeCheckoutSessionId_key" ON "GroupOrder"("stripeCheckoutSessionId");
CREATE INDEX "GroupOrder_eventId_status_claimExpiresAt_idx" ON "GroupOrder"("eventId", "status", "claimExpiresAt");
CREATE INDEX "GroupOrder_ticketTypeId_paymentStatus_idx" ON "GroupOrder"("ticketTypeId", "paymentStatus");
CREATE UNIQUE INDEX "GroupSeat_claimToken_key" ON "GroupSeat"("claimToken");
CREATE UNIQUE INDEX "GroupSeat_registrationId_key" ON "GroupSeat"("registrationId");
CREATE INDEX "GroupSeat_groupOrderId_claimedAt_revokedAt_idx" ON "GroupSeat"("groupOrderId", "claimedAt", "revokedAt");

ALTER TABLE "GroupOrder" ADD CONSTRAINT "GroupOrder_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GroupOrder" ADD CONSTRAINT "GroupOrder_ticketTypeId_fkey" FOREIGN KEY ("ticketTypeId") REFERENCES "TicketType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "GroupOrder" ADD CONSTRAINT "GroupOrder_ticketOrderId_fkey" FOREIGN KEY ("ticketOrderId") REFERENCES "TicketOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "GroupOrder" ADD CONSTRAINT "GroupOrder_discountCodeId_fkey" FOREIGN KEY ("discountCodeId") REFERENCES "DiscountCode"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "GroupSeat" ADD CONSTRAINT "GroupSeat_groupOrderId_fkey" FOREIGN KEY ("groupOrderId") REFERENCES "GroupOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GroupSeat" ADD CONSTRAINT "GroupSeat_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "Registration"("id") ON DELETE SET NULL ON UPDATE CASCADE;
