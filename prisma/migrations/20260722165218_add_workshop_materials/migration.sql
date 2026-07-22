-- CreateTable
CREATE TABLE "WorkshopMaterial" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "url" TEXT,
    "kind" TEXT,
    "isGated" BOOLEAN NOT NULL DEFAULT true,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkshopMaterial_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorkshopMaterial_sessionId_idx" ON "WorkshopMaterial"("sessionId");

-- AddForeignKey
ALTER TABLE "WorkshopMaterial" ADD CONSTRAINT "WorkshopMaterial_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

