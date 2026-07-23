-- CreateTable
CREATE TABLE "DirectoryConnectToken" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "DirectoryConnectToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DirectoryConnection" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "fromRegistrationId" TEXT NOT NULL,
    "toRegistrationId" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'qr',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DirectoryConnection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DirectoryConnectToken_token_key" ON "DirectoryConnectToken"("token");

-- CreateIndex
CREATE INDEX "DirectoryConnectToken_registrationId_active_idx" ON "DirectoryConnectToken"("registrationId", "active");

-- CreateIndex
CREATE INDEX "DirectoryConnectToken_eventId_token_idx" ON "DirectoryConnectToken"("eventId", "token");

-- CreateIndex
CREATE INDEX "DirectoryConnectToken_eventId_active_idx" ON "DirectoryConnectToken"("eventId", "active");

-- CreateIndex
CREATE INDEX "DirectoryConnection_eventId_toRegistrationId_idx" ON "DirectoryConnection"("eventId", "toRegistrationId");

-- CreateIndex
CREATE INDEX "DirectoryConnection_eventId_fromRegistrationId_idx" ON "DirectoryConnection"("eventId", "fromRegistrationId");

-- CreateIndex
CREATE INDEX "DirectoryConnection_fromRegistrationId_toRegistrationId_idx" ON "DirectoryConnection"("fromRegistrationId", "toRegistrationId");

-- CreateIndex
CREATE UNIQUE INDEX "DirectoryConnection_eventId_fromRegistrationId_toRegistrati_key" ON "DirectoryConnection"("eventId", "fromRegistrationId", "toRegistrationId");

-- AddForeignKey
ALTER TABLE "DirectoryConnectToken" ADD CONSTRAINT "DirectoryConnectToken_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DirectoryConnectToken" ADD CONSTRAINT "DirectoryConnectToken_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "Registration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DirectoryConnection" ADD CONSTRAINT "DirectoryConnection_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DirectoryConnection" ADD CONSTRAINT "DirectoryConnection_fromRegistrationId_fkey" FOREIGN KEY ("fromRegistrationId") REFERENCES "Registration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DirectoryConnection" ADD CONSTRAINT "DirectoryConnection_toRegistrationId_fkey" FOREIGN KEY ("toRegistrationId") REFERENCES "Registration"("id") ON DELETE CASCADE ON UPDATE CASCADE;
