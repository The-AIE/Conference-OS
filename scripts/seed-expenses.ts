/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Seed a fictional Example Conf expense budget (issue #242). Amounts are
 * round sample figures an organizer replaces. Lines at $0 are placeholders
 * with no sample amount. This is not a sourced budget.
 *
 * Idempotent: skips any category/item that already exists by name, so it is
 * safe to re-run and never overwrites organizer edits.
 *
 * Usage:
 *   npx tsx scripts/seed-expenses.ts <event-slug>            # DRY RUN (default)
 *   npx tsx scripts/seed-expenses.ts <event-slug> --apply    # write changes
 *   npx tsx scripts/seed-expenses.ts <event-slug> --dry-run  # explicit preview
 *
 * Amounts are stored in cents.
 */

import { createPrismaClient } from "@/lib/prisma-factory";
import { makeSeedBatch } from "./seed-batch";

/**
 * Lazy: the unit tests import this module for its catalog constants, and
 * building a client eagerly would demand a DATABASE_URL they have no use for.
 */
let _prisma: ReturnType<typeof createPrismaClient> | undefined;
const db = () => (_prisma ??= createPrismaClient());

interface SeedItem {
  description: string;
  vendor?: string;
  /** Budget in cents. 0 = organizer to fill in (estimate did not state it). */
  budgetedCents: number;
  notes?: string;
}

interface SeedCategory {
  name: string;
  description?: string;
  items: SeedItem[];
}

export const EXPENSE_SEED: SeedCategory[] = [
  {
    name: "Venue / Space",
    description: "Sample venue rental and connectivity for Example Conf.",
    items: [
      {
        description: "Example Hall rental",
        vendor: "Example Hall",
        budgetedCents: 1_000_000,
        notes: "Sample amount. An organizer sets the real figure.",
      },
      { description: "Internet / connectivity", budgetedCents: 0 },
    ],
  },
  {
    name: "Signage",
    description: "Sample onsite signage.",
    items: [
      {
        description: "Onsite signage",
        budgetedCents: 200_000,
        notes: "Sample amount. An organizer sets the real figure.",
      },
    ],
  },
  {
    name: "Food & Beverage",
    description: "Sample meals. Day 1 lunch is left at $0.",
    items: [
      {
        description: "Day 2 lunch",
        vendor: "Example Catering",
        budgetedCents: 500_000,
        notes: "Sample amount. An organizer sets the real figure.",
      },
      {
        description: "Day 1 lunch",
        budgetedCents: 0,
        notes:
          "Sample catalog leaves day 1 lunch at $0. An organizer sets the real amount.",
      },
      {
        description: "Speaker dinner",
        budgetedCents: 100_000,
        notes: "Sample amount. An organizer sets the real figure.",
      },
      { description: "Coffee service", budgetedCents: 0 },
    ],
  },
  {
    name: "Marketing",
    description: "Sample promotion, check-in, and recording.",
    items: [
      {
        description: "Social ad placement",
        budgetedCents: 150_000,
        notes: "Sample amount. An organizer sets the real figure.",
      },
      {
        description: "Onsite check-in",
        vendor: "Example Check-in",
        budgetedCents: 80_000,
        notes: "Sample amount. An organizer sets the real figure.",
      },
      {
        description: "Recording",
        budgetedCents: 40_000,
        notes: "Sample amount. An organizer sets the real figure.",
      },
    ],
  },
  {
    name: "Speaker Travel Stipends",
    description: "Sample travel lines left for the organizer.",
    items: [{ description: "Speaker travel stipends", budgetedCents: 0 }],
  },
  {
    name: "Team / Owner",
    description: "Sample event team line.",
    items: [
      {
        description: "Event team",
        vendor: "Example Staffing",
        budgetedCents: 120_000,
        notes: "Sample amount. An organizer sets the real figure.",
      },
    ],
  },
  {
    name: "Insurance / Rentals",
    description: "Sample insurance and rental lines left at $0.",
    items: [
      {
        description: "Event insurance",
        vendor: "Example Insurance",
        budgetedCents: 0,
      },
      {
        description: "Equipment rental",
        vendor: "Example Rentals",
        budgetedCents: 0,
      },
    ],
  },
];

/** Sum of all seeded budgets, cents (exported for tests). */
export function seededBudgetTotalCents(seed: SeedCategory[] = EXPENSE_SEED): number {
  return seed.reduce(
    (total, category) =>
      total + category.items.reduce((sum, item) => sum + item.budgetedCents, 0),
    0
  );
}

async function main() {
  const [slug, ...flags] = process.argv.slice(2);
  const apply = flags.includes("--apply");

  if (!slug || slug.startsWith("--")) {
    console.error(
      "Usage: npx tsx scripts/seed-expenses.ts <event-slug> [--apply|--dry-run]"
    );
    process.exit(1);
  }

  const event = await db().event.findUnique({
    where: { slug },
    select: { id: true, name: true },
  });
  if (!event) {
    console.error(`Event not found: ${slug}`);
    process.exit(1);
  }

  const seedBatch = makeSeedBatch("seed-expenses");
  console.log(
    `${apply ? "APPLY" : "DRY RUN"} — seeding expense budget for "${event.name}" (${slug})`
  );
  console.log(
    `seedBatch: ${seedBatch} (this script does not stamp Event/Session/SessionSpeaker/TicketType/Sponsor/FaqItem)`
  );

  const existing = await db().expenseCategory.findMany({
    where: { eventId: event.id },
    include: { items: { select: { description: true } } },
  });
  const existingByName = new Map(existing.map((c) => [c.name, c]));

  let createdCategories = 0;
  let createdItems = 0;
  let skipped = 0;

  for (const [categoryOrder, category] of EXPENSE_SEED.entries()) {
    let categoryId = existingByName.get(category.name)?.id;
    const existingItems = new Set(
      existingByName.get(category.name)?.items.map((i) => i.description) ?? []
    );

    if (!categoryId) {
      console.log(`+ category "${category.name}"`);
      createdCategories += 1;
      if (apply) {
        const created = await db().expenseCategory.create({
          data: {
            eventId: event.id,
            name: category.name,
            description: category.description,
            displayOrder: categoryOrder,
          },
        });
        categoryId = created.id;
      }
    } else {
      console.log(`= category "${category.name}" exists — keeping organizer edits`);
    }

    for (const [itemOrder, item] of category.items.entries()) {
      if (existingItems.has(item.description)) {
        skipped += 1;
        continue;
      }
      console.log(
        `  + "${item.description}" budget $${(item.budgetedCents / 100).toLocaleString("en-US")}`
      );
      createdItems += 1;
      if (apply && categoryId) {
        await db().expenseItem.create({
          data: {
            categoryId,
            description: item.description,
            vendor: item.vendor ?? null,
            budgetedCents: item.budgetedCents,
            notes: item.notes ?? null,
            displayOrder: itemOrder,
          },
        });
      }
    }
  }

  console.log(
    `\n${apply ? "Created" : "Would create"} ${createdCategories} categories, ${createdItems} items (${skipped} already present).`
  );
  console.log(
    `Seeded budget total: $${(seededBudgetTotalCents() / 100).toLocaleString("en-US")} — ` +
      "lines the estimate did not price seed at $0; fill them in to reach the ~$466,097 2027 estimate."
  );
  if (!apply) {
    console.log("No writes performed. Re-run with --apply to write.");
  }
}

// Only run when executed directly (npx tsx scripts/seed-expenses.ts …), not
// when imported by a test that exercises the pure catalog/helpers above.
const invoked = process.argv[1] ?? "";
if (/seed-expenses\.(ts|js|mjs|cjs)$/.test(invoked)) {
  main()
    .catch((e) => {
      console.error(e);
      process.exit(1);
    })
    .finally(async () => {
      await _prisma?.$disconnect();
    });
}
