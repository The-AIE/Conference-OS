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
 *   (b) a speaker attributed to a company that is not on the explicit
 *       fictional-name allowlist, in any seed fixture;
 *   (c) speaker bio/text that still names a real employer.
 *
 * Company attribution is allowlist / fail-closed: an unknown name is
 * refused, including real companies the denylist never listed
 * (NVIDIA, HER Collective, The AIE Network, Strangeworks, …).
 *
 * Pattern mirrors `assertNotProductionDatabase()` in prisma/seed.ts:
 * explain why, then exit non-zero. Pure predicates are exported for unit
 * sensors; assert* helpers are what seed scripts call at write time.
 */

import allowlist from "@/lib/seed-fictional-company-allowlist.json";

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

export type SeedSpeakerRecord = {
  company?: string | null;
  bio?: string | null;
};

const ALLOWED_EXACT = new Set(
  allowlist.allowedExact.map((name) => normalizeCompanyKey(name))
);

const ALLOWED_PREFIX = normalizeCompanyKey(allowlist.allowedPrefix);

/** `Seed Speaker Co (aaron-delp)` — fixture-branded archive attribution. */
const SEED_SPEAKER_CO_RE = /^seed speaker co \([a-z0-9][a-z0-9-]*\)$/;

const BIO_BLOCKED_NAMES = [...new Set(allowlist.bioBlockedNames)].sort(
  (a, b) => b.length - a.length
);

const BIO_BLOCKED_PATTERNS = BIO_BLOCKED_NAMES.map((name) => ({
  name,
  pattern: companyNamePattern(name),
}));

/** Normalized lookup key for company-name comparisons. */
export function normalizeCompanyKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

function companyNamePattern(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "i");
}

/**
 * True when `name` is empty (no attribution) or on the fictional allowlist.
 * Unknown names fail closed — they are not proven fictional.
 */
export function isAllowedSeedCompanyName(
  name: string | null | undefined
): boolean {
  if (name == null) return true;
  const key = normalizeCompanyKey(name);
  if (!key) return true;
  if (ALLOWED_EXACT.has(key)) return true;
  if (key.startsWith(ALLOWED_PREFIX) && SEED_SPEAKER_CO_RE.test(key)) {
    return true;
  }
  return false;
}

/**
 * True when `name` is a non-empty attribution that is not on the fictional
 * allowlist. Fail-closed: NVIDIA, HER Collective, and any other unlisted
 * real company return true.
 */
export function isRealCompanyName(
  name: string | null | undefined
): boolean {
  if (name == null) return false;
  const key = normalizeCompanyKey(name);
  if (!key) return false;
  return !isAllowedSeedCompanyName(name);
}

/**
 * True when free text (bio, description) names a known real employer.
 * Complements the company-field allowlist — archive bios still leaked
 * "at IBM Research" after the company column was rewritten.
 */
export function seedTextContainsRealCompany(
  text: string | null | undefined
): boolean {
  if (text == null) return false;
  const sample = text.trim();
  if (!sample) return false;
  return BIO_BLOCKED_PATTERNS.some(({ pattern }) => pattern.test(sample));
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

function refuse(message: string, exitFn: SeedGuardExitFn): void {
  // Mirror prisma/seed.ts assertNotProductionDatabase — explain, then exit.
  // eslint-disable-next-line no-console -- fail-closed seed operator message
  console.error(message);
  exitFn(1);
}

/**
 * Refuse a speaker-company attribution that is not on the fictional
 * allowlist. Null/empty is allowed (no attribution). When `bio` is
 * provided, refuse real-employer mentions in the text as well.
 */
export function assertSeedSpeakerCompanyAllowed(
  company: string | null | undefined,
  options?: {
    label?: string;
    bio?: string | null;
    exitFn?: SeedGuardExitFn;
  }
): void {
  const exitFn = options?.exitFn ?? defaultExit;
  const where = options?.label ? ` (${options.label})` : "";

  if (isRealCompanyName(company)) {
    refuse(
      `\n🛑 Refusing to seed speaker company${where}: "${company}" is not on ` +
        `the fictional-company allowlist.\n` +
        `   Seed fixtures may only attribute speakers to proven-fictional ` +
        `names (#1425).\n` +
        `   Add a clearly fictional name to the allowlist, or use ` +
        `"Seed Speaker Co (<slug>)".\n`,
      exitFn
    );
    return;
  }

  if (seedTextContainsRealCompany(options?.bio)) {
    refuse(
      `\n🛑 Refusing to seed speaker bio${where}: text names a real company.\n` +
        `   Seed fixtures must not mention real employers in speakerBio ` +
        `(#1425).\n`,
      exitFn
    );
  }
}

/**
 * Guard every record that will be written via create/createMany (company
 * plus bio). Call immediately before the write so the write is dominated
 * by the guard.
 */
export function assertSeedSpeakerRecordsAllowed(
  records: readonly SeedSpeakerRecord[],
  options?: {
    label?: string;
    exitFn?: SeedGuardExitFn;
  }
): void {
  for (const [index, record] of records.entries()) {
    const label = options?.label
      ? `${options.label} [${index}]`
      : `record[${index}]`;
    assertSeedSpeakerCompanyAllowed(record.company, {
      label,
      bio: record.bio,
      exitFn: options?.exitFn,
    });
  }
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
  refuse(
    `\n🛑 Refusing to seed purchasable ticket type${where}: ${pricePart} on a ` +
      `non-demo event.\n` +
      `   Seed fixtures may only create purchasable tickets when the event has\n` +
      `   demoMode: true (#1425). Set price to 0 and close the sale window, or\n` +
      `   mark the event as demoMode.\n`,
    exitFn
  );
}

/**
 * Snapshot of the fictional-company allowlist for sensors / diagnostics.
 * Order is not significant.
 */
export function listAllowedSeedCompanyNames(): string[] {
  return [...allowlist.allowedExact].sort((a, b) => a.localeCompare(b));
}

/** @deprecated Use listAllowedSeedCompanyNames — seed path is allowlist. */
export function listRealCompanyNamesForSeedGuards(): string[] {
  return listAllowedSeedCompanyNames();
}
