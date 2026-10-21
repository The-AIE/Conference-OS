-- CreateEnum
CREATE TYPE "SiteAnnouncementPreset" AS ENUM ('ORANGE', 'BLUE', 'NAVY', 'LIGHT', 'GREEN', 'CUSTOM');

-- CreateEnum
CREATE TYPE "SiteAnnouncementAlign" AS ENUM ('CENTER', 'LEFT');

-- CreateTable
CREATE TABLE "SiteAnnouncement" (
    "id" TEXT NOT NULL DEFAULT 'site',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "headline" TEXT,
    "message" TEXT,
    "detail" TEXT,
    "linkLabel" TEXT,
    "linkHref" TEXT,
    "preset" "SiteAnnouncementPreset" NOT NULL DEFAULT 'ORANGE',
    "backgroundColor" TEXT,
    "textColor" TEXT,
    "align" "SiteAnnouncementAlign" NOT NULL DEFAULT 'CENTER',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SiteAnnouncement_pkey" PRIMARY KEY ("id")
);
