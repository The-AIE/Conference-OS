-- AlterTable
ALTER TABLE "Venue" ADD COLUMN     "floorPlanUrls" TEXT[] DEFAULT ARRAY[]::TEXT[];
