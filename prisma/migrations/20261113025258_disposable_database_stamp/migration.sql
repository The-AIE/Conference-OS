-- CreateTable
CREATE TABLE "DisposableDatabaseStamp" (
    "id" TEXT NOT NULL DEFAULT 'stamp',
    "target" TEXT NOT NULL,
    "stampedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DisposableDatabaseStamp_pkey" PRIMARY KEY ("id")
);
