-- AlterTable (#972 review finding 2): store the UploadThing file key so
-- attachment removal / task cascade-delete can also delete the provider copy.
-- Additive, nullable — legacy rows stay NULL and are skipped by cleanup.
ALTER TABLE "ProjectTaskAttachment" ADD COLUMN "fileKey" TEXT;
