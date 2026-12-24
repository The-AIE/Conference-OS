/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import { prisma } from '@/lib/db';
import { buildSponsorBrief, type MorningBrief } from '@/lib/morning-brief';
import type { EventBriefContext } from '@/lib/morning-brief-data';
import { findUserIdsWithVerifiedEmail } from '@/lib/identity/provider';
import { normalizeEmailAddress } from '@/lib/identity/verified-emails';
import { emailIsOnSponsorRecord } from '@/lib/partner-onboarding-core';
import { activeSponsorAdmin, sponsorAccessForUser, type SponsorAccess } from '@/lib/sponsor-access';

// Stable across Inngest step serialization. Never include the address or provider error.
export const SPONSOR_VERIFICATION_UNAVAILABLE = 'Sponsor brief verification unavailable';

async function verifiedOwner(email: string, scheduled: boolean) {
  try {
    const owners = await findUserIdsWithVerifiedEmail(email);
    return owners.length === 1 ? owners[0] : null;
  } catch {
    // Reject the scheduled step before any sends so Inngest can retry it.
    // Keep provider details out of the job error and withhold in-app content.
    if (scheduled) throw new Error(SPONSOR_VERIFICATION_UNAVAILABLE);
    return null;
  }
}

/** Both registration emails and queued recipients can be stale. A preselected
 * role cannot bypass the verified address or grant checks at delivery time. */
export async function sponsorBriefAccess(
  eventId: string,
  person: { clerkUserId?: string | null; email: string },
  primaryContactOnly: boolean,
): Promise<SponsorAccess[]> {
  const { clerkUserId } = person;
  const email = normalizeEmailAddress(person.email);
  if (!clerkUserId || !email) return [];
  const grants = await sponsorAccessForUser(clerkUserId, email, { eventId, primaryContactOnly });
  if (!grants.length || await verifiedOwner(email, primaryContactOnly) !== clerkUserId) return [];
  return grants;
}

/** Load only the authorized company/sponsorship pairs for this event. */
export async function assembleSponsorBrief(
  event: EventBriefContext,
  dayKey: string,
  dayLabel: string,
  recipientName: string,
  grants: SponsorAccess[],
): Promise<MorningBrief | null> {
  if (!grants.length) return null;
  const rows = await prisma.eventSponsor.findMany({
    where: { eventId: event.id, OR: grants },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      sponsor: { select: { companyName: true } },
      boothNumber: true,
      boothLocation: true,
      benefitStatuses: {
        where: { completed: false },
        select: { benefit: { select: { name: true } } },
        take: 12,
      },
    },
  });
  if (!rows.length) return null;

  const briefs = rows.map(es => buildSponsorBrief({
    recipientName,
    eventName: event.name,
    eventSlug: event.slug,
    eventId: event.id,
    timezone: event.timezone,
    dayKey,
    dayLabel,
    companyName: es.sponsor.companyName,
    boothNumber: es.boothNumber,
    boothLocation: es.boothLocation,
    incompleteBenefits: es.benefitStatuses
      .map(b => b.benefit.name.trim())
      .filter(Boolean),
    eventSponsorId: es.id,
  }));
  if (briefs.length === 1) return briefs[0];

  // SMS previews only the first section. Summarize the full set there and
  // send every channel to the portal instead of favoring one dashboard.
  return {
    ...briefs[0],
    deepLinkPath: '/sponsor',
    sections: [
      { id: 'sponsorships', title: 'Your companies', lines: [`${rows.length} sponsorships at this event`] },
      ...briefs.flatMap((brief, index) => brief.sections.map(section => ({
        ...section,
        id: `${rows[index].id}-${section.id}`,
        title: section.id === 'deliverables'
          ? `${rows[index].sponsor.companyName} · ${section.title}`
          : section.title,
      }))),
    ],
  };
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
  // A shared address may appear on companies this account cannot access.
  // Keep the contact name paired with the candidate account until verified.
  const candidates = new Map<string, Map<string, string>>();
  for (const { sponsor, reps } of rows) {
    const primary = sponsor.contacts.length
      ? sponsor.contacts.find(contact => contact.isPrimary)
      : { name: sponsor.contactName, email: sponsor.contactEmail };
    if (!primary) continue;
    const email = normalizeEmailAddress(primary.email);
    if (!email) continue;
    const names = candidates.get(email) ?? new Map<string, string>();
    const name = primary.name || 'there';
    if (sponsor.clerkUserId && emailIsOnSponsorRecord(email, sponsor, sponsor.contacts)) {
      names.set(sponsor.clerkUserId, name);
    }
    for (const rep of reps) names.set(rep.clerkUserId, name);
    if (names.size) candidates.set(email, names);
  }
  const entries = [...candidates];
  const recipients: Array<{ email: string; name: string; clerkUserId: string }> = [];
  // Bound concurrent provider lookups, including when many sponsors share an event.
  for (let start = 0; start < entries.length; start += 6) {
    const batch = entries.slice(start, start + 6);
    const owners = await Promise.all(batch.map(([email]) => verifiedOwner(email, true)));
    batch.forEach(([email, names], i) => {
      const clerkUserId = owners[i];
      if (!clerkUserId) return;
      const name = names.get(clerkUserId);
      if (name) recipients.push({ email, name, clerkUserId });
    });
  }
  return recipients;
}
