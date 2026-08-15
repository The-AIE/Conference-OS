#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #876 Email-match backfill: Registration / CfpSubmission / Sponsor contacts /
 * Vendor / VolunteerSignup → CrmContact + CrmContactLink.
 *
 * Post-DDL only — never runs inside schema push.
 *
 * Usage:
 *   node scripts/backfill-crm-contacts.mjs --dry-run
 *   node scripts/backfill-crm-contacts.mjs --apply
 *
 * Collision rule: same email, materially different names → flag, never merge.
 */

import { createPrismaClient } from "./lib/prisma-client.mjs";
import {
  crmCollisionSourceFingerprint,
  crmNameCollision,
} from "./lib/crm-name-collision.mjs";

const prisma = createPrismaClient();

function normalizeEmail(raw) {
  if (raw == null) return null;
  const email = String(raw).trim().toLowerCase();
  if (!email || !email.includes("@")) return null;
  return email.slice(0, 320);
}

function parseArgs(argv) {
  const dryRun = argv.includes("--dry-run") || !argv.includes("--apply");
  const apply = argv.includes("--apply");
  return { dryRun: apply ? false : dryRun, apply };
}

async function persistCollision(orgId, collision, dryRun) {
  if (dryRun) return;
  await prisma.crmContactCollision.upsert({
    where: {
      organizationId_sourceFingerprint: {
        organizationId: orgId,
        sourceFingerprint: crmCollisionSourceFingerprint({
          source: "backfill",
          subjectKind: collision.subjectKind,
          subjectId: collision.subjectId,
        }),
      },
    },
    create: {
      organizationId: orgId,
      contactId: collision.existingId,
      source: "backfill",
      sourceLabel: collision.source,
      sourceFingerprint: crmCollisionSourceFingerprint({
        source: "backfill",
        subjectKind: collision.subjectKind,
        subjectId: collision.subjectId,
      }),
      incomingEmail: collision.email,
      incomingFirstName: collision.incomingFirstName ?? null,
      incomingLastName: collision.incomingLastName ?? null,
      incomingPhone: collision.incomingPhone ?? null,
      incomingCompanyName: collision.incomingCompanyName ?? null,
      incomingSubjectKind: collision.subjectKind,
      incomingSubjectId: collision.subjectId,
      incomingEventId: collision.eventId ?? null,
      existingFirstName: collision.existingFirstName ?? null,
      existingLastName: collision.existingLastName ?? null,
    },
    update: {
      contactId: collision.existingId,
      incomingEmail: collision.email,
      incomingFirstName: collision.incomingFirstName ?? null,
      incomingLastName: collision.incomingLastName ?? null,
      incomingPhone: collision.incomingPhone ?? null,
      incomingCompanyName: collision.incomingCompanyName ?? null,
      incomingEventId: collision.eventId ?? null,
      existingFirstName: collision.existingFirstName ?? null,
      existingLastName: collision.existingLastName ?? null,
    },
  });
}

async function ensureContact(orgId, person, stats, dryRun) {
  const email = normalizeEmail(person.email);
  if (!email) {
    stats.skippedNoEmail++;
    return null;
  }

  const existing = await prisma.crmContact.findUnique({
    where: {
      organizationId_email: { organizationId: orgId, email },
    },
  });

  if (existing) {
    if (
      crmNameCollision(existing, {
        firstName: person.firstName,
        lastName: person.lastName,
      })
    ) {
      const collision = {
        email,
        existingId: existing.id,
        existingName: `${existing.firstName ?? ""} ${existing.lastName ?? ""}`.trim(),
        incomingName: `${person.firstName ?? ""} ${person.lastName ?? ""}`.trim(),
        source: person.source,
        subjectKind: person.subjectKind,
        subjectId: person.subjectId,
        existingFirstName: existing.firstName,
        existingLastName: existing.lastName,
        incomingFirstName: person.firstName,
        incomingLastName: person.lastName,
        incomingPhone: person.phone ?? null,
        incomingCompanyName: person.companyName ?? null,
        eventId: person.eventId ?? null,
      };
      stats.collisions.push(collision);
      await persistCollision(orgId, collision, dryRun);
      // Still link — email is the identity key; name is review-only.
      return existing.id;
    }
    stats.existing++;
    return existing.id;
  }

  if (dryRun) {
    stats.wouldCreate++;
    return `dry-${email}`;
  }

  const created = await prisma.crmContact.upsert({
    where: {
      organizationId_email: { organizationId: orgId, email },
    },
    create: {
      organizationId: orgId,
      email,
      firstName: person.firstName ?? null,
      lastName: person.lastName ?? null,
      companyName: person.companyName ?? null,
      phone: person.phone ?? null,
      source: "backfill",
      isProspect: false,
    },
    update: {},
    select: { id: true },
  });
  stats.created++;
  return created.id;
}

async function ensureLink(contactId, person, stats, dryRun) {
  if (!contactId || String(contactId).startsWith("dry-")) {
    if (dryRun) stats.wouldLink++;
    return;
  }
  const existing = await prisma.crmContactLink.findUnique({
    where: {
      contactId_subjectKind_subjectId: {
        contactId,
        subjectKind: person.subjectKind,
        subjectId: person.subjectId,
      },
    },
  });
  if (existing) {
    stats.linksExisting++;
    return;
  }
  if (dryRun) {
    stats.wouldLink++;
    return;
  }
  await prisma.crmContactLink.create({
    data: {
      contactId,
      eventId: person.eventId ?? null,
      subjectKind: person.subjectKind,
      subjectId: person.subjectId,
    },
  });
  stats.linksCreated++;
}

async function main() {
  const { dryRun } = parseArgs(process.argv.slice(2));
  console.log(
    dryRun
      ? "CRM contact backfill — DRY RUN (pass --apply to write)"
      : "CRM contact backfill — APPLY",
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
    created: 0,
    existing: 0,
    wouldCreate: 0,
    wouldLink: 0,
    linksCreated: 0,
    linksExisting: 0,
    skippedNoEmail: 0,
    collisions: [],
    failed: 0,
  };

  const people = [];

  const registrations = await prisma.registration.findMany({
    select: {
      id: true,
      eventId: true,
      email: true,
      firstName: true,
      lastName: true,
      organization: true,
      phone: true,
    },
  });
  for (const r of registrations) {
    people.push({
      email: r.email,
      firstName: r.firstName,
      lastName: r.lastName,
      companyName: r.organization,
      phone: r.phone,
      eventId: r.eventId,
      subjectKind: "REGISTRATION",
      subjectId: r.id,
      source: "registration",
    });
  }

  const speakers = await prisma.cfpSubmission.findMany({
    select: {
      id: true,
      eventId: true,
      email: true,
      firstName: true,
      lastName: true,
      organization: true,
    },
  });
  for (const s of speakers) {
    people.push({
      email: s.email,
      firstName: s.firstName,
      lastName: s.lastName,
      companyName: s.organization,
      eventId: s.eventId,
      subjectKind: "SPEAKER",
      subjectId: s.id,
      source: "cfp",
    });
  }

  const sponsors = await prisma.sponsor.findMany({
    select: {
      id: true,
      contactEmail: true,
      contactName: true,
      companyName: true,
      contactPhone: true,
      events: { select: { eventId: true }, take: 1 },
    },
  });
  for (const s of sponsors) {
    const nameParts = (s.contactName ?? "").trim().split(/\s+/);
    people.push({
      email: s.contactEmail,
      firstName: nameParts[0] || null,
      lastName: nameParts.slice(1).join(" ") || null,
      companyName: s.companyName,
      phone: s.contactPhone,
      eventId: s.events[0]?.eventId ?? null,
      subjectKind: "SPONSOR_CONTACT",
      subjectId: s.id,
      source: "sponsor",
    });
  }

  const vendors = await prisma.vendor.findMany({
    select: {
      id: true,
      eventId: true,
      contactEmail: true,
      contactName: true,
      name: true,
      contactPhone: true,
    },
  });
  for (const v of vendors) {
    const nameParts = (v.contactName ?? "").trim().split(/\s+/);
    people.push({
      email: v.contactEmail,
      firstName: nameParts[0] || null,
      lastName: nameParts.slice(1).join(" ") || null,
      companyName: v.name,
      phone: v.contactPhone,
      eventId: v.eventId,
      subjectKind: "VENDOR",
      subjectId: v.id,
      source: "vendor",
    });
  }

  const volunteers = await prisma.volunteerSignup.findMany({
    select: {
      id: true,
      eventId: true,
      email: true,
      name: true,
      phone: true,
    },
  });
  for (const v of volunteers) {
    const nameParts = (v.name ?? "").trim().split(/\s+/);
    people.push({
      email: v.email,
      firstName: nameParts[0] || null,
      lastName: nameParts.slice(1).join(" ") || null,
      phone: v.phone,
      eventId: v.eventId,
      subjectKind: "VOLUNTEER",
      subjectId: v.id,
      source: "volunteer",
    });
  }

  console.log(`Subjects to process: ${people.length}`);

  for (const person of people) {
    try {
      const contactId = await ensureContact(org.id, person, stats, dryRun);
      if (contactId) {
        await ensureLink(contactId, person, stats, dryRun);
      }
    } catch (err) {
      stats.failed++;
      console.error(
        `row failed (${person.subjectKind}/${person.subjectId}):`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  console.log("\nSummary:");
  console.log(JSON.stringify({
    dryRun,
    created: stats.created,
    existing: stats.existing,
    wouldCreate: stats.wouldCreate,
    wouldLink: stats.wouldLink,
    linksCreated: stats.linksCreated,
    linksExisting: stats.linksExisting,
    skippedNoEmail: stats.skippedNoEmail,
    collisionCount: stats.collisions.length,
    failed: stats.failed,
  }, null, 2));

  if (stats.collisions.length > 0) {
    console.log("\nCollisions (manual review — not auto-merged):");
    for (const c of stats.collisions.slice(0, 50)) {
      console.log(
        `  ${c.email}: existing="${c.existingName}" incoming="${c.incomingName}" (${c.source} ${c.subjectKind}/${c.subjectId})`,
      );
    }
    if (stats.collisions.length > 50) {
      console.log(`  … and ${stats.collisions.length - 50} more`);
    }
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
