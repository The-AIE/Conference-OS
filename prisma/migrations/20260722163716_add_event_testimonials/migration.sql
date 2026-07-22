-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "reviewIcon" TEXT DEFAULT 'star';

-- CreateTable
CREATE TABLE "EventTestimonial" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "authorRole" TEXT,
    "authorTitle" TEXT,
    "avatarUrl" TEXT,
    "quote" TEXT NOT NULL,
    "rating" INTEGER,
    "mediaUrl" TEXT,
    "mediaType" TEXT,
    "isHighlighted" BOOLEAN NOT NULL DEFAULT false,
    "status" "ReviewStatus" NOT NULL DEFAULT 'APPROVED',
    "source" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventTestimonial_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EventTestimonial_eventId_idx" ON "EventTestimonial"("eventId");

-- CreateIndex
CREATE INDEX "EventTestimonial_isHighlighted_idx" ON "EventTestimonial"("isHighlighted");

-- AddForeignKey
ALTER TABLE "EventTestimonial" ADD CONSTRAINT "EventTestimonial_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

