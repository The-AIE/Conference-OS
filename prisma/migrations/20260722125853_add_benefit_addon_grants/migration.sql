-- AlterTable
ALTER TABLE "SponsorBenefit" ADD COLUMN     "alsoGrantedByAddOnIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

