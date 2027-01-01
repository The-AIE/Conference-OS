/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { normalizeContactEmail, parseOrgPartnerContactInput } from "@/lib/org-partner-contacts-core";
import { emailIsOnSponsorRecord } from "@/lib/partner-onboarding-core";

type ProposedContact = { name: string; email: string };
type SponsorRecord = {
  clerkUserId: string | null;
  contactName: string;
  contactEmail: string;
  contacts: readonly { email: string; isPrimary: boolean }[];
};
type Invite = { email: string; status: string; expiresAt: Date; revokedAt: Date | null };
type Plan =
  | { ok: true; preserveEmbedded: boolean; additions: ProposedContact[] }
  | { ok: false; reason: "invalid" | "implicit_grant" | "ambiguous_primary" };

/**
 * Preflight for an explicitly selected existing sponsorship, NOT a name match.
 * Run using current company contact and invite rows inside the winning serializable
 * approval. A denial must abort the whole approval, not merely omit a recipient.
 * For a bound company, a new address can give the legacy account access across
 * events without redeeming a scoped invitation; a live prior invite can likewise
 * be newly activated. Keep the #926 boundary. Existing eligible addresses are
 * idempotent. Materialize the embedded primary before adding other addresses.
 *
 * This helper does not create access, issue an invite, choose an organization,
 * or override owner policy. The provisioner must handle unsupported explicit
 * matches separately, keep both contact records, and run the final scope checks.
 */
export function planApprovalSponsorContacts(
  sponsor: SponsorRecord,
  proposed: readonly ProposedContact[],
  priorInvites: readonly Invite[],
  now: Date,
): Plan {
  const additions: ProposedContact[] = [];
  const seen = new Set<string>();
  for (const contact of proposed) {
    const parsed = parseOrgPartnerContactInput({ ...contact, role: "OTHER", isPrimary: false });
    if (!parsed.ok) return { ok: false, reason: "invalid" };
    const { email, name } = parsed.value;
    if (seen.has(email)) continue;
    seen.add(email);
    if (emailIsOnSponsorRecord(email, sponsor, sponsor.contacts)) continue;
    const livePrior = priorInvites.some(invite =>
      !invite.revokedAt && normalizeContactEmail(invite.email) === email &&
      (invite.status === "REDEEMED" || (invite.status === "PENDING" && invite.expiresAt > now)),
    );
    if (sponsor.clerkUserId || livePrior) return { ok: false, reason: "implicit_grant" };
    additions.push({ name, email });
  }
  if (seen.size === 0) return { ok: false, reason: "invalid" };
  const preserveEmbedded = additions.length > 0 && sponsor.contacts.length === 0;
  if (preserveEmbedded && !parseOrgPartnerContactInput({
    name: sponsor.contactName, email: sponsor.contactEmail, role: "OTHER", isPrimary: true,
  }).ok) return { ok: false, reason: "ambiguous_primary" };
  if (additions.length > 0 && sponsor.contacts.length > 0 &&
    sponsor.contacts.filter(contact => contact.isPrimary).length !== 1) {
    return { ok: false, reason: "ambiguous_primary" };
  }
  return { ok: true, preserveEmbedded, additions };
}
