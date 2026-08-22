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
 *       fictional-name allowlist, in any *invented* seed fixture
 *       (`assertSeedSpeakerCompanyAllowed` — never relaxed);
 *   (c) speaker bio/text that still names a real employer, in invented
 *       fixtures;
 *   (d) a real-archive company (or bio) write whose `sourcePath` is not
 *       listed in `seed-real-content-manifest.json`, or whose value does
 *       not actually occur in that file (`assertRealArchiveCompanyAllowed`).
 *       The assert *returns* the single coerced value that was compared
 *       against the source (null for nullish / whitespace-only); bios
 *       and descriptions use the same shape via `assertRealArchiveTextAllowed`.
 *
 * A company name is allowed in a seed write because of the data it is,
 * not because a caller typed a listed path (#1469).
 *
 * Company attribution for invented fixtures is allowlist / fail-closed:
 * an unknown name is refused, including real companies the denylist
 * never listed (NVIDIA, HER Collective, The AIE Network, Strangeworks, …).
 *
 * Pattern mirrors `assertNotProductionDatabase()` in prisma/seed.ts:
 * explain why, then exit non-zero (invented fixtures) or throw
 * (real-archive provenance). Pure predicates are exported for unit
 * sensors; assert* helpers are what seed scripts call at write time.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import allowlist from "@/lib/seed-fictional-company-allowlist.json";
import realContentManifest from "@/lib/seed-real-content-manifest.json";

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

/** Repo-relative path of the real-content seed-data manifest (#1469). */
export const REAL_CONTENT_MANIFEST_REL =
  "src/lib/seed-real-content-manifest.json";

const REAL_CONTENT_SOURCE_PATHS = new Set<string>(realContentManifest.paths);

const GUARD_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(GUARD_DIR, "../..");

/**
 * Canonical string contract shared with the .mjs twin: nullish → empty,
 * otherwise `String(...).trim()`. Callers may pass non-strings; both
 * modules must agree rather than one throwing and one coercing.
 *
 * Used for path keys and allowlist lookups — not for archive value
 * provenance, which is byte-for-byte against the JSON source.
 */
function asTrimmedText(value: unknown): string {
  if (value == null) return "";
  return String(value).trim();
}

function collectJsonStrings(value: unknown, out: Set<string>): void {
  if (typeof value === "string") {
    out.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectJsonStrings(item, out);
    return;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) {
      collectJsonStrings(item, out);
    }
  }
}

/**
 * Exact string that will be persisted. Nullish / whitespace-only is no
 * attribution (null). Any other value is `String(value)` with no trim —
 * a padded `" IBM "` is not the same as JSON `"IBM"`. The provenance
 * asserts coerce once with this helper, compare that form against the
 * source, and return the same value — never a second `String(value)`.
 * Callers must write the return, not the input, so whitespace-only /
 * NBSP / U+FEFF cannot sneak through as a different persisted form.
 */
function exactPersistedText(value: unknown): string | null {
  if (value == null) return null;
  const raw = String(value);
  if (!raw.trim()) return null;
  return raw;
}

function stringsInListedRealContentSource(sourcePath: string): Set<string> {
  const abs = path.resolve(REPO_ROOT, sourcePath);
  const rel = path.relative(REPO_ROOT, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(
      `Refusing to read real-content source ${JSON.stringify(sourcePath)}: ` +
        `resolved path is outside the repository.`
    );
  }
  let raw: string;
  try {
    raw = fs.readFileSync(abs, "utf8");
  } catch {
    // Missing (ENOENT) and unreadable (EACCES, …) share this refuse
    // branch — there is no silent fallback either way. Missing-file has
    // a dedicated regression test next to the unreadable (EACCES) case.
    throw new Error(
      `Refusing to read real-content source ${JSON.stringify(sourcePath)}: ` +
        `file is missing or unreadable.`
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(
      `Refusing to read real-content source ${JSON.stringify(sourcePath)}: ` +
        `file is not valid JSON.`
    );
  }
  const strings = new Set<string>();
  collectJsonStrings(parsed, strings);
  return strings;
}

/**
 * `exact` is already the persist form from `exactPersistedText`. Null
 * is no attribution. Does not coerce again.
 */
function exactValueOccursInSourceStrings(
  exact: string | null,
  strings: Set<string>
): boolean {
  if (exact == null) return true;
  return strings.has(exact);
}

/** Normalized lookup key for company-name comparisons. */
export function normalizeCompanyKey(name: string): string {
  return asTrimmedText(name).toLowerCase().replace(/\s+/g, " ");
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
  const sample = asTrimmedText(text);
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
 * True when `sourcePath` is listed in the real-content manifest.
 * Missing / blank paths are not listed (fail closed).
 */
export function isListedRealContentSourcePath(
  sourcePath: string | null | undefined
): boolean {
  const key = asTrimmedText(sourcePath);
  if (!key) return false;
  return REAL_CONTENT_SOURCE_PATHS.has(key);
}

/** Snapshot of manifest-listed real-content seed-data paths. */
export function listRealContentSourcePaths(): string[] {
  return [...realContentManifest.paths];
}

/**
 * Refuse a speaker-company attribution that is not on the fictional
 * allowlist. Null/empty is allowed (no attribution). When `bio` is
 * provided, refuse real-employer mentions in the text as well.
 *
 * Invented fixtures only (Space Jam, Orbital Summit, demo shop-window,
 * invented 2027). Must not be used for sourced archive content (#1469).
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
 * Allow a company (and optional bio) write because of provenance: the
 * `sourcePath` must be listed in `src/lib/seed-real-content-manifest.json`
 * AND each non-empty value must occur as a string in that file
 * byte-for-byte (the exact value that will be persisted — no trim
 * blessing). Unlisted, missing, blank, absolute, prefixed, or
 * differently-normalized paths throw (fail closed). A listed path is
 * not enough — invented values (e.g. `Seed Speaker Co (<slug>)`) and
 * whitespace-padded variants of a listed string are refused even when
 * the caller names a manifest file. Empty/null values are no
 * attribution and pass once the path itself is listed. The fictional-
 * company allowlist is not used here — that is the job of
 * `assertSeedSpeakerCompanyAllowed` on invented-fixture paths.
 * Source JSON is re-read on every lookup; a missing, unreadable, or
 * malformed file refuses rather than serving a stale copy.
 *
 * Coerces `value` once, compares that form byte-for-byte against the
 * source, and returns the same form (`null` when the compared form is
 * no attribution) — not a second coercion of the input. Writing the
 * input instead of the return is what this return exists to make
 * impossible. The optional `bio` is coerced once the same way and
 * checked against the same source. Bios and descriptions that must
 * be persisted use `assertRealArchiveTextAllowed` with the same shape.
 *
 * Local seeding only: the ordinary after-read / before-write race is
 * accepted — the source file is not locked between this lookup and the
 * caller's write.
 */
export function assertRealArchiveCompanyAllowed(
  value: string | null | undefined,
  options?: {
    sourcePath?: string | null;
    label?: string;
    bio?: string | null;
  }
): string | null {
  const exact = exactPersistedText(value);
  const sourcePath = asTrimmedText(options?.sourcePath);
  const where = options?.label ? ` (${options.label})` : "";
  if (!sourcePath || !REAL_CONTENT_SOURCE_PATHS.has(sourcePath)) {
    throw new Error(
      `Refusing to seed real-archive speaker company${where}: ` +
        `sourcePath ${sourcePath ? JSON.stringify(sourcePath) : "(missing)"} ` +
        `is not listed in ${REAL_CONTENT_MANIFEST_REL}. ` +
        `Real employer names are allowed only from manifest-listed seed-data paths (#1469).`
    );
  }
  const strings = stringsInListedRealContentSource(sourcePath);
  if (!exactValueOccursInSourceStrings(exact, strings)) {
    throw new Error(
      `Refusing to seed real-archive speaker company${where}: ` +
        `${JSON.stringify(exact ?? "")} does not occur in ${sourcePath}. ` +
        `Real employer names are allowed only as values present in a manifest-listed seed-data file (#1469).`
    );
  }
  if (options?.bio !== undefined) {
    const exactBio = exactPersistedText(options.bio);
    if (!exactValueOccursInSourceStrings(exactBio, strings)) {
      throw new Error(
        `Refusing to seed real-archive speaker bio${where}: ` +
          `text does not occur in ${sourcePath}. ` +
          `Archive bios are allowed only as values present in a manifest-listed seed-data file (#1469).`
      );
    }
  }
  return exact;
}

/**
 * Same provenance shape as `assertRealArchiveCompanyAllowed` for archive
 * bio / description writes: listed `sourcePath`, one coercion of the
 * value, byte-for-byte occurrence of that form, and the return is that
 * same compared form (`null` for nullish / whitespace-only). Kind only
 * affects the refuse message. Re-reads the source on every call; no cache.
 *
 * Local seeding only: the ordinary after-read / before-write race is
 * accepted — the source file is not locked between this lookup and the
 * caller's write.
 */
export function assertRealArchiveTextAllowed(
  value: string | null | undefined,
  options?: {
    sourcePath?: string | null;
    label?: string;
    kind?: "bio" | "description";
  }
): string | null {
  const kind = options?.kind ?? "bio";
  const exact = exactPersistedText(value);
  const sourcePath = asTrimmedText(options?.sourcePath);
  const where = options?.label ? ` (${options.label})` : "";
  if (!sourcePath || !REAL_CONTENT_SOURCE_PATHS.has(sourcePath)) {
    throw new Error(
      `Refusing to seed real-archive speaker ${kind}${where}: ` +
        `sourcePath ${sourcePath ? JSON.stringify(sourcePath) : "(missing)"} ` +
        `is not listed in ${REAL_CONTENT_MANIFEST_REL}. ` +
        `Real employer names are allowed only from manifest-listed seed-data paths (#1469).`
    );
  }
  const strings = stringsInListedRealContentSource(sourcePath);
  if (!exactValueOccursInSourceStrings(exact, strings)) {
    throw new Error(
      `Refusing to seed real-archive speaker ${kind}${where}: ` +
        `text does not occur in ${sourcePath}. ` +
        (kind === "description"
          ? `Archive descriptions are allowed only as values present in a manifest-listed seed-data file (#1469).`
          : `Archive bios are allowed only as values present in a manifest-listed seed-data file (#1469).`)
    );
  }
  return exact;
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
