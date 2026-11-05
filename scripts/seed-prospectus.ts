/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Seed the sponsorship prospectus for an event — levels, benefits, add-ons,
 * community partners, organizing sponsors, and booth inventory.
 *
 * Data source: a fictional Example Conf sample catalog. Tier dollar amounts
 * are sample structure an organizer replaces. Benefits
 * are expressed as a canonical benefit catalog (BENEFIT_CATALOG) plus a
 * per-tier value matrix (TIERS[].benefits), so every level draws its lines
 * from the same vocabulary. Add-ons/one-offs compose the same catalog at the
 * config level. Custom sponsor deals are per-benefit overrides on the
 * EventSponsor record (customBenefits), never new tiers seeded here.
 *
 * Idempotent: skips anything that already exists by name, so it is safe to
 * re-run. It never overwrites organizer edits — an existing tier/benefit/
 * add-on/booth by name is left exactly as the organizer left it.
 *
 * Usage:
 *   npx tsx scripts/seed-prospectus.ts <event-slug>            # DRY RUN (default)
 *   npx tsx scripts/seed-prospectus.ts <event-slug> --apply    # write changes
 *   npx tsx scripts/seed-prospectus.ts <event-slug> --dry-run  # explicit preview
 *
 * The dry run reads the event and existing rows and prints exactly what an
 * --apply would create or skip. It performs no writes.
 *
 * IMPORTANT: run --apply only against the intended event's database. Prices
 * are stored in cents.
 */

import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "@/lib/prisma-factory";
import { makeSeedBatch } from "./seed-batch";

/**
 * Lazy: the unit tests import this module for its catalog constants, and
 * building a client eagerly would demand a DATABASE_URL they have no use for.
 */
let _prisma: ReturnType<typeof createPrismaClient> | undefined;
const db = () => (_prisma ??= createPrismaClient());

// ── Canonical benefit catalog ───────────────────────────────
// The shared vocabulary every tier draws from. Keys are stable; the label is
// what renders on the prospectus. A tier includes a benefit by giving it a
// value in its `benefits` map; omitted keys are simply not offered.
//
// `consentGated` benefits describe data the event may share with a sponsor
// only after consent-gated disclosure and executed sponsor terms exist. Until
// that mechanism ships (intentionally separate Tier C work — see #199), these
// lines are labelled as planned and must never be published as a guarantee.
export const BENEFIT_CATALOG = {
  named_association: {
    label: "Named association",
    describe: (v: string) => v,
  },
  speaking: {
    label: "Speaking",
    describe: (v: string) => v,
  },
  physical_booth: {
    label: "Physical booth",
    describe: (v: string) =>
      `${v} expo booth, chosen in the booth picker based on availability.`,
  },
  virtual_booth: {
    label: "Virtual tradeshow booth",
    describe: () =>
      "Your page on the event site: assets, video, company story, and up to three offers.",
  },
  comp_tickets: {
    label: "Conference passes",
    describe: (v: string) =>
      `${v} all-access passes (both days), transferable.`,
  },
  logo_placement: {
    label: "Logo placement",
    describe: (v: string) => v,
  },
  dedicated_email: {
    label: "Dedicated email to the organizer list",
    describe: (v: string) =>
      `${v} to the organizer's audience.`,
  },
  opt_in_leads: {
    label: "Opt-in leads",
    consentGated: true,
    describe: (v: string) =>
      `${v} (planned — subject to attendee opt-in, consent-gated disclosure, and executed sponsor terms).`,
  },
  attendee_data_report: {
    label: "Attendee data report",
    consentGated: true,
    describe: (v: string) =>
      `${v} (planned — subject to consent-gated disclosure and executed sponsor terms).`,
  },
} as const;

export type BenefitKey = keyof typeof BENEFIT_CATALOG;

// A benefit value on a tier: a display string and an optional numeric quantity
// (mirrored into SponsorBenefit.quantity for fulfillment counting).
type BenefitValue = { value: string; quantity?: number };
type TierBenefits = Partial<Record<BenefitKey, BenefitValue>>;

export type SeedTier = {
  name: string;
  price: number; // cents; 0 = comped (excluded from revenue math)
  maxSponsors: number | null; // null = open / uncapped
  description: string;
  logoSize: string;
  boothIncluded: boolean;
  boothSizeOptions: string[];
  ticketsIncluded: number;
  emailMailings: number;
  displayOrder: number;
  isPublished?: boolean; // default true; false = organizer-only (reserved/comped)
  benefits: TierBenefits;
};

// ── Sponsorship levels — fictional Example Conf sample catalog ─
// Prices, caps, comp-ticket and dedicated-email counts are sample values. An
// organizer replaces them with the event's own.
export const TIERS: SeedTier[] = [
  {
    name: "Platinum / Title",
    price: 50_000_00,
    maxSponsors: 1,
    description:
      "The marquee, title-level sponsorship: opening keynote, top billing everywhere, and first pick of the expo floor.",
    logoSize: "large",
    boothIncluded: true,
    boothSizeOptions: ["20x10"],
    ticketsIncluded: 8,
    emailMailings: 2,
    displayOrder: 0,
    benefits: {
      named_association: { value: "Title Sponsor — named on the event and its promotion." },
      speaking: { value: "Opening keynote on the main stage.", quantity: 1 },
      physical_booth: { value: "20x10 — priority placement" },
      virtual_booth: { value: "included" },
      comp_tickets: { value: "8", quantity: 8 },
      logo_placement: { value: "Top logo on the site, stage screens, and printed signage." },
      dedicated_email: { value: "2 dedicated sends", quantity: 2 },
      opt_in_leads: { value: "All opt-in attendee leads" },
      attendee_data_report: { value: "Post-event attendee data report" },
    },
  },
  {
    name: "Gold",
    price: 25_000_00,
    maxSponsors: 4,
    description:
      "Premium visibility plus a keynote on the big stage and a 20x10 booth.",
    logoSize: "medium",
    boothIncluded: true,
    boothSizeOptions: ["20x10"],
    ticketsIncluded: 5,
    emailMailings: 1,
    displayOrder: 1,
    benefits: {
      speaking: { value: "Keynote presentation slot.", quantity: 1 },
      physical_booth: { value: "20x10" },
      virtual_booth: { value: "included" },
      comp_tickets: { value: "5", quantity: 5 },
      logo_placement: { value: "Prominent logo on the site, stage screens, and signage." },
      dedicated_email: { value: "1 dedicated send", quantity: 1 },
    },
  },
  {
    name: "Silver",
    price: 12_500_00,
    maxSponsors: 8,
    description:
      "Get on the floor and on the agenda: a sponsored talk plus a 10x10 booth and the full digital package.",
    logoSize: "small",
    boothIncluded: true,
    boothSizeOptions: ["10x10"],
    ticketsIncluded: 4,
    emailMailings: 1,
    displayOrder: 2,
    benefits: {
      speaking: { value: "Sponsored breakout talk on the agenda.", quantity: 1 },
      physical_booth: { value: "10x10" },
      virtual_booth: { value: "included" },
      comp_tickets: { value: "4", quantity: 4 },
      logo_placement: { value: "Logo on the event site and signage." },
      dedicated_email: { value: "1 dedicated send", quantity: 1 },
    },
  },
  {
    name: "Booth",
    price: 4_000_00,
    maxSponsors: 30,
    description:
      "A 10x10 expo booth and a virtual booth — your presence on the floor and on the site.",
    logoSize: "small",
    boothIncluded: true,
    boothSizeOptions: ["10x10"],
    ticketsIncluded: 2, // sample placeholder; an organizer sets the real count
    emailMailings: 0,
    displayOrder: 3,
    benefits: {
      physical_booth: { value: "10x10" },
      virtual_booth: { value: "included" },
      comp_tickets: { value: "2", quantity: 2 }, // sample placeholder; an organizer sets the real count
      logo_placement: { value: "Logo listed on the event site." },
    },
  },
  {
    name: "Logo",
    price: 1_500_00,
    maxSponsors: null, // open / uncapped
    description:
      "Support the event and get your logo listed on the site and signage. No booth.",
    logoSize: "small",
    boothIncluded: false,
    boothSizeOptions: [],
    ticketsIncluded: 1, // sample placeholder; an organizer sets the real count
    emailMailings: 0,
    displayOrder: 4,
    benefits: {
      logo_placement: { value: "Logo listed on the event site and signage." },
      comp_tickets: { value: "1", quantity: 1 }, // sample placeholder; an organizer sets the real count
    },
  },
  {
    // Comped community partners. price = 0 so revenue math (price × maxSponsors)
    // naturally excludes them. Rendered as a distinct comped card on the
    // prospectus (see #241 for "Comped" display instead of "$0").
    name: "Community Partner",
    price: 0,
    maxSponsors: 8,
    description:
      "Reserved, comped partnerships for aligned community organizations: a 10x10 booth and all-access passes. Excluded from sponsorship revenue.",
    logoSize: "small",
    boothIncluded: true,
    boothSizeOptions: ["10x10"],
    ticketsIncluded: 2, // sample placeholder; an organizer sets the real count
    emailMailings: 0,
    displayOrder: 5,
    isPublished: false, // reserved/comped — organizer-managed, not a public card
    benefits: {
      physical_booth: { value: "10x10" },
      virtual_booth: { value: "included" },
      comp_tickets: { value: "2", quantity: 2 }, // sample placeholder; an organizer sets the real count
      logo_placement: { value: "Community Partner listing on the event site." },
    },
  },
];

const ORGANIZING = {
  name: "Organizing Sponsor",
  description: "The organizations producing the event.",
  sponsors: [
    { companyName: "Example Conf", website: "https://example.org", contactName: "Avery Quinn", contactEmail: "events@example.org", description: "Fictional sample organizer for Example Conf." },
    { companyName: "Acme Demo Sponsors", website: "https://example.org", contactName: "Jordan Hale", contactEmail: "partners@example.org", description: "Fictional sample organizing sponsor." },
  ],
};

// ── Add-ons / one-offs — fictional sample catalog ───────────
// inventory = how many are available (most are 1-of-1 sponsorships).
export const ADD_ONS = [
  { name: "Workshop Track Sponsor", price: 12_000_00, inventory: 4, description: "Your brand on a full workshop track: signage, intro slide, and collateral.", displayOrder: 0 },
  { name: "Evening Reception Sponsor", price: 12_000_00, inventory: 1, description: "Host an evening reception: signage, drink tickets, and a welcome toast.", displayOrder: 1 },
  { name: "Day 2 Lunch Sponsor", price: 15_000_00, inventory: 1, description: "Host Day 2's lunch: table signage, a shout-out from the stage, and tabletop collateral.", displayOrder: 2 },
  { name: "Lanyard / Badge Sponsor", price: 8_000_00, inventory: 1, description: "Your logo on every attendee lanyard and badge — in every photo, all event.", displayOrder: 3 },
  { name: "T-Shirt Sponsor", price: 8_000_00, inventory: 1, description: "Your logo on the official conference t-shirt attendees wear long after the event.", displayOrder: 4 },
  { name: "WiFi Sponsor", price: 6_000_00, inventory: 1, description: "Your brand on the venue WiFi splash and the network name everyone connects to.", displayOrder: 5 },
  { name: "Check-in Sponsor", price: 6_000_00, inventory: 1, description: "Your brand at the registration / check-in experience every attendee passes through.", displayOrder: 6 },
  { name: "Charging Sponsor", price: 5_000_00, inventory: 1, description: "Branded charging stations that keep attendees powered — and lingering at your logo.", displayOrder: 7 },
  { name: "Swag Sponsor", price: 4_000_00, inventory: 1, description: "Your item or logo in the attendee swag bag.", displayOrder: 8 },
  { name: "Mobile App Sponsor", price: 5_000_00, inventory: 1, description: "Your brand in the event mobile app attendees use to plan their day.", displayOrder: 9 },
  { name: "Coffee / Break Sponsor", price: 3_000_00, inventory: 2, description: "Host a coffee/refreshment break: signage at the stations and a moment of attendee gratitude.", displayOrder: 10 },
];

// ── Booth floor inventory ───────────────────────────────────
// Sized to cover the booth-bearing tiers: 20x10 for Platinum(1)+Gold(4);
// 10x10 for Silver(8)+Booth(30)+Community(8). Sample placeholder; an
// organizer sets the real floor-plan counts and can add or block booths.
export const BOOTHS = [
  { sizeLabel: "20x10", start: 201, count: 5 },
  { sizeLabel: "10x10", start: 101, count: 46 },
];

// Build the SponsorBenefit rows for a tier from the catalog + its matrix, in
// canonical catalog order.
export function benefitRowsFor(tier: SeedTier) {
  const order = Object.keys(BENEFIT_CATALOG) as BenefitKey[];
  const rows: { name: string; description: string; quantity: number | null }[] = [];
  for (const key of order) {
    const val = tier.benefits[key];
    if (!val) continue;
    const cat = BENEFIT_CATALOG[key];
    rows.push({
      name: cat.label,
      description: cat.describe(val.value),
      quantity: val.quantity ?? null,
    });
  }
  return rows;
}

type Mode = "dry-run" | "apply";

export type SeedEvent = { id: string; name: string; slug: string };

/**
 * Idempotent seed body, extracted so tests can drive it with a mocked client.
 * Reads existing rows and, in "apply" mode ONLY, creates the missing ones; in
 * "dry-run" mode it performs NO writes. Returns the row counts.
 */
export async function runSeed(
  db: PrismaClient,
  event: SeedEvent,
  mode: Mode,
): Promise<{ creates: number; skips: number }> {
  const seedBatch = makeSeedBatch("seed-prospectus");
  const tag = mode === "apply" ? "APPLY" : "DRY RUN";
  console.log(`[${tag}] Seeding prospectus for ${event.name} (${event.slug})`);
  if (mode === "dry-run") {
    console.log("No writes will be made. Re-run with --apply to create the (+) rows.\n");
  } else {
    console.log("");
  }

  let creates = 0;
  let skips = 0;
  const willCreate = (msg: string) => {
    creates++;
    console.log(mode === "apply" ? `  + ${msg}` : `  + would create: ${msg}`);
  };
  const willSkip = (msg: string) => {
    skips++;
    console.log(`  = exists (unchanged): ${msg}`);
  };

  // ── Levels + benefits ───────────────────────────────────
  console.log("Levels & benefits:");
  for (const level of TIERS) {
    const priceLabel = level.price === 0 ? "comped" : `$${(level.price / 100).toLocaleString()}`;
    const capLabel = level.maxSponsors === null ? "open" : `max ${level.maxSponsors}`;

    let tier = await db.sponsorTier.findFirst({
      where: { eventId: event.id, name: level.name },
    });
    if (tier) {
      willSkip(`Level ${level.name} (${priceLabel}, ${capLabel})`);
    } else {
      willCreate(`Level ${level.name} (${priceLabel}, ${capLabel})`);
      if (mode === "apply") {
        tier = await db.sponsorTier.create({
          data: {
            name: level.name,
            description: level.description,
            price: level.price,
            logoSize: level.logoSize,
            boothIncluded: level.boothIncluded,
            boothSizeOptions: level.boothSizeOptions,
            ticketsIncluded: level.ticketsIncluded,
            emailMailings: level.emailMailings,
            displayOrder: level.displayOrder,
            maxSponsors: level.maxSponsors ?? null,
            isPublished: level.isPublished ?? true,
            eventId: event.id,
            kind: "LEVEL",
            benefits: {},
            seedBatch,
          },
        });
      }
    }

    const rows = benefitRowsFor(level);
    for (const [i, b] of rows.entries()) {
      // In dry-run mode a freshly-would-create tier has no id; report all its
      // benefit rows as creates.
      const existing = tier
        ? await db.sponsorBenefit.findFirst({ where: { tierId: tier.id, name: b.name } })
        : null;
      if (existing) {
        willSkip(`  benefit ${level.name} › ${b.name}`);
      } else {
        willCreate(`  benefit ${level.name} › ${b.name}`);
        if (mode === "apply" && tier) {
          await db.sponsorBenefit.create({
            data: { name: b.name, description: b.description, quantity: b.quantity, tierId: tier.id, displayOrder: i, seedBatch },
          });
        }
      }
    }
  }

  // ── Organizing sponsor level + sponsors ─────────────────
  console.log("\nOrganizing sponsors:");
  let orgTier = await db.sponsorTier.findFirst({
    where: { eventId: event.id, kind: "ORGANIZING" },
  });
  if (orgTier) {
    willSkip(`Level ${ORGANIZING.name}`);
  } else {
    willCreate(`Level ${ORGANIZING.name}`);
    if (mode === "apply") {
      orgTier = await db.sponsorTier.create({
        data: {
          eventId: event.id,
          name: ORGANIZING.name,
          description: ORGANIZING.description,
          kind: "ORGANIZING",
          price: 0,
          benefits: {},
          logoSize: "large",
          displayOrder: 99,
          seedBatch,
        },
      });
    }
  }
  for (const s of ORGANIZING.sponsors) {
    let sponsor = await db.sponsor.findFirst({ where: { companyName: s.companyName } });
    if (!sponsor) {
      willCreate(`Sponsor ${s.companyName}`);
      if (mode === "apply") sponsor = await db.sponsor.create({ data: { ...s, seedBatch } });
    } else {
      willSkip(`Sponsor ${s.companyName}`);
    }
    const linked = sponsor
      ? await db.eventSponsor.findFirst({ where: { eventId: event.id, sponsorId: sponsor.id } })
      : null;
    if (linked) {
      willSkip(`Organizing link ${s.companyName}`);
    } else {
      willCreate(`Organizing link ${s.companyName}`);
      if (mode === "apply" && sponsor && orgTier) {
        await db.eventSponsor.create({
          data: { eventId: event.id, sponsorId: sponsor.id, tierId: orgTier.id, paid: true, seedBatch },
        });
      }
    }
  }

  // ── Add-ons ─────────────────────────────────────────────
  console.log("\nAdd-ons:");
  for (const a of ADD_ONS) {
    const existing = await db.sponsorAddOn.findFirst({
      where: { eventId: event.id, name: a.name },
    });
    if (existing) {
      willSkip(`Add-on ${a.name} ($${(a.price / 100).toLocaleString()} × ${a.inventory})`);
    } else {
      willCreate(`Add-on ${a.name} ($${(a.price / 100).toLocaleString()} × ${a.inventory})`);
      if (mode === "apply") {
        await db.sponsorAddOn.create({
          data: { name: a.name, description: a.description, price: a.price, inventory: a.inventory, displayOrder: a.displayOrder, eventId: event.id },
        });
      }
    }
  }

  // ── Booth inventory ─────────────────────────────────────
  console.log("\nBooth inventory:");
  const boothCount = await db.boothSpace.count({ where: { eventId: event.id } });
  if (boothCount === 0) {
    for (const b of BOOTHS) {
      willCreate(`Booths ${b.count} × ${b.sizeLabel} (#${b.start}–${b.start + b.count - 1})`);
      if (mode === "apply") {
        await db.boothSpace.createMany({
          data: Array.from({ length: b.count }, (_, i) => ({
            eventId: event.id,
            boothNumber: `${b.start + i}`,
            sizeLabel: b.sizeLabel,
          })),
          skipDuplicates: true,
        });
      }
    }
  } else {
    willSkip(`Booth inventory (${boothCount} booths already present)`);
  }

  console.log(
    `\n[${tag}] ${mode === "apply" ? "Created" : "Would create"} ${creates} row(s); ${skips} already present.`,
  );
  if (mode === "dry-run") {
    console.log("Re-run with --apply to write these changes.");
  } else {
    console.log(`Review at /organizer/events/${event.slug}/sponsorship`);
  }

  return { creates, skips };
}

async function main() {
  const args = process.argv.slice(2);
  const slug = args.find((a) => !a.startsWith("-"));
  const mode: Mode = args.includes("--apply") ? "apply" : "dry-run";

  if (!slug) {
    console.error("Usage: npx tsx scripts/seed-prospectus.ts <event-slug> [--apply|--dry-run]");
    process.exit(1);
  }

  const event = await db().event.findUnique({ where: { slug } });
  if (!event) {
    console.error(`Event not found: ${slug}`);
    process.exit(1);
  }

  await runSeed(db(), event, mode);
}

// Only run when executed directly (npx tsx scripts/seed-prospectus.ts …), not
// when imported by a test that exercises the pure catalog/helpers above.
const invoked = process.argv[1] ?? "";
if (/seed-prospectus\.(ts|js|mjs|cjs)$/.test(invoked)) {
  main()
    .catch((e) => {
      console.error(e);
      process.exit(1);
    })
    .finally(async () => {
      await _prisma?.$disconnect();
    });
}
