/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1221 Idempotent backfill: copy each Sponsor / AffiliateOrganization
 * embedded contact into OrgPartnerContact as that parent's primary row.
 *
 * Why a separate script (not migration SQL):
 *   `scripts/migration-lint.mjs` / schema-diff-guard classify INSERT/UPDATE
 *   as destructive. The committed migration is schema-only (CREATE TYPE /
 *   CREATE TABLE / indexes / FKs). Existing single-contact readers dual-read
 *   (prefer the new primary, fall back to embedded columns) so they stay
 *   correct before this script runs — matching the spec-gate zero-contacts
 *   "org created before backfill" edge case.
 *
 * Usage:
 *   npx tsx scripts/backfill-org-partner-contacts.ts
 *   npx tsx scripts/backfill-org-partner-contacts.ts --apply
 *
 * Dry-run is the default. Re-runs skip parents that already have a contact.
 */

import { createPrismaClient } from "@/lib/prisma-factory";
import {
  planOrgPartnerContactBackfill,
  type BackfillContactPlan,
} from "@/lib/org-partner-contacts-core";

export function parseBackfillArgs(argv: string[]): {
  apply: boolean;
  dryRun: boolean;
} {
  const apply = argv.includes("--apply");
  return { apply, dryRun: !apply };
}

type BackfillSourceDb = {
  sponsor: {
    findMany: (args: {
      select: {
        id: true;
        companyName: true;
        contactName: true;
        contactEmail: true;
        _count: { select: { contacts: true } };
      };
    }) => Promise<
      Array<{
        id: string;
        companyName: string;
        contactName: string;
        contactEmail: string;
        _count: { contacts: number };
      }>
    >;
  };
  affiliateOrganization: {
    findMany: (args: {
      select: {
        id: true;
        name: true;
        contactName: true;
        contactEmail: true;
        _count: { select: { contacts: true } };
      };
    }) => Promise<
      Array<{
        id: string;
        name: string;
        contactName: string | null;
        contactEmail: string | null;
        _count: { contacts: number };
      }>
    >;
  };
};

export async function collectBackfillSources(db: BackfillSourceDb): Promise<{
  sponsors: Array<{
    id: string;
    companyName: string;
    contactName: string | null;
    contactEmail: string | null;
    existingContactCount: number;
  }>;
  partners: Array<{
    id: string;
    name: string;
    contactName: string | null;
    contactEmail: string | null;
    existingContactCount: number;
  }>;
}> {
  const [sponsors, partners] = await Promise.all([
    db.sponsor.findMany({
      select: {
        id: true,
        companyName: true,
        contactName: true,
        contactEmail: true,
        _count: { select: { contacts: true } },
      },
    }),
    db.affiliateOrganization.findMany({
      select: {
        id: true,
        name: true,
        contactName: true,
        contactEmail: true,
        _count: { select: { contacts: true } },
      },
    }),
  ]);

  return {
    sponsors: sponsors.map((s) => ({
      id: s.id,
      companyName: s.companyName,
      contactName: s.contactName,
      contactEmail: s.contactEmail,
      existingContactCount: s._count.contacts,
    })),
    partners: partners.map((p) => ({
      id: p.id,
      name: p.name,
      contactName: p.contactName,
      contactEmail: p.contactEmail,
      existingContactCount: p._count.contacts,
    })),
  };
}

export async function applyBackfillPlans(
  db: {
    orgPartnerContact: {
      create: (args: {
        data: {
          sponsorId?: string;
          affiliateOrganizationId?: string;
          name: string;
          email: string;
          role: "OTHER";
          isPrimary: true;
          sponsorPrimaryFor: string | null;
          affiliatePrimaryFor: string | null;
        };
      }) => Promise<{ id: string }>;
    };
  },
  plans: BackfillContactPlan[]
): Promise<number> {
  let created = 0;
  for (const plan of plans) {
    await db.orgPartnerContact.create({
      data: {
        ...(plan.parent.kind === "sponsor"
          ? { sponsorId: plan.parent.id }
          : { affiliateOrganizationId: plan.parent.id }),
        name: plan.name,
        email: plan.email,
        role: "OTHER",
        isPrimary: true,
        sponsorPrimaryFor: plan.sponsorPrimaryFor,
        affiliatePrimaryFor: plan.affiliatePrimaryFor,
      },
    });
    created += 1;
  }
  return created;
}

async function main() {
  const { apply } = parseBackfillArgs(process.argv.slice(2));
  const prisma = createPrismaClient();
  try {
    const sources = await collectBackfillSources(
      prisma as unknown as BackfillSourceDb
    );
    const plans = planOrgPartnerContactBackfill(sources);
    const skippedSponsors = sources.sponsors.filter(
      (s) => s.existingContactCount > 0
    ).length;
    const skippedPartners = sources.partners.filter(
      (p) => p.existingContactCount > 0
    ).length;

    console.log(
      JSON.stringify(
        {
          mode: apply ? "apply" : "dry-run",
          planned: plans.length,
          alreadyHadContacts: skippedSponsors + skippedPartners,
          sample: plans.slice(0, 10).map((p) => ({
            kind: p.parent.kind,
            parentId: p.parent.id,
            email: p.email,
          })),
        },
        null,
        2
      )
    );

    if (!apply) {
      console.log("Dry-run only. Pass --apply to write rows.");
      return;
    }

    const created = await applyBackfillPlans(prisma, plans);
    console.log(JSON.stringify({ created }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

const invokedDirectly =
  typeof process.argv[1] === "string" &&
  process.argv[1].includes("backfill-org-partner-contacts");

if (invokedDirectly) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
