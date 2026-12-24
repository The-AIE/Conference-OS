/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import { prisma } from '@/lib/db';
import { findUserIdsWithVerifiedEmail } from '@/lib/identity/provider';
import { normalizeEmailAddress } from '@/lib/identity/verified-emails';
import { emailIsOnSponsorRecord } from '@/lib/partner-onboarding-core';
import { activeSponsorAdmin, sponsorAccessForUser, type SponsorAccess } from '@/lib/sponsor-access';

async function verifiedOwner(email: string) {
  try {
    const owners = await findUserIdsWithVerifiedEmail(email);
    return owners.length === 1 ? owners[0] : null;
  } catch {
    // No sponsor details when identity verification is unavailable.
    return null;
  }
}

/** Both registration emails and queued recipients can be stale. A preselected
 * role cannot bypass the verified address or grant checks at delivery time. */
export async function sponsorBriefAccess(
  eventId: string,
  person: { clerkUserId?: string | null; email: string },
  primaryContactOnly: boolean,
): Promise<SponsorAccess | null> {
  const { clerkUserId } = person;
  const email = normalizeEmailAddress(person.email);
  if (!clerkUserId || !email) return null;
  const [grant] = await sponsorAccessForUser(clerkUserId, email, { eventId, primaryContactOnly });
  if (!grant || await verifiedOwner(email) !== clerkUserId) return null;
  return grant;
}

/** Keep scheduled delivery limited to primary contacts. A company's linked
 * user may differ from its primary contact. Verify the destination itself and
 * use only the account that owns it. Do not copy a company phone to an actor. */
export async function listSponsorBriefContacts(eventId: string) {
  const rows = await prisma.eventSponsor.findMany({
    where: { eventId, OR: [
      { reps: { some: activeSponsorAdmin } },
      { sponsor: { clerkUserId: { not: null } } },
    ] },
    select: {
      reps: { where: activeSponsorAdmin, select: { clerkUserId: true } },
      sponsor: { select: {
        clerkUserId: true, contactName: true, contactEmail: true,
        contacts: { select: { name: true, email: true, isPrimary: true }, orderBy: { createdAt: 'asc' } },
      } },
    },
    take: 300,
  });
  const candidates = new Map<string, { name: string; ids: Set<string> }>();
  for (const { sponsor, reps } of rows) {
    const primary = sponsor.contacts.length
      ? sponsor.contacts.find(contact => contact.isPrimary)
      : { name: sponsor.contactName, email: sponsor.contactEmail };
    if (!primary) continue;
    const email = normalizeEmailAddress(primary.email);
    if (!email) continue;
    const contact = candidates.get(email) ?? { name: primary.name || 'there', ids: new Set<string>() };
    if (sponsor.clerkUserId && emailIsOnSponsorRecord(email, sponsor, sponsor.contacts)) {
      contact.ids.add(sponsor.clerkUserId);
    }
    for (const rep of reps) contact.ids.add(rep.clerkUserId);
    if (contact.ids.size) candidates.set(email, contact);
  }
  const entries = [...candidates];
  const recipients: Array<{ email: string; name: string; clerkUserId: string }> = [];
  // Bound concurrent provider lookups, including when many sponsors share an event.
  for (let start = 0; start < entries.length; start += 6) {
    const batch = entries.slice(start, start + 6);
    const owners = await Promise.all(batch.map(([email]) => verifiedOwner(email)));
    batch.forEach(([email, { name, ids }], i) => {
      const clerkUserId = owners[i];
      if (clerkUserId && ids.has(clerkUserId)) recipients.push({ email, name, clerkUserId });
    });
  }
  return recipients;
}
