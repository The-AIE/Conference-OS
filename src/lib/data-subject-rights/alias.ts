/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createHash, createHmac, randomBytes } from 'node:crypto';
import { normalizeSubjectEmail } from './email-identity';
export { normalizeSubjectEmail, isValidSubjectEmail } from './email-identity';

import { findIdsByLowerEmail } from './email-lookup';

/**
 * Keyed subject aliases and the erasure ledger key (#409).
 *
 * New aliases are HMAC-SHA256 under DATA_SUBJECT_ERASURE_KEY, truncated so
 * the mailbox still fits a 64-character local part. The unsalted 12-hex
 * alias remains recognizable so rows erased before this key are still found.
 * Nothing here falls back to that unsalted digest when the key is missing.
 */

export const ERASED_EMAIL_DOMAIN = 'erased.invalid';

export const DATA_SUBJECT_ERASURE_KEY_ENV = 'DATA_SUBJECT_ERASURE_KEY';

const HMAC_LOCAL_HEX = 32;
const LEDGER_PREFIX = 'dsr1.';
const MIN_KEY_BYTES = 32;

const ERASED_ALIAS =
  /^erased\+([0-9a-f]{12}|[0-9a-f]{32})(?:\.([0-9a-f]{16}))?@erased\.invalid$/;

/**
 * Why `value` cannot be the erasure key. Null means the trimmed value is
 * usable. A missing or blank value is reported here so callers can keep an
 * unset variable optional; erasure itself still throws on that result.
 */
export function erasureKeyRejection(value: string | undefined): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return `${DATA_SUBJECT_ERASURE_KEY_ENV} is not set; erasure cannot run`;
  }
  const key = value.trim();
  const hex = /^[0-9a-fA-F]+$/.test(key);
  const bytes = hex ? Math.floor(key.length / 2) : Buffer.byteLength(key, 'utf8');
  if (bytes < MIN_KEY_BYTES) {
    return `${DATA_SUBJECT_ERASURE_KEY_ENV} is shorter than ${MIN_KEY_BYTES} bytes (${hex ? 'decoded hex' : 'UTF-8'}); use at least 64 hex characters or 32 UTF-8 bytes; erasure cannot run`;
  }
  if (hex && key.length % 2 !== 0) {
    return `${DATA_SUBJECT_ERASURE_KEY_ENV} must contain complete hex byte pairs; erasure cannot run`;
  }
  return null;
}

/**
 * Server secret for aliases and the ledger. A missing, blank, or short
 * value throws. Callers must not treat that throw as "no alias".
 */
export function erasureKeyBytes(): Buffer {
  const raw = process.env[DATA_SUBJECT_ERASURE_KEY_ENV];
  const problem = erasureKeyRejection(raw);
  if (problem) throw new Error(problem);
  const key = (raw ?? '').trim();
  if (/^[0-9a-fA-F]+$/.test(key)) return Buffer.from(key, 'hex');
  return Buffer.from(key, 'utf8');
}

const ERASED_CAPABILITY = /^erased\.[0-9a-f]{64}$/;

/** True when a capability was already replaced with an unguessable erasure token. */
export function isErasedCapability(value: string): boolean {
  return ERASED_CAPABILITY.test(value);
}

/** Fresh capability token. Not derived from the row id. */
export function freshErasedCapability(): string {
  return `erased.${randomBytes(32).toString('hex')}`;
}

function keyedHex(purpose: string, value: string): string {
  return createHmac('sha256', erasureKeyBytes())
    .update(`${purpose}\0${value}`, 'utf8')
    .digest('hex');
}

/** Unsalted alias written before the keyed digest. Lookup only; never a new write. */
export function legacyAnonymizeEmail(email: string): string {
  const normalized = normalizeSubjectEmail(email);
  const digest = createHash('sha256').update(normalized).digest('hex').slice(0, 12);
  return `erased+${digest}@${ERASED_EMAIL_DOMAIN}`;
}

export function legacyErasureHash(email: string): string {
  const canonical = legacyAnonymizeEmail(email);
  const match = /^erased\+([0-9a-f]{12})@erased\.invalid$/.exec(canonical);
  if (!match?.[1]) {
    throw new Error('legacyAnonymizeEmail did not return the unsalted alias');
  }
  return match[1];
}

/**
 * Keyed mailbox for a live address. Does not short-circuit an address that
 * is already an alias: callers check `isAnonymizedEmail` and keep that
 * mailbox. Re-hashing an alias is a different mailbox and must not be used
 * as a lookup expansion.
 */
export function anonymizeEmail(email: string): string {
  const normalized = normalizeSubjectEmail(email);
  const digest = keyedHex('alias', normalized).slice(0, HMAC_LOCAL_HEX);
  return `erased+${digest}@${ERASED_EMAIL_DOMAIN}`;
}

export function isAnonymizedEmail(email: string): boolean {
  return ERASED_ALIAS.test(normalizeSubjectEmail(email));
}

export function parseErasedAlias(
  email: string,
): { kind: 'legacy' | 'keyed' | 'derived'; hash: string } | null {
  const match = ERASED_ALIAS.exec(normalizeSubjectEmail(email));
  if (!match?.[1]) return null;
  if (match[2]) return { kind: 'derived', hash: match[1] };
  return { kind: match[1].length === HMAC_LOCAL_HEX ? 'keyed' : 'legacy', hash: match[1] };
}

/** Subject prefix embedded in `anonymizeEmail` (keyed, 32 hex). */
export function subjectErasureHash(email: string): string {
  const canonical = anonymizeEmail(email);
  const match = /^erased\+([0-9a-f]{32})@erased\.invalid$/.exec(canonical);
  if (!match?.[1]) {
    throw new Error('anonymizeEmail did not return the keyed erased mailbox');
  }
  return match[1];
}

/**
 * Original address plus the keyed alias plus the unsalted alias.
 * An address that is already an erased alias stays exact: it is not hashed
 * again and it does not expand to other subjects.
 */
export function subjectEmailLookupValues(subjectEmail: string): string[] {
  const email = normalizeSubjectEmail(subjectEmail);
  if (isAnonymizedEmail(email)) return [email];
  const keyed = anonymizeEmail(email);
  const legacy = legacyAnonymizeEmail(email);
  return keyed === legacy ? [email, keyed] : [email, keyed, legacy];
}

const VOLUNTEER_ALIAS_SUFFIX_LENGTH = 16;

/**
 * Per-profile mailbox. The prefix matches `anonymizeEmail`. The suffix is
 * a keyed digest of the profile id so two profiles do not share
 * `(eventId, emailNormalized)`. An already-anonymized profile keeps its
 * stored mailbox, including an unsalted one.
 */
export function volunteerErasedAlias(subjectEmail: string, profileId: string): string {
  const hash = subjectErasureHash(subjectEmail);
  const suffix = keyedHex('volunteer-profile', profileId).slice(
    0,
    VOLUNTEER_ALIAS_SUFFIX_LENGTH,
  );
  return `erased+${hash}.${suffix}@${ERASED_EMAIL_DOMAIN}`;
}

export function isLedgerKey(value: string): boolean {
  return /^dsr1\.[0-9a-f]{64}$/.test(normalizeSubjectEmail(value));
}

/**
 * Deterministic ledger reference for a subject address. The same address
 * always produces the same key, so a later request can find earlier rows.
 * An already-keyed value is returned unchanged.
 */
export function subjectLedgerKey(email: string): string {
  const normalized = normalizeSubjectEmail(email);
  if (isLedgerKey(normalized)) return normalized;
  return `${LEDGER_PREFIX}${keyedHex('ledger', normalized)}`;
}

/** Account claims deliberately cannot collide with address ledger references. */
export function accountErasureKey(clerkId: string): string | null {
  if (!/^user_[A-Za-z0-9_-]+$/.test(clerkId) || clerkId.length > 128) return null;
  return `dsa1.${keyedHex('active-account', clerkId)}`;
}

/** Provider IDs and fixed operator sentinels are evidence; display names are not. */
export function processActor(value: string | null): string {
  if (value === null) return 'unknown';
  if (typeof value !== 'string' || value.length > 128 || !/^(?:user_[A-Za-z0-9_-]+|admin(?:_[A-Za-z0-9_-]+)?|unknown)$/.test(value)) {
    throw new Error('Invalid process operator identifier');
  }
  return value;
}

/** Historical malformed display names are scrubbed, never accepted as new operators. */
export function historicalProcessActor(value: string | null | undefined): string {
  try { return processActor(value ?? null); }
  catch { return 'unknown'; } // Historical identity is unavailable; do not invent attribution.
}

export const COPIED_IDENTITY_RETENTION_NOTE = "COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned registration were left unchanged and excluded from export. A registration link alone does not prove that these records belong to the subject.";
export const PHONE_ONLY_RETENTION_NOTE = "PHONE_ONLY_ROWS_RETAINED: Rows matched only by a supplied phone number were left unchanged. If these rows belong to the subject, resubmit with their address after the person verifies it.";
/** Closed note formats emitted by the ledger writers; numeric slots contain counts only. */
export const FIXED_REQUEST_NOTES: readonly (string | RegExp)[] = [
  "PHONE_ONLY_ROWS_RETAINED: Rows matched only by a supplied phone number were left unchanged. If these rows belong to the subject, resubmit with their address after the person verifies it. UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED: This erasure observed an address-matched registration or CFP submission linked to an account not verified for this request. Address-matched data was erased. Account-keyed rows under other addresses, if any, were outside this erasure's scope. Submit the erasure as the operator for an accepted, verified mailbox of the linked account. An anonymized alias cannot be verified; use a real mailbox of that account. If no mailbox is verified, ask the subject to verify one in the identity provider first. If this screen rejects it, try another verified mailbox of the same account; if none is accepted, stop and escalate. Retrying an unverified address or alias leaves any account-keyed rows under other addresses outside scope. COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned registration were left unchanged and excluded from export. A registration link alone does not prove that these records belong to the subject.",
  "PHONE_ONLY_ROWS_RETAINED: Rows matched only by a supplied phone number were left unchanged. If these rows belong to the subject, resubmit with their address after the person verifies it. UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY: the identity provider returned an unsupported account identifier; account-wide erasure requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure. COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned registration were left unchanged and excluded from export. A registration link alone does not prove that these records belong to the subject.",
  "PHONE_ONLY_ROWS_RETAINED: Rows matched only by a supplied phone number were left unchanged. If these rows belong to the subject, resubmit with their address after the person verifies it. UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY: The identity provider returned an unsupported account identifier for the submitted address; erasing rows keyed to that identifier requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure. Check whether any retained rows belong to a different linked account with a supported identifier. If so, submit the erasure as the operator for an accepted, verified mailbox of that account. If no mailbox is verified, ask the subject to verify one first; if this screen accepts none of its verified mailboxes, stop and escalate. COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned registration were left unchanged and excluded from export. A registration link alone does not prove that these records belong to the subject.",
  "PHONE_ONLY_ROWS_RETAINED: Rows matched only by a supplied phone number were left unchanged. If these rows belong to the subject, resubmit with their address after the person verifies it. COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned registration were left unchanged and excluded from export. A registration link alone does not prove that these records belong to the subject.",
  "UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED: This erasure observed an address-matched registration or CFP submission linked to an account not verified for this request. Address-matched data was erased. Account-keyed rows under other addresses, if any, were outside this erasure's scope. Submit the erasure as the operator for an accepted, verified mailbox of the linked account. An anonymized alias cannot be verified; use a real mailbox of that account. If no mailbox is verified, ask the subject to verify one in the identity provider first. If this screen rejects it, try another verified mailbox of the same account; if none is accepted, stop and escalate. Retrying an unverified address or alias leaves any account-keyed rows under other addresses outside scope. COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned registration were left unchanged and excluded from export. A registration link alone does not prove that these records belong to the subject.",
  "UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY: the identity provider returned an unsupported account identifier; account-wide erasure requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure. COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned registration were left unchanged and excluded from export. A registration link alone does not prove that these records belong to the subject.",
  "UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY: The identity provider returned an unsupported account identifier for the submitted address; erasing rows keyed to that identifier requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure. Check whether any retained rows belong to a different linked account with a supported identifier. If so, submit the erasure as the operator for an accepted, verified mailbox of that account. If no mailbox is verified, ask the subject to verify one first; if this screen accepts none of its verified mailboxes, stop and escalate. COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned registration were left unchanged and excluded from export. A registration link alone does not prove that these records belong to the subject.",
  "Erasure completed (already anonymized; idempotent no-op). COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned registration were left unchanged and excluded from export. A registration link alone does not prove that these records belong to the subject.",
  "Erasure completed (no matching records; no-op). COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned registration were left unchanged and excluded from export. A registration link alone does not prove that these records belong to the subject.",
  "Erasure completed after catalog verification. COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned registration were left unchanged and excluded from export. A registration link alone does not prove that these records belong to the subject.",

  'PHONE_ONLY_ROWS_RETAINED: Rows matched only by a supplied phone number were left unchanged. If these rows belong to the subject, resubmit with their address after the person verifies it. UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED: Submit the erasure as the operator for an accepted, verified mailbox of the linked account. An anonymized alias cannot be verified; use a real mailbox of that account. If no mailbox is verified, ask the subject to verify one in the identity provider first. If this screen rejects it, try another verified mailbox of the same account; if none is accepted, stop and escalate. Retrying an unverified address or alias leaves any account-keyed rows under other addresses outside scope.',
  "PHONE_ONLY_ROWS_RETAINED: Rows matched only by a supplied phone number were left unchanged. If these rows belong to the subject, resubmit with their address after the person verifies it. UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED: This erasure observed an address-matched registration or CFP submission linked to an account not verified for this request. Address-matched data was erased. Account-keyed rows under other addresses, if any, were outside this erasure's scope. Submit the erasure as the operator for an accepted, verified mailbox of the linked account. An anonymized alias cannot be verified; use a real mailbox of that account. If no mailbox is verified, ask the subject to verify one in the identity provider first. If this screen rejects it, try another verified mailbox of the same account; if none is accepted, stop and escalate. Retrying an unverified address or alias leaves any account-keyed rows under other addresses outside scope.",
  'PHONE_ONLY_ROWS_RETAINED: Rows matched only by a supplied phone number were left unchanged. If these rows belong to the subject, resubmit with their address after the person verifies it. UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY: the identity provider returned an unsupported account identifier; account-wide erasure requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure.',
  'PHONE_ONLY_ROWS_RETAINED: Rows matched only by a supplied phone number were left unchanged. If these rows belong to the subject, resubmit with their address after the person verifies it. UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY: The identity provider returned an unsupported account identifier for the submitted address; erasing rows keyed to that identifier requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure. Check whether any retained rows belong to a different linked account with a supported identifier. If so, submit the erasure as the operator for an accepted, verified mailbox of that account. If no mailbox is verified, ask the subject to verify one first; if this screen accepts none of its verified mailboxes, stop and escalate.',
  'ERASURE_TRANSACTION_TIMEOUT',
  PHONE_ONLY_RETENTION_NOTE, 'PHONE_ONLY_ROWS_RETAINED',
  'Historical request evidence retained; personal details removed.',
  'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED', 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY',
  'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY',
  'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED: Submit the erasure as the operator for an accepted, verified mailbox of the linked account. An anonymized alias cannot be verified; use a real mailbox of that account. If no mailbox is verified, ask the subject to verify one in the identity provider first. If this screen rejects it, try another verified mailbox of the same account; if none is accepted, stop and escalate. Retrying an unverified address or alias leaves any account-keyed rows under other addresses outside scope.',
  "UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED: This erasure observed an address-matched registration or CFP submission linked to an account not verified for this request. Address-matched data was erased. Account-keyed rows under other addresses, if any, were outside this erasure's scope. Submit the erasure as the operator for an accepted, verified mailbox of the linked account. An anonymized alias cannot be verified; use a real mailbox of that account. If no mailbox is verified, ask the subject to verify one in the identity provider first. If this screen rejects it, try another verified mailbox of the same account; if none is accepted, stop and escalate. Retrying an unverified address or alias leaves any account-keyed rows under other addresses outside scope.",
  'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY: The identity provider returned an unsupported account identifier for the submitted address; erasing rows keyed to that identifier requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure. Check whether any retained rows belong to a different linked account with a supported identifier. If so, submit the erasure as the operator for an accepted, verified mailbox of that account. If no mailbox is verified, ask the subject to verify one first; if this screen accepts none of its verified mailboxes, stop and escalate.',
  'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY: the identity provider returned an unsupported account identifier; account-wide erasure requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure.',
  'Erasure in progress', 'Export in progress', 'Export completed.', 'ERASURE_FAILED', 'EXPORT_FAILED', 'EXPORT_ROW_LIMIT_EXCEEDED',
  'ERASURE_VERIFICATION_INCOMPLETE', 'ERASURE_ROW_LIMIT_EXCEEDED', 'Erasure completed after catalog verification.',
  'Volunteer waiver acceptance requires manual review before erasure',
  'A volunteer waiver was found after erasure writes were committed; manual review required; erasure is partially applied.',
  'Erasure completed (no matching records; no-op).',
  'Erasure completed (already anonymized; idempotent no-op).',
  'ERR_JOB_004: stale PROCESSING request retired before an admin retry; completion was not verified.',
  /^Erasure completed: anonymized [0-9]+ registration\(s\), [0-9]+ scholarship app\(s\), [0-9]+ virtual reg\(s\), [0-9]+ order\(s\), [0-9]+ CFP submission\(s\), [0-9]+ volunteer profile\(s\), [0-9]+ volunteer benefit grant\(s\)\.$/,
  /^Export completed: [0-9]+ registration\(s\), [0-9]+ scholarship app\(s\), [0-9]+ virtual reg\(s\), [0-9]+ order\(s\), [0-9]+ CFP submission\(s\), [0-9]+ volunteer profile\(s\), [0-9]+ volunteer benefit grant\(s\), [0-9]+ volunteer waiver acceptance\(s\)\.$/,
  /^ERR_JOB_004: watchdog flagged stale PROCESSING after [0-9]+ minute\(s\). Admin may re-trigger; erasure is skip-if-redacted idempotent. Watchdog never marks COMPLETED\.$/,
];

export function isFixedRequestNote(value: string | null | undefined): value is string {
  return typeof value === 'string' && FIXED_REQUEST_NOTES.some(note =>
    typeof note === 'string' ? value === note : note.test(value));
}

type LedgerRow = {
  id: string;
  subjectEmail: string;
  status: string;
  type: string;
  updatedAt?: Date;
  notes?: string | null;
  resultUrl?: string | null;
  requestedByClerkId?: string | null;
};

type LedgerEmailMatch =
  | string
  | { equals: string; mode: 'insensitive' };

type LedgerWhere =
  | { OR: Array<{ subjectEmail: LedgerEmailMatch }> }
  | { id: { in: string[] } };

type LedgerDb = {
  dataSubjectRequest: {
    findMany: (args: { where: LedgerWhere }) => Promise<LedgerRow[]>;
    update?: (args: {
      where: { id: string; updatedAt: Date; subjectEmail: string; status: string };
      data: { subjectEmail: string; updatedAt?: Date; notes: string; resultUrl: null; requestedByClerkId: string };
    }) => Promise<unknown>;
  };
};

async function readLedger(db: LedgerDb, where: LedgerWhere): Promise<LedgerRow[]> {
  const findMany = db?.dataSubjectRequest?.findMany;
  if (typeof findMany !== 'function') {
    throw new Error(
      'duplicate detection cannot read DataSubjectRequest; refusing to treat the subject as new',
    );
  }
  const rows = await findMany({ where });
  if (!Array.isArray(rows)) {
    throw new Error(
      'DataSubjectRequest.findMany did not return a list; refusing to treat the subject as new',
    );
  }
  return rows;
}

function assertLedgerRow(row: LedgerRow): void {
  if (!row || typeof row.id !== 'string' || typeof row.subjectEmail !== 'string') {
    throw new Error(
      'DataSubjectRequest row has no id or subjectEmail; refusing to continue',
    );
  }
}

/**
 * Ledger ids for this address. `lower(subjectEmail)` outside a write
 * transaction. A client without `$queryRaw` keeps the mock OR lookup.
 */
export async function discoverLedgerIds(db: LedgerDb, email: string): Promise<string[]> {
  const plain = normalizeSubjectEmail(email);
  const key = subjectLedgerKey(plain);
  const raw = await findIdsByLowerEmail(db, 'DataSubjectRequest', 'subjectEmail', [plain, key]);
  if (raw !== null) return raw;
  const rows = await readLedger(db, {
    OR: [
      { subjectEmail: key },
      { subjectEmail: { equals: plain, mode: 'insensitive' } },
    ],
  });
  for (const row of rows) assertLedgerRow(row);
  return rows.map((row) => row.id);
}

/** The same canonical ledger predicate drives both writes and verification. */
export function canonicalLedgerDelta(row: LedgerRow, email: string): Record<string, never> | { subjectEmail: string; notes: string; resultUrl: null; requestedByClerkId: string } {
  assertLedgerRow(row);
  const key = subjectLedgerKey(email);
  if (row.subjectEmail !== key && normalizeSubjectEmail(row.subjectEmail) !== normalizeSubjectEmail(email)) throw new Error('DataSubjectRequest ownership changed; refusing rewrite');
  if (!['ERASURE', 'EXPORT'].includes(row.type) || !['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED'].includes(row.status) ||
      !(row.updatedAt instanceof Date) || !Number.isFinite(row.updatedAt.getTime())) throw new Error('Invalid historical request evidence');
  // Active workers own their metadata; unsafe active evidence cannot verify clean.
  const notes = row.subjectEmail === key && isFixedRequestNote(row.notes) ? row.notes : 'Historical request evidence retained; personal details removed.';
  const requestedByClerkId = historicalProcessActor(row.requestedByClerkId);
  if (row.subjectEmail === key && row.notes === notes && row.resultUrl === null && row.requestedByClerkId === requestedByClerkId) return {};
  return { subjectEmail: key, notes, resultUrl: null, requestedByClerkId };
}

/**
 * Key and scrub attributable ledger rows already discovered. Reads and updates by
 * primary key only. Comparison is trimmed and lowercased, so
 * `ADA@example.com` matches `ada@example.com`.
 */
export async function rewriteDiscoveredLedger(
  db: LedgerDb, email: string, ids: readonly string[],
): Promise<LedgerRow[]> {
  erasureKeyBytes();
  if (ids.length === 0) return [];
  const plain = normalizeSubjectEmail(email);
  const key = subjectLedgerKey(plain);
  const allowed = new Set(ids);
  const rows: LedgerRow[] = [];
  const sorted = [...allowed].sort();
  for (let offset = 0; offset < sorted.length; offset += 100) rows.push(...await readLedger(db, { id: { in: sorted.slice(offset, offset + 100) } }));
  const update = db.dataSubjectRequest.update;
  const kept: LedgerRow[] = [];
  for (let row of rows) {
    assertLedgerRow(row);
    if (!allowed.has(row.id)) continue;
    // Compare-and-swap keeps housekeeping from overwriting concurrent progress.
    // Re-read conflicts so the plaintext row is still rewritten; fail closed
    // under sustained contention rather than returning an unrewritten ledger.
    for (let attempt = 0; ; attempt += 1) {
      if (normalizeSubjectEmail(row.subjectEmail) !== plain && row.subjectEmail !== key) {
        throw new Error('DataSubjectRequest ownership changed; refusing to rewrite');
      }
      if (!['ERASURE', 'EXPORT'].includes(row.type) || !['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED'].includes(row.status)) {
        throw new Error('Invalid historical request evidence');
      }
      if (!(row.updatedAt instanceof Date) || !Number.isFinite(row.updatedAt.getTime())) {
        throw new Error('DataSubjectRequest row has no valid updatedAt; refusing to rewrite');
      }
      // An active worker owns all of its evidence, including its progress clock.
      if (row.status === 'PROCESSING') { kept.push(row); break; }
      const delta = canonicalLedgerDelta(row, plain);
      if (!Object.keys(delta).length) { kept.push(row); break; }
      const { notes, requestedByClerkId } = delta;
      if (typeof update !== 'function') {
        throw new Error('duplicate detection cannot rewrite a plaintext ledger row; refusing to continue');
      }
      try {
        await update({
          where: { id: row.id, updatedAt: row.updatedAt, subjectEmail: row.subjectEmail, status: row.status },
          data: { subjectEmail: key, updatedAt: row.updatedAt, notes, resultUrl: null, requestedByClerkId },
        });
        kept.push({ ...row, subjectEmail: key, notes, resultUrl: null, requestedByClerkId });
        break;
      } catch (error) {
        if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'P2025') throw error;
        if (attempt >= 4) throw new Error('DataSubjectRequest ledger rewrite conflicted repeatedly; retry the request');
        const fresh = await readLedger(db, { id: { in: [row.id] } });
        const latest = fresh.find((candidate) => candidate.id === row.id);
        if (!latest) break; // Concurrent deletion leaves no plaintext row to rewrite.
        assertLedgerRow(latest);
        row = latest;
      }
    }
  }
  return kept;
}

/** Discover ledger ids, then scrub attributable rows by primary key. */
export async function claimSubjectLedger(
  db: LedgerDb, email: string,
): Promise<LedgerRow[]> {
  return rewriteDiscoveredLedger(db, email, await discoverLedgerIds(db, email));
}
