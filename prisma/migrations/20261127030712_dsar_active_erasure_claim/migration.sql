/*
  Warnings:

  - A unique constraint covering the columns `[activeErasureKey]` on the table `DataSubjectRequest` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE "DataSubjectRequest" ADD COLUMN     "activeErasureKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "DataSubjectRequest_activeErasureKey_key" ON "DataSubjectRequest"("activeErasureKey");
