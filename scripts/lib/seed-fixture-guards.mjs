/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Node-runnable twin of src/lib/seed-fixture-guards.ts for .mjs seed/import
 * writers (they cannot import the TypeScript module under bare `node`).
 *
 * Reads the same JSON allowlist and real-content manifest. Keep behavior
 * in lockstep with the TS file; tests fail if this module is not the one
 * dominating .mjs writes.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, "../..");
const allowlist = JSON.parse(
  fs.readFileSync(
    path.join(here, "../../src/lib/seed-fictional-company-allowlist.json"),
    "utf8"
  )
);
const realContentManifest = JSON.parse(
  fs.readFileSync(
    path.join(here, "../../src/lib/seed-real-content-manifest.json"),
    "utf8"
  )
);

/** Repo-relative path of the real-content seed-data manifest (#1469). */
export const REAL_CONTENT_MANIFEST_REL =
  "src/lib/seed-real-content-manifest.json";

const REAL_CONTENT_SOURCE_PATHS = new Set(realContentManifest.paths);

/**
 * Canonical string contract shared with the TS twin: nullish → empty,
 * otherwise `String(...).trim()`.
 *
 * Used for path keys and allowlist lookups — not for archive value
 * provenance, which is byte-for-byte against the JSON source.
 */
function asTrimmedText(value) {
  if (value == null) return "";
  return String(value).trim();
}

function collectJsonStrings(value, out) {
  if (typeof value === "string") {
    out.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectJsonStrings(item, out);
    return;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) {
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
function exactPersistedText(value) {
  if (value == null) return null;
  const raw = String(value);
  if (!raw.trim()) return null;
  return raw;
}

function stringsInListedRealContentSource(sourcePath) {
  const abs = path.resolve(REPO_ROOT, sourcePath);
  const rel = path.relative(REPO_ROOT, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(
      `Refusing to read real-content source ${JSON.stringify(sourcePath)}: ` +
        `resolved path is outside the repository.`
    );
  }
  let raw;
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
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(
      `Refusing to read real-content source ${JSON.stringify(sourcePath)}: ` +
        `file is not valid JSON.`
    );
  }
  const strings = new Set();
  collectJsonStrings(parsed, strings);
  return strings;
}

/**
 * `exact` is already the persist form from `exactPersistedText`. Null
 * is no attribution. Does not coerce again.
 */
function exactValueOccursInSourceStrings(exact, strings) {
  if (exact == null) return true;
  return strings.has(exact);
}

const ALLOWED_EXACT = new Set(
  allowlist.allowedExact.map((name) => normalizeCompanyKey(name))
);
const ALLOWED_PREFIX = normalizeCompanyKey(allowlist.allowedPrefix);
const SEED_SPEAKER_CO_RE = /^seed speaker co \([a-z0-9][a-z0-9-]*\)$/;
const BIO_BLOCKED_NAMES = [...new Set(allowlist.bioBlockedNames)].sort(
  (a, b) => b.length - a.length
);
const BIO_BLOCKED_PATTERNS = BIO_BLOCKED_NAMES.map((name) => ({
  name,
  pattern: companyNamePattern(name),
}));

export function normalizeCompanyKey(name) {
  return asTrimmedText(name).toLowerCase().replace(/\s+/g, " ");
}

function companyNamePattern(name) {
  const escaped = name
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\s+/g, "\\s+");
  return new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "i");
}

export function isAllowedSeedCompanyName(name) {
  if (name == null) return true;
  const key = normalizeCompanyKey(name);
  if (!key) return true;
  if (ALLOWED_EXACT.has(key)) return true;
  if (key.startsWith(ALLOWED_PREFIX) && SEED_SPEAKER_CO_RE.test(key)) {
    return true;
  }
  return false;
}

export function isRealCompanyName(name) {
  if (name == null) return false;
  const key = normalizeCompanyKey(name);
  if (!key) return false;
  return !isAllowedSeedCompanyName(name);
}

export function seedTextContainsRealCompany(text) {
  if (text == null) return false;
  const sample = asTrimmedText(text);
  if (!sample) return false;
  return BIO_BLOCKED_PATTERNS.some(({ pattern }) => pattern.test(sample));
}

export function isPurchasableSeedTicketType(ticket, now = new Date()) {
  if (!Number.isFinite(ticket.price) || ticket.price > 0) return true;
  const startsAt = ticket.saleStartsAt ?? null;
  const endsAt = ticket.saleEndsAt ?? null;
  if (startsAt == null && endsAt == null) return true;
  if (endsAt != null && endsAt.getTime() < now.getTime()) return false;
  return true;
}

function defaultExit(code) {
  process.exit(code);
}

function refuse(message, exitFn) {
  // eslint-disable-next-line no-console -- fail-closed seed operator message
  console.error(message);
  exitFn(1);
}

export function assertSeedSpeakerCompanyAllowed(company, options = {}) {
  const exitFn = options.exitFn ?? defaultExit;
  const where = options.label ? ` (${options.label})` : "";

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

  if (seedTextContainsRealCompany(options.bio)) {
    refuse(
      `\n🛑 Refusing to seed speaker bio${where}: text names a real company.\n` +
        `   Seed fixtures must not mention real employers in speakerBio ` +
        `(#1425).\n`,
      exitFn
    );
  }
}

export function assertSeedSpeakerRecordsAllowed(records, options = {}) {
  for (const [index, record] of records.entries()) {
    const label = options.label
      ? `${options.label} [${index}]`
      : `record[${index}]`;
    assertSeedSpeakerCompanyAllowed(record.company, {
      label,
      bio: record.bio,
      exitFn: options.exitFn,
    });
  }
}

export function isListedRealContentSourcePath(sourcePath) {
  const key = asTrimmedText(sourcePath);
  if (!key) return false;
  return REAL_CONTENT_SOURCE_PATHS.has(key);
}

export function listRealContentSourcePaths() {
  return [...realContentManifest.paths];
}

/**
 * Allow a company (and optional bio) write because of provenance: the
 * `sourcePath` must be listed in src/lib/seed-real-content-manifest.json
 * AND each non-empty value must occur as a string in that file
 * byte-for-byte (the exact value that will be persisted — no trim
 * blessing). Unlisted, missing, blank, absolute, prefixed, or
 * differently-normalized paths throw (fail closed). A listed path is
 * not enough — invented values (e.g. `Seed Speaker Co (<slug>)`) and
 * whitespace-padded variants of a listed string are refused even when
 * the caller names a manifest file. Empty/null values are no
 * attribution and pass once the path itself is listed. Invented-fixture
 * writes must keep using assertSeedSpeakerCompanyAllowed — this helper
 * does not relax that. Source JSON is re-read on every lookup; a
 * missing, unreadable, or malformed file refuses rather than serving a
 * stale copy.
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
export function assertRealArchiveCompanyAllowed(value, options = {}) {
  const exact = exactPersistedText(value);
  const sourcePath = asTrimmedText(options.sourcePath);
  const where = options.label ? ` (${options.label})` : "";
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
  if (options.bio !== undefined) {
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
 * Same provenance shape as assertRealArchiveCompanyAllowed for archive
 * bio / description writes: listed sourcePath, one coercion of the
 * value, byte-for-byte occurrence of that form, and the return is that
 * same compared form (`null` for nullish / whitespace-only). Kind only
 * affects the refuse message. Re-reads the source on every call; no cache.
 *
 * Local seeding only: the ordinary after-read / before-write race is
 * accepted — the source file is not locked between this lookup and the
 * caller's write.
 */
export function assertRealArchiveTextAllowed(value, options = {}) {
  const kind = options.kind ?? "bio";
  const exact = exactPersistedText(value);
  const sourcePath = asTrimmedText(options.sourcePath);
  const where = options.label ? ` (${options.label})` : "";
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
 * Refuse a null/absent provenance-guard return before it reaches a
 * required (non-nullable) column. Callers pass the ALREADY-GUARDED
 * value — this does not invoke the provenance asserts and must not
 * wrap those call expressions. Empty and whitespace-only strings are
 * treated as absent: they are what the guards coerce to null, and
 * they are not a valid persist form for SessionSpeaker.name /
 * Session.title / Sponsor.companyName (#1475).
 */
export function assertRequiredArchiveValue(value, options = {}) {
  const field = options.field ?? "value";
  const sourcePath = asTrimmedText(options.sourcePath);
  const where = options.label ? ` (${options.label})` : "";
  if (value == null || (typeof value === "string" && !value.trim())) {
    throw new Error(
      `Refusing to persist ${field}${where}: this column is required ` +
        `(non-nullable) but the provenance guard returned no attribution. ` +
        `sourcePath ${sourcePath ? JSON.stringify(sourcePath) : "(missing)"}. ` +
        `(#1475)`
    );
  }
  return value;
}

export function assertSeedTicketTypeAllowed(input, options = {}) {
  const exitFn = options.exitFn ?? defaultExit;
  const now = options.now ?? new Date();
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
