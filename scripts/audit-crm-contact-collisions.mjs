#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1313 Step B + D: one-time contact-spine audit.
 *
 *   1. Rewrite legacy PARTNER self-links (`subjectId = contactId`) to
 *      `${contactId}:${eventId}` when eventId is present.
 *   2. Scan CrmContactLink rows created since 2026-07-28 for name mismatches
 *      against their linked CrmContact and upsert CrmContactCollision rows
 *      with source "historical_audit".
 *
 * Usage:
 *   node scripts/audit-crm-contact-collisions.mjs --dry-run
 *   node scripts/audit-crm-contact-collisions.mjs --apply
 */

import { createPrismaClient } from "./lib/prisma-client.mjs";
import {
  crmCollisionSourceFingerprint,
  crmNameCollision,
} from "./lib/crm-name-collision.mjs";

const prisma = createPrismaClient();
const AUDIT_SINCE = new Date("2026-07-28T00:00:00.000Z");

function parseArgs(argv) {
  const apply = argv.includes("--apply");
  return { dryRun: !apply, apply };
}

function namesFromSubject(kind, subject) {
  if (!subject) return { firstName: null, lastName: null };
  if (kind === "REGISTRATION" || kind === "SPEAKER") {
    return {
      firstName: subject.firstName ?? null,
      lastName: subject.lastName ?? null,
    };
  }
  const raw =
    kind === "VOLUNTEER"
      ? subject.name
      : subject.contactName;
  const parts = String(raw ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: null, lastName: null };
  if (parts.length === 1) return { firstName: parts[0], lastName: null };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}

async function loadSubject(kind, subjectId) {
  switch (kind) {
    case "REGISTRATION":
      return prisma.registration.findUnique({
        where: { id: subjectId },
        select: { firstName: true, lastName: true, email: true },
      });
    case "SPEAKER":
      return prisma.cfpSubmission.findUnique({
        where: { id: subjectId },
        select: { firstName: true, lastName: true, email: true },
      });
    case "SPONSOR_CONTACT":
      return prisma.sponsor.findUnique({
        where: { id: subjectId },
        select: { contactName: true, contactEmail: true },
      });
    case "VENDOR":
      return prisma.vendor.findUnique({
        where: { id: subjectId },
        select: { contactName: true, contactEmail: true },
      });
    case "VOLUNTEER":
      return prisma.volunteerSignup.findUnique({
        where: { id: subjectId },
        select: { name: true, email: true },
      });
    default:
      return null;
  }
}

async function rewriteLegacyPartnerLinks(dryRun, stats) {
  const legacy = await prisma.crmContactLink.findMany({
    where: { subjectKind: "PARTNER" },
    select: {
      id: true,
      contactId: true,
      subjectId: true,
      eventId: true,
    },
  });
  const oldPattern = legacy.filter((row) => row.subjectId === row.contactId);
  stats.legacyPartnerLinks = oldPattern.length;
  for (const row of oldPattern) {
    if (!row.eventId) {
      stats.legacyPartnerMissingEvent++;
      continue;
    }
    const nextSubjectId = `${row.contactId}:${row.eventId}`;
    if (dryRun) {
      stats.wouldRewritePartner++;
      continue;
    }
    try {
      await prisma.crmContactLink.update({
        where: { id: row.id },
        data: { subjectId: nextSubjectId },
      });
      stats.rewrotePartner++;
    } catch (err) {
      stats.failed++;
      console.error(
        `PARTNER rewrite failed ${row.id}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
}

async function auditHistoricalNameMismatches(orgId, dryRun, stats) {
  const links = await prisma.crmContactLink.findMany({
    where: {
      createdAt: { gte: AUDIT_SINCE },
      subjectKind: { not: "PARTNER" },
    },
    select: {
      id: true,
      contactId: true,
      eventId: true,
      subjectKind: true,
      subjectId: true,
      contact: {
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
        },
      },
    },
  });
  stats.linksScanned = links.length;

  for (const link of links) {
    try {
      const subject = await loadSubject(link.subjectKind, link.subjectId);
      const incoming = namesFromSubject(link.subjectKind, subject);
      if (
        !crmNameCollision(
          {
            firstName: link.contact.firstName,
            lastName: link.contact.lastName,
          },
          incoming,
        )
      ) {
        continue;
      }
      stats.historicalMismatches++;
      const fingerprint = crmCollisionSourceFingerprint({
        source: "historical_audit",
        subjectKind: link.subjectKind,
        subjectId: link.subjectId,
      });
      if (dryRun) {
        stats.wouldWriteHistorical++;
        continue;
      }
      await prisma.crmContactCollision.upsert({
        where: {
          organizationId_sourceFingerprint: {
            organizationId: orgId,
            sourceFingerprint: fingerprint,
          },
        },
        create: {
          organizationId: orgId,
          contactId: link.contactId,
          source: "historical_audit",
          sourceLabel: link.id,
          sourceFingerprint: fingerprint,
          incomingEmail: link.contact.email,
          incomingFirstName: incoming.firstName,
          incomingLastName: incoming.lastName,
          incomingSubjectKind: link.subjectKind,
          incomingSubjectId: link.subjectId,
          incomingEventId: link.eventId,
          existingFirstName: link.contact.firstName,
          existingLastName: link.contact.lastName,
        },
        update: {
          incomingFirstName: incoming.firstName,
          incomingLastName: incoming.lastName,
          existingFirstName: link.contact.firstName,
          existingLastName: link.contact.lastName,
        },
      });
      stats.wroteHistorical++;
    } catch (err) {
      stats.failed++;
      console.error(
        `historical audit failed ${link.subjectKind}/${link.subjectId}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
}

async function main() {
  const { dryRun } = parseArgs(process.argv.slice(2));
  console.log(
    dryRun
      ? "CRM collision audit — DRY RUN (pass --apply to write)"
      : "CRM collision audit — APPLY",
  );

  const org = await prisma.organization.findFirst({
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true },
  });
  if (!org) {
    console.error("No Organization row — aborting.");
    process.exit(1);
  }
  console.log(`Organization: ${org.name} (${org.id})`);

  const stats = {
    legacyPartnerLinks: 0,
    legacyPartnerMissingEvent: 0,
    wouldRewritePartner: 0,
    rewrotePartner: 0,
    linksScanned: 0,
    historicalMismatches: 0,
    wouldWriteHistorical: 0,
    wroteHistorical: 0,
    failed: 0,
  };

  await rewriteLegacyPartnerLinks(dryRun, stats);
  await auditHistoricalNameMismatches(org.id, dryRun, stats);

  console.log("\nSummary:");
  console.log(JSON.stringify({ dryRun, ...stats }, null, 2));
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
