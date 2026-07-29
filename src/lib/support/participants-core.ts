/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure participant helpers (#892) — no DB import so unit tests stay light.
 */

import { normalizeEmail, parseFromHeader } from '@/lib/support/parse';
import { isAutomatedSenderAddress } from '@/lib/support/rules';

export type ParticipantSource = 'TO' | 'CC' | 'MANUAL';

export type ParticipantCandidate = {
  email: string;
  name?: string | null;
  source: ParticipantSource;
};

/**
 * Build participant candidates from inbound address lists.
 * Excludes: empty, automation, and any address in excludeEmails (queue inbounds).
 */
export function collectParticipantCandidates(input: {
  from?: string | null;
  to?: string[] | null;
  cc?: string[] | null;
  /** Queue inbound addresses + event support email — never participants. */
  excludeEmails?: Array<string | null | undefined>;
}): ParticipantCandidate[] {
  const exclude = new Set<string>();
  for (const e of input.excludeEmails ?? []) {
    const n = normalizeEmail(e);
    if (n) exclude.add(n);
  }

  const out = new Map<string, ParticipantCandidate>();

  const add = (raw: string | null | undefined, source: ParticipantSource) => {
    if (!raw) return;
    const parsed = parseFromHeader(raw);
    const email = parsed.email
      ? normalizeEmail(parsed.email)
      : normalizeEmail(raw);
    if (!email) return;
    if (exclude.has(email)) return;
    if (isAutomatedSenderAddress(email)) return;
    const existing = out.get(email);
    if (existing) {
      if (!existing.name && parsed.name) existing.name = parsed.name;
      return;
    }
    out.set(email, {
      email,
      name: parsed.name,
      source,
    });
  };

  add(input.from, 'TO');
  for (const a of input.to ?? []) add(a, 'TO');
  for (const a of input.cc ?? []) add(a, 'CC');

  return [...out.values()];
}

/**
 * Resolve reply-all recipients: To = requester, Cc = other participants.
 */
export function buildReplyAllRecipients(input: {
  requesterEmail: string;
  participants: Array<{ email: string }>;
  replyAll: boolean;
}): { to: string[]; cc: string[] } {
  const requester = normalizeEmail(input.requesterEmail);
  if (!requester) return { to: [], cc: [] };
  if (!input.replyAll) {
    return { to: [requester], cc: [] };
  }
  const cc = [
    ...new Set(
      input.participants
        .map((p) => normalizeEmail(p.email))
        .filter((e): e is string => Boolean(e) && e !== requester),
    ),
  ];
  return { to: [requester], cc };
}
