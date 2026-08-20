/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Fail-closed guards for seed / fixture writers (#1425 / #1364).
 *
 * Seed paths must not create:
 *   (a) a purchasable ticket type on an event that is not explicitly
 *       `demoMode: true` — purchasable means non-zero price OR an open
 *       (or scheduled) sale window;
 *   (b) a speaker attributed to a real company, in any seed fixture.
 *
 * Pattern mirrors `assertNotProductionDatabase()` in prisma/seed.ts:
 * explain why, then exit non-zero. Pure predicates are exported for unit
 * sensors; assert* helpers are what seed scripts call at write time.
 */

import { REAL_COMPANY_NAMES } from "@/lib/company-logos";

export type SeedTicketTypeFields = {
  price: number;
  saleStartsAt?: Date | null;
  saleEndsAt?: Date | null;
};

export type SeedTicketTypeGuardInput = SeedTicketTypeFields & {
  /** Must be the event's persisted/intended `demoMode` flag. */
  eventDemoMode: boolean;
  /** Optional label for error messages (ticket name). */
  label?: string;
};

const REAL_COMPANY_LOOKUP = new Map(
  REAL_COMPANY_NAMES.map((name) => [normalizeCompanyKey(name), name])
);

/** Extra well-known brands that appear in seed archives but are not logo-map keys. */
const EXTRA_REAL_COMPANY_NAMES = [
  "Ernst & Young U.S. LLP",
  "Pendo",
  "Snap Finance",
  "Pryon",
  "Make.com",
  "All Things Open",
  "Open Invention Network",
  "Salesforce",
  "Conviction",
] as const;

for (const name of EXTRA_REAL_COMPANY_NAMES) {
  REAL_COMPANY_LOOKUP.set(normalizeCompanyKey(name), name);
}

/** Normalized lookup key for company-name comparisons. */
export function normalizeCompanyKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * True when `name` matches a known real company (case-insensitive, trimmed).
 * Empty / null / undefined is not an attribution — returns false.
 */
export function isRealCompanyName(
  name: string | null | undefined
): boolean {
  if (name == null) return false;
  const key = normalizeCompanyKey(name);
  if (!key) return false;
  return REAL_COMPANY_LOOKUP.has(key);
}

/**
 * A ticket type is purchasable for #1425 when either:
 * - `price > 0`, or
 * - it has an open or not-yet-closed sale window relative to `now`.
 *
 * Both-null sale bounds count as always-open (same as the public catalog).
 * A window that starts in the future also counts — fixtures must not
 * schedule an upcoming sale on a non-demo event.
 */
export function isPurchasableSeedTicketType(
  ticket: SeedTicketTypeFields,
  now: Date = new Date()
): boolean {
  if (!Number.isFinite(ticket.price) || ticket.price > 0) return true;

  const startsAt = ticket.saleStartsAt ?? null;
  const endsAt = ticket.saleEndsAt ?? null;

  // No bounds → always in window under public catalog rules.
  if (startsAt == null && endsAt == null) return true;

  // Strictly ended before now → closed / not purchasable.
  if (endsAt != null && endsAt.getTime() < now.getTime()) return false;

  // Currently open, or scheduled to open while not yet ended.
  return true;
}

export type SeedGuardExitFn = (code: number) => void;

function defaultExit(code: number): void {
  process.exit(code);
}

/**
 * Refuse a speaker-company attribution that names a real company.
 * Null/empty is allowed (no attribution).
 */
export function assertSeedSpeakerCompanyAllowed(
  company: string | null | undefined,
  options?: {
    label?: string;
    exitFn?: SeedGuardExitFn;
  }
): void {
  const exitFn = options?.exitFn ?? defaultExit;
  if (!isRealCompanyName(company)) return;

  const where = options?.label ? ` (${options.label})` : "";
  // Mirror prisma/seed.ts assertNotProductionDatabase — explain, then exit.
  // eslint-disable-next-line no-console -- fail-closed seed operator message
  console.error(
    `\n🛑 Refusing to seed speaker company${where}: "${company}" is a real ` +
      `company name.\n` +
      `   Seed fixtures must not attribute speakers to real companies (#1425).\n` +
      `   Use a clearly fictional company name instead.\n`
  );
  exitFn(1);
}

/**
 * Refuse a purchasable ticket type on a non-demo event.
 * Demo events (`eventDemoMode === true`) may seed paid / open-sale tickets.
 */
export function assertSeedTicketTypeAllowed(
  input: SeedTicketTypeGuardInput,
  options?: {
    now?: Date;
    exitFn?: SeedGuardExitFn;
  }
): void {
  const exitFn = options?.exitFn ?? defaultExit;
  const now = options?.now ?? new Date();

  if (input.eventDemoMode === true) return;
  if (!isPurchasableSeedTicketType(input, now)) return;

  const where = input.label ? ` "${input.label}"` : "";
  const pricePart =
    input.price > 0 ? `non-zero price (${input.price}¢)` : "open sale window";
  // Mirror prisma/seed.ts assertNotProductionDatabase — explain, then exit.
  // eslint-disable-next-line no-console -- fail-closed seed operator message
  console.error(
    `\n🛑 Refusing to seed purchasable ticket type${where}: ${pricePart} on a ` +
      `non-demo event.\n` +
      `   Seed fixtures may only create purchasable tickets when the event has\n` +
      `   demoMode: true (#1425). Set price to 0 and close the sale window, or\n` +
      `   mark the event as demoMode.\n`
  );
  exitFn(1);
}

/**
 * Snapshot of the real-company blocklist for sensors / diagnostics.
 * Order is not significant.
 */
export function listRealCompanyNamesForSeedGuards(): string[] {
  return [...REAL_COMPANY_LOOKUP.values()].sort((a, b) =>
    a.localeCompare(b)
  );
}
