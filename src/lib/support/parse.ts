/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure parsing helpers for inbound email metadata (#877).
 * Free of Prisma / network so unit tests need no I/O.
 */

/**
 * Normalize an email address for storage and comparison.
 *
 * Bare address only (#924): rejects CR/LF (before trim so edge control
 * chars cannot be hidden), commas, angle-bracket display-name forms, and
 * anything that is not `local-part@domain.tld`. Callers treat null as invalid.
 * Display-name parsing belongs in `parseFromHeader`, not here.
 */
export function normalizeEmail(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  // CR/LF before trim — trimming must not hide control chars at the edges.
  if (/[\r\n]/.test(raw)) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  // This helper only accepts bare addresses; angle-bracket forms are rejected.
  if (trimmed.includes('<') || trimmed.includes('>')) return null;
  // Multi-recipient / header-injection syntax.
  if (trimmed.includes(',')) return null;
  // Real local-part@domain.tld (domain must contain a dot).
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return null;
  return trimmed.slice(0, 320);
}

/**
 * Parse `Name <email@host>` or bare email into { email, name }.
 */
export function parseFromHeader(raw: string | null | undefined): {
  email: string | null;
  name: string | null;
} {
  if (raw == null || !raw.trim()) return { email: null, name: null };
  const s = raw.trim();
  const angle = s.match(/^(.*?)<\s*([^>\s]+@[^>\s]+)\s*>\s*$/);
  if (angle) {
    const name = angle[1].replace(/^["']|["']$/g, '').trim() || null;
    return { email: normalizeEmail(angle[2]), name };
  }
  return { email: normalizeEmail(s), name: null };
}

/**
 * Normalize RFC 5322 Message-ID for unique storage.
 * Strips surrounding angle brackets, trims, lowercases.
 */
export function normalizeMessageId(
  raw: string | null | undefined
): string | null {
  if (raw == null) return null;
  let id = raw.trim();
  if (!id) return null;
  if (id.startsWith('<') && id.endsWith('>')) {
    id = id.slice(1, -1).trim();
  }
  if (!id) return null;
  return id.toLowerCase().slice(0, 998);
}

/**
 * Extract all Message-IDs from an In-Reply-To or References header.
 * Returns normalized ids (no angle brackets, lowercased).
 */
export function extractMessageIdsFromHeader(
  raw: string | null | undefined
): string[] {
  if (raw == null || !raw.trim()) return [];
  const matches = raw.match(/<[^>]+>/g);
  if (matches && matches.length > 0) {
    return [
      ...new Set(
        matches
          .map((m) => normalizeMessageId(m))
          .filter((id): id is string => Boolean(id))
      ),
    ];
  }
  // Bare id without angle brackets
  const bare = normalizeMessageId(raw);
  return bare ? [bare] : [];
}

/** Domain part of an email, lowercased, or null. */
export function emailDomain(email: string | null | undefined): string | null {
  const n = normalizeEmail(email);
  if (!n) return null;
  const at = n.lastIndexOf('@');
  if (at < 0) return null;
  const domain = n.slice(at + 1);
  return domain || null;
}

/** Lowercase + trim list of recipient addresses (drops invalid). */
export function normalizeAddressList(
  values: string[] | string | null | undefined
): string[] {
  if (values == null) return [];
  const list = Array.isArray(values) ? values : [values];
  const out: string[] = [];
  for (const v of list) {
    const parsed = parseFromHeader(v);
    if (parsed.email) out.push(parsed.email);
  }
  return [...new Set(out)];
}

/**
 * Recipients that identify the actual delivery target (To + received_for).
 * CC/BCC are attacker-controlled and must not be used for inbound routing.
 */
export function inboundRoutingAddresses(input: {
  to?: readonly string[] | null;
  received_for?: readonly string[] | null;
}): string[] {
  return normalizeAddressList([
    ...(input.to ?? []),
    ...(input.received_for ?? []),
  ]);
}

/**
 * Look up a header value case-insensitively from Resend's headers map.
 */
export function getHeader(
  headers: Record<string, string> | null | undefined,
  name: string
): string | null {
  if (!headers) return null;
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === want && typeof v === 'string' && v.trim()) {
      return v;
    }
  }
  return null;
}
