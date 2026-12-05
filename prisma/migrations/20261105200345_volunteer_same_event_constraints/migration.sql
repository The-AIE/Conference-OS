-- CreateIndex
CREATE UNIQUE INDEX "VolunteerProfile_id_eventId_key" ON "VolunteerProfile"("id", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "VolunteerWaiverVersion_id_eventId_key" ON "VolunteerWaiverVersion"("id", "eventId");

-- AddForeignKey
ALTER TABLE "VolunteerProgram" ADD CONSTRAINT "VolunteerProgram_currentWaiverVersionId_eventId_fkey" FOREIGN KEY ("currentWaiverVersionId", "eventId") REFERENCES "VolunteerWaiverVersion"("id", "eventId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VolunteerWaiverAcceptance" ADD CONSTRAINT "VolunteerWaiverAcceptance_profileId_eventId_fkey" FOREIGN KEY ("profileId", "eventId") REFERENCES "VolunteerProfile"("id", "eventId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VolunteerWaiverAcceptance" ADD CONSTRAINT "VolunteerWaiverAcceptance_waiverVersionId_eventId_fkey" FOREIGN KEY ("waiverVersionId", "eventId") REFERENCES "VolunteerWaiverVersion"("id", "eventId") ON DELETE RESTRICT ON UPDATE CASCADE;
