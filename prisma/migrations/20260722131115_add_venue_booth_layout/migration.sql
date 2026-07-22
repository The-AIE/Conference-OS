-- AlterTable
ALTER TABLE "BoothSpace" ADD COLUMN     "sourceVenueBoothId" TEXT;

-- CreateTable
CREATE TABLE "VenueBoothLayout" (
    "id" TEXT NOT NULL,
    "venueId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "floorPlanUrl" TEXT,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VenueBoothLayout_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VenueBooth" (
    "id" TEXT NOT NULL,
    "layoutId" TEXT NOT NULL,
    "boothNumber" TEXT NOT NULL,
    "sizeLabel" TEXT NOT NULL,
    "geometry" JSONB,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "VenueBooth_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VenueBoothLayout_venueId_idx" ON "VenueBoothLayout"("venueId");

-- CreateIndex
CREATE INDEX "VenueBooth_layoutId_idx" ON "VenueBooth"("layoutId");

-- CreateIndex
CREATE UNIQUE INDEX "VenueBooth_layoutId_boothNumber_key" ON "VenueBooth"("layoutId", "boothNumber");

-- AddForeignKey
ALTER TABLE "VenueBoothLayout" ADD CONSTRAINT "VenueBoothLayout_venueId_fkey" FOREIGN KEY ("venueId") REFERENCES "Venue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VenueBooth" ADD CONSTRAINT "VenueBooth_layoutId_fkey" FOREIGN KEY ("layoutId") REFERENCES "VenueBoothLayout"("id") ON DELETE CASCADE ON UPDATE CASCADE;

