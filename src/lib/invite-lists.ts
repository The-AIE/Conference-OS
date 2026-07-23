/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for #2 organizer invitation lists: CSV import, claim tokens
 * (sha256, single-use, raw returned once), funnel counts, and claim
 * availability checks. Free of Prisma so unit tests need no database.
 *
 * Token pattern mirrors src/lib/sponsor-comp-tickets.ts.
 */

import { createHash, randomBytes } from 'node:crypto';

export const INVITEE_STATUSES = [
  'INVITED',
  'OPENED',
  'REGISTERED',
  'SUPPRESSED',
] as const;
export type InviteeStatus = (typeof INVITEE_STATUSES)[number];

/** Default claim link TTL when organizer does not override. */
export const DEFAULT_INVITE_CLAIM_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

const CLAIM_TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeInviteEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidInviteEmail(email: string): boolean {
  const n = normalizeInviteEmail(email);
  return n.length > 0 && n.length <= 320 && EMAIL_RE.test(n);
}

export function hashInviteClaimToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function isInviteClaimTokenShape(token: string): boolean {
  return CLAIM_TOKEN_SHAPE.test(token);
}

/**
 * Issue a one-time claim token. Caller stores only the hash; raw token is
 * returned once for the claim URL / email.
 */
export function issueInviteClaimToken(opts?: {
  expiresAt?: Date | null;
  ttlMs?: number;
  now?: Date;
}): { token: string; tokenHash: string; expiresAt: Date } {
  const token = randomBytes(32).toString('base64url');
  const now = opts?.now ?? new Date();
  const expiresAt =
    opts?.expiresAt ??
    new Date(now.getTime() + (opts?.ttlMs ?? DEFAULT_INVITE_CLAIM_TTL_MS));
  return {
    token,
    tokenHash: hashInviteClaimToken(token),
    expiresAt,
  };
}

export function buildInviteClaimPath(eventSlug: string, rawToken: string): string {
  return `/events/${eventSlug}/invite/${rawToken}`;
}

export function buildInviteClaimUrl(
  eventSlug: string,
  rawToken: string,
  appUrl?: string
): string {
  const base = (
    appUrl ||
    process.env.NEXT_PUBLIC_APP_URL ||
    'http://localhost:3000'
  ).replace(/\/$/, '');
  return `${base}${buildInviteClaimPath(eventSlug, rawToken)}`;
}

export type InviteeCsvRow = {
  email: string;
  name: string | null;
};

/**
 * Parse CSV with `email` and optional `name` columns (header required).
 * Dedupes by normalized email within the list (first occurrence wins).
 * Invalid emails are skipped.
 */
export function parseInviteeCsv(csvText: string): {
  rows: InviteeCsvRow[];
  skippedInvalid: number;
  skippedDuplicate: number;
  totalParsed: number;
} {
  const text = csvText.replace(/^\uFEFF/, '').trim();
  if (!text) {
    return { rows: [], skippedInvalid: 0, skippedDuplicate: 0, totalParsed: 0 };
  }

  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    return { rows: [], skippedInvalid: 0, skippedDuplicate: 0, totalParsed: 0 };
  }

  const headerCells = splitCsvLine(lines[0]!).map((c) => c.trim().toLowerCase());
  let emailIdx = headerCells.findIndex(
    (h) => h === 'email' || h === 'e-mail' || h === 'email address'
  );
  let nameIdx = headerCells.findIndex(
    (h) => h === 'name' || h === 'full name' || h === 'full_name'
  );

  let dataStart = 1;
  // Headerless: first column treated as email when no email header found
  if (emailIdx < 0) {
    if (lines.length === 1 || looksLikeEmail(headerCells[0] ?? '')) {
      emailIdx = 0;
      nameIdx = headerCells.length > 1 ? 1 : -1;
      dataStart = looksLikeEmail(headerCells[0] ?? '') ? 0 : 1;
      if (!looksLikeEmail(headerCells[0] ?? '') && dataStart === 1) {
        // First row was a non-email header without "email" label — skip it,
        // treat col0 as email, col1 as name.
        emailIdx = 0;
        nameIdx = 1;
      }
    } else {
      emailIdx = 0;
      nameIdx = headerCells.length > 1 ? 1 : -1;
    }
  }

  const seen = new Set<string>();
  const rows: InviteeCsvRow[] = [];
  let skippedInvalid = 0;
  let skippedDuplicate = 0;
  let totalParsed = 0;

  for (let i = dataStart; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]!);
    const rawEmail = (cells[emailIdx] ?? '').trim();
    if (!rawEmail) continue;
    totalParsed += 1;
    if (!isValidInviteEmail(rawEmail)) {
      skippedInvalid += 1;
      continue;
    }
    const email = normalizeInviteEmail(rawEmail);
    if (seen.has(email)) {
      skippedDuplicate += 1;
      continue;
    }
    seen.add(email);
    const rawName =
      nameIdx >= 0 ? (cells[nameIdx] ?? '').trim() : '';
    rows.push({
      email,
      name: rawName.length > 0 ? rawName.slice(0, 200) : null,
    });
  }

  return { rows, skippedInvalid, skippedDuplicate, totalParsed };
}

function looksLikeEmail(value: string): boolean {
  return isValidInviteEmail(value);
}

/** Minimal CSV line splitter supporting quoted fields. */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

/**
 * Merge existing list emails with new rows; skip emails already on the list.
 * New rows are already deduped by parseInviteeCsv.
 */
export function filterNewInvitees(
  existingEmails: Iterable<string>,
  candidates: InviteeCsvRow[]
): { toAdd: InviteeCsvRow[]; alreadyOnList: number } {
  const existing = new Set(
    [...existingEmails].map((e) => normalizeInviteEmail(e))
  );
  const toAdd: InviteeCsvRow[] = [];
  let alreadyOnList = 0;
  for (const row of candidates) {
    const email = normalizeInviteEmail(row.email);
    if (existing.has(email)) {
      alreadyOnList += 1;
      continue;
    }
    existing.add(email);
    toAdd.push({ email, name: row.name });
  }
  return { toAdd, alreadyOnList };
}

export type InviteeFunnelInput = {
  status: string;
  suppressed?: boolean;
  invitedAt?: Date | string | null;
  openedAt?: Date | string | null;
  registeredAt?: Date | string | null;
  registrationId?: string | null;
};

export type InviteFunnelCounts = {
  total: number;
  invited: number;
  opened: number;
  registered: number;
  suppressed: number;
  pendingSend: number;
};

/**
 * Funnel counts per list.
 * - total: all invitee rows
 * - invited: has invitedAt (token issued / send attempted) OR status past INVITED
 *   excluding pure pending rows; also counts OPENED/REGISTERED
 * - opened: openedAt set OR status OPENED/REGISTERED (registered implies opened)
 * - registered: status REGISTERED or registrationId/registeredAt set
 * - suppressed: suppressed flag or status SUPPRESSED
 * - pendingSend: not suppressed, no invitedAt, not registered
 */
export function computeInviteFunnel(
  invitees: InviteeFunnelInput[]
): InviteFunnelCounts {
  let invited = 0;
  let opened = 0;
  let registered = 0;
  let suppressed = 0;
  let pendingSend = 0;

  for (const row of invitees) {
    const isSuppressed =
      row.suppressed === true || row.status === 'SUPPRESSED';
    if (isSuppressed) {
      suppressed += 1;
    }

    const isRegistered =
      row.status === 'REGISTERED' ||
      Boolean(row.registrationId) ||
      Boolean(row.registeredAt);
    if (isRegistered) {
      registered += 1;
      opened += 1;
      invited += 1;
      continue;
    }

    const isOpened =
      row.status === 'OPENED' || Boolean(row.openedAt);
    if (isOpened) {
      opened += 1;
      invited += 1;
      continue;
    }

    const wasInvited = Boolean(row.invitedAt) || row.status === 'INVITED';
    // invitedAt is the reliable send marker; status defaults to INVITED before send
    if (row.invitedAt) {
      invited += 1;
      continue;
    }

    if (!isSuppressed && wasInvited && !row.invitedAt) {
      pendingSend += 1;
    } else if (!isSuppressed && !row.invitedAt) {
      pendingSend += 1;
    }
  }

  return {
    total: invitees.length,
    invited,
    opened,
    registered,
    suppressed,
    pendingSend,
  };
}

/**
 * Validate whether a stored invitee may still use the claim page.
 * Returns null when claimable (or openable), else a human error string.
 */
export function inviteClaimUnavailableReason(input: {
  status: string;
  suppressed: boolean;
  claimTokenHash: string | null;
  claimTokenExpiresAt: Date | string | null;
  eventSlug: string;
  expectedEventSlug: string;
  registrationId?: string | null;
  now?: Date;
}): string | null {
  if (input.eventSlug !== input.expectedEventSlug) {
    return 'This claim link is not valid for this event.';
  }
  if (!input.claimTokenHash) {
    return 'This claim link is invalid.';
  }
  if (input.suppressed || input.status === 'SUPPRESSED') {
    return 'This invitation is no longer available.';
  }
  if (
    input.status === 'REGISTERED' ||
    Boolean(input.registrationId)
  ) {
    return 'This invitation has already been used to register.';
  }
  if (input.claimTokenExpiresAt) {
    const expires =
      input.claimTokenExpiresAt instanceof Date
        ? input.claimTokenExpiresAt
        : new Date(input.claimTokenExpiresAt);
    const now = input.now ?? new Date();
    if (expires.getTime() <= now.getTime()) {
      return 'This claim link has expired.';
    }
  }
  return null;
}

/** Invitees eligible for a first send (token issue). */
export function isInviteeEligibleForSend(input: {
  suppressed: boolean;
  status: string;
  invitedAt?: Date | string | null;
  claimTokenHash?: string | null;
}): boolean {
  if (input.suppressed || input.status === 'SUPPRESSED') return false;
  if (input.status === 'REGISTERED') return false;
  // Already invited (token issued) — skip re-send in batch "send invites"
  if (input.invitedAt || input.claimTokenHash) return false;
  return true;
}

export type InviteSendDecision =
  | { action: 'send' }
  | { action: 'suppress'; reason: 'opted_out' | 'already_suppressed' }
  | { action: 'skip'; reason: 'already_invited' | 'registered' | 'invalid_email' };

/**
 * Pure decision for one invitee during send, given opt-out set membership.
 */
export function decideInviteSend(input: {
  email: string;
  suppressed: boolean;
  status: string;
  invitedAt?: Date | string | null;
  claimTokenHash?: string | null;
  optedOutEmails: Set<string>;
}): InviteSendDecision {
  if (!isValidInviteEmail(input.email)) {
    return { action: 'skip', reason: 'invalid_email' };
  }
  if (input.suppressed || input.status === 'SUPPRESSED') {
    return { action: 'suppress', reason: 'already_suppressed' };
  }
  if (input.status === 'REGISTERED') {
    return { action: 'skip', reason: 'registered' };
  }
  if (input.invitedAt || input.claimTokenHash) {
    return { action: 'skip', reason: 'already_invited' };
  }
  const email = normalizeInviteEmail(input.email);
  if (input.optedOutEmails.has(email)) {
    return { action: 'suppress', reason: 'opted_out' };
  }
  return { action: 'send' };
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'INVITED':
      return 'Invited';
    case 'OPENED':
      return 'Opened';
    case 'REGISTERED':
      return 'Registered';
    case 'SUPPRESSED':
      return 'Suppressed';
    default:
      return status;
  }
}
