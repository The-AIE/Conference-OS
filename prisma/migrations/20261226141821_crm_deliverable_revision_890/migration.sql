-- CreateEnum
CREATE TYPE "CrmDeliverableSubmissionKind" AS ENUM ('MATERIALS', 'SESSION', 'DEMO');

-- CreateTable
CREATE TABLE "CrmDeliverableRevision" (
    "id" TEXT NOT NULL,
    "deliverableId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventSponsorId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "kind" "CrmDeliverableSubmissionKind" NOT NULL,
    "payload" JSONB NOT NULL,
    "submittedBy" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmDeliverableRevision_revision" CHECK ("revision" >= 1),
    CONSTRAINT "CrmDeliverableRevision_submitter" CHECK ("submittedBy" ~ '[^[:space:]]'),
    CONSTRAINT "CrmDeliverableRevision_payload_shape" CHECK (
        jsonb_typeof("payload") = 'object'
        AND "payload" ? 'title'
        AND jsonb_typeof("payload"->'title') = 'string'
        AND char_length(btrim("payload"->>'title')) BETWEEN 1 AND 200
    ),
    -- Kind decides the allowed keys. Optional strings are bounded. URLs must be HTTPS.
    CONSTRAINT "CrmDeliverableRevision_payload_kind" CHECK (
        (
            "kind" = 'MATERIALS'
            AND ("payload" - ARRAY['title', 'url', 'notes', 'fileUrl']::text[]) = '{}'::jsonb
            AND (
                NOT ("payload" ? 'url')
                OR (
                    jsonb_typeof("payload"->'url') = 'string'
                    AND char_length("payload"->>'url') BETWEEN 1 AND 2000
                    AND "payload"->>'url' ~ '^https://'
                )
            )
            AND (
                NOT ("payload" ? 'fileUrl')
                OR (
                    jsonb_typeof("payload"->'fileUrl') = 'string'
                    AND char_length("payload"->>'fileUrl') BETWEEN 1 AND 2000
                    AND "payload"->>'fileUrl' ~ '^https://'
                )
            )
            AND (
                NOT ("payload" ? 'notes')
                OR (
                    jsonb_typeof("payload"->'notes') = 'string'
                    AND char_length("payload"->>'notes') BETWEEN 1 AND 2000
                )
            )
        )
        OR (
            "kind" = 'SESSION'
            AND ("payload" - ARRAY['title', 'abstract', 'speakerName', 'speakerEmail', 'speakerBio', 'durationMinutes']::text[]) = '{}'::jsonb
            AND (
                NOT ("payload" ? 'abstract')
                OR (
                    jsonb_typeof("payload"->'abstract') = 'string'
                    AND char_length("payload"->>'abstract') BETWEEN 1 AND 4000
                )
            )
            AND (
                NOT ("payload" ? 'speakerName')
                OR (
                    jsonb_typeof("payload"->'speakerName') = 'string'
                    AND char_length("payload"->>'speakerName') BETWEEN 1 AND 200
                )
            )
            AND (
                NOT ("payload" ? 'speakerEmail')
                OR (
                    jsonb_typeof("payload"->'speakerEmail') = 'string'
                    AND char_length("payload"->>'speakerEmail') BETWEEN 3 AND 320
                )
            )
            AND (
                NOT ("payload" ? 'speakerBio')
                OR (
                    jsonb_typeof("payload"->'speakerBio') = 'string'
                    AND char_length("payload"->>'speakerBio') BETWEEN 1 AND 4000
                )
            )
            AND (
                NOT ("payload" ? 'durationMinutes')
                OR (
                    jsonb_typeof("payload"->'durationMinutes') = 'number'
                    AND ("payload"->>'durationMinutes') ~ '^[0-9]+$'
                    AND ("payload"->>'durationMinutes')::integer BETWEEN 1 AND 480
                )
            )
        )
        OR (
            "kind" = 'DEMO'
            AND ("payload" - ARRAY['title', 'description', 'url', 'requirements', 'contactName', 'contactEmail']::text[]) = '{}'::jsonb
            AND (
                NOT ("payload" ? 'description')
                OR (
                    jsonb_typeof("payload"->'description') = 'string'
                    AND char_length("payload"->>'description') BETWEEN 1 AND 4000
                )
            )
            AND (
                NOT ("payload" ? 'url')
                OR (
                    jsonb_typeof("payload"->'url') = 'string'
                    AND char_length("payload"->>'url') BETWEEN 1 AND 2000
                    AND "payload"->>'url' ~ '^https://'
                )
            )
            AND (
                NOT ("payload" ? 'requirements')
                OR (
                    jsonb_typeof("payload"->'requirements') = 'string'
                    AND char_length("payload"->>'requirements') BETWEEN 1 AND 2000
                )
            )
            AND (
                NOT ("payload" ? 'contactName')
                OR (
                    jsonb_typeof("payload"->'contactName') = 'string'
                    AND char_length("payload"->>'contactName') BETWEEN 1 AND 200
                )
            )
            AND (
                NOT ("payload" ? 'contactEmail')
                OR (
                    jsonb_typeof("payload"->'contactEmail') = 'string'
                    AND char_length("payload"->>'contactEmail') BETWEEN 3 AND 320
                )
            )
        )
    ),
    CONSTRAINT "CrmDeliverableRevision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmDeliverableRevision_eventSponsorId_eventId_idx" ON "CrmDeliverableRevision"("eventSponsorId", "eventId");

-- CreateIndex
CREATE INDEX "CrmDeliverableRevision_eventId_idx" ON "CrmDeliverableRevision"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmDeliverableRevision_deliverableId_revision_key" ON "CrmDeliverableRevision"("deliverableId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "CrmDeliverable_id_eventId_key" ON "CrmDeliverable"("id", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmDeliverable_id_eventId_eventSponsorId_key" ON "CrmDeliverable"("id", "eventId", "eventSponsorId");

-- AddForeignKey
ALTER TABLE "CrmDeliverableRevision" ADD CONSTRAINT "CrmDeliverableRevision_deliverableId_eventId_eventSponsorI_fkey" FOREIGN KEY ("deliverableId", "eventId", "eventSponsorId") REFERENCES "CrmDeliverable"("id", "eventId", "eventSponsorId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CrmDeliverableRevision" ADD CONSTRAINT "CrmDeliverableRevision_eventSponsorId_eventId_fkey" FOREIGN KEY ("eventSponsorId", "eventId") REFERENCES "EventSponsor"("id", "eventId") ON DELETE CASCADE ON UPDATE RESTRICT;
