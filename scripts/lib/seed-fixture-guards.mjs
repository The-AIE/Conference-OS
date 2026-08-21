/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Node-runnable twin of src/lib/seed-fixture-guards.ts for .mjs seed/import
 * writers (they cannot import the TypeScript module under bare `node`).
 *
 * Reads the same JSON allowlist. Keep behavior in lockstep with the TS file;
 * tests fail if this module is not the one dominating .mjs writes.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const allowlist = JSON.parse(
  fs.readFileSync(
    path.join(here, "../../src/lib/seed-fictional-company-allowlist.json"),
    "utf8"
  )
);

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
  return name.trim().toLowerCase().replace(/\s+/g, " ");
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
  const sample = String(text).trim();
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
