-- Additive CI/future-environment migration for issue #134.
-- Production remains on the guarded db-push path documented in DEPLOYMENT.md;
-- do not run prisma migrate deploy there until issue #89 is resolved.

CREATE TYPE "TicketPaymentMethod" AS ENUM ('INVOICE', 'STRIPE');
CREATE TYPE "TicketPaymentStatus" AS ENUM ('PENDING', 'PAID', 'CANCELLED', 'EXPIRED');
CREATE TYPE "TicketInvoiceStatus" AS ENUM ('OUTSTANDING', 'PAID', 'VOID');

ALTER TABLE "Registration" ADD COLUMN "ticketOrderId" TEXT;

CREATE TABLE "TicketOrder" (
  "id" TEXT NOT NULL,
  "requestKey" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "purchaserFirstName" TEXT NOT NULL,
  "purchaserLastName" TEXT NOT NULL,
  "purchaserEmail" TEXT NOT NULL,
  "billingCompany" TEXT NOT NULL,
  "billingContactName" TEXT NOT NULL,
  "billingEmail" TEXT NOT NULL,
  "billingAddress" TEXT NOT NULL,
  "purchaseOrderNumber" TEXT,
  "taxId" TEXT,
  "amountCents" INTEGER NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'usd',
  "paymentMethod" "TicketPaymentMethod" NOT NULL DEFAULT 'INVOICE',
  "paymentStatus" "TicketPaymentStatus" NOT NULL DEFAULT 'PENDING',
  "dueAt" TIMESTAMP(3) NOT NULL,
  "paidAt" TIMESTAMP(3),
  "stripeInvoiceId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TicketOrder_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TicketInvoice" (
  "id" TEXT NOT NULL,
  "ticketOrderId" TEXT NOT NULL,
  "number" TEXT NOT NULL,
  "accessToken" TEXT NOT NULL,
  "status" "TicketInvoiceStatus" NOT NULL DEFAULT 'OUTSTANDING',
  "amountCents" INTEGER NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'usd',
  "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "dueAt" TIMESTAMP(3) NOT NULL,
  "paidAt" TIMESTAMP(3),
  "voidedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TicketInvoice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TicketOrder_requestKey_key" ON "TicketOrder"("requestKey");
CREATE INDEX "TicketOrder_eventId_paymentStatus_dueAt_idx" ON "TicketOrder"("eventId", "paymentStatus", "dueAt");
CREATE INDEX "TicketOrder_stripeInvoiceId_idx" ON "TicketOrder"("stripeInvoiceId");
CREATE UNIQUE INDEX "TicketInvoice_ticketOrderId_key" ON "TicketInvoice"("ticketOrderId");
CREATE UNIQUE INDEX "TicketInvoice_number_key" ON "TicketInvoice"("number");
CREATE UNIQUE INDEX "TicketInvoice_accessToken_key" ON "TicketInvoice"("accessToken");
CREATE INDEX "TicketInvoice_status_dueAt_idx" ON "TicketInvoice"("status", "dueAt");
CREATE INDEX "Registration_ticketOrderId_idx" ON "Registration"("ticketOrderId");

ALTER TABLE "Registration" ADD CONSTRAINT "Registration_ticketOrderId_fkey"
  FOREIGN KEY ("ticketOrderId") REFERENCES "TicketOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TicketOrder" ADD CONSTRAINT "TicketOrder_eventId_fkey"
  FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TicketInvoice" ADD CONSTRAINT "TicketInvoice_ticketOrderId_fkey"
  FOREIGN KEY ("ticketOrderId") REFERENCES "TicketOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
