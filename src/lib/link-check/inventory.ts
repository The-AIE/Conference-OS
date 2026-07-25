/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Collect stored outbound URLs that archive pages and speaker/sponsor
 * surfaces expose (#14). Pure mapping over Prisma-shaped rows.
 */

import type { OutboundLinkRef, OutboundLinkSource } from './types';

function push(
  out: OutboundLinkRef[],
  seen: Set<string>,
  entry: OutboundLinkRef
): void {
  const url = entry.url.trim();
  if (!url) return;
  // Deduplicate by url+source+entity so one bad host isn't reported N ways
  // for the same row, but the same URL on two sessions still surfaces twice
  // with distinct edit links.
  const key = `${entry.source}|${entry.entityId}|${url}`;
  if (seen.has(key)) return;
  seen.add(key);
  out.push({ ...entry, url });
}

export type InventoryEvent = {
  id: string;
  slug: string;
  name: string;
  websiteUrl: string | null;
};

export type InventorySponsor = {
  id: string;
  companyName: string;
  website: string | null;
  linkedinUrl: string | null;
  events: Array<{ eventId: string; event: { slug: string } }>;
};

export type InventorySession = {
  id: string;
  title: string;
  eventId: string;
  event: { slug: string };
  slidesUrl: string | null;
  recordingUrl: string | null;
  speakerLinkedin: string | null;
  speakers: Array<{ id: string; name: string; linkedinUrl: string | null }>;
  virtualSession: {
    recordingUrl: string | null;
    registrationUrl: string | null;
  } | null;
};

export type InventoryCfp = {
  id: string;
  firstName: string;
  lastName: string;
  eventId: string;
  event: { slug: string };
  websiteUrl: string | null;
  slidesUrl: string | null;
  linkedinUrl: string | null;
  youtubeUrl: string | null;
};

export type InventoryBoothOffer = {
  id: string;
  title: string;
  url: string;
  booth: {
    eventSponsor: {
      eventId: string;
      event: { slug: string };
      sponsor: { companyName: string };
    };
  };
};

export type InventoryCommunityPartner = {
  id: string;
  name: string;
  website: string | null;
  eventId: string;
  event: { slug: string };
};

export type LinkInventoryInput = {
  events?: InventoryEvent[];
  sponsors?: InventorySponsor[];
  sessions?: InventorySession[];
  cfpSubmissions?: InventoryCfp[];
  boothOffers?: InventoryBoothOffer[];
  communityPartners?: InventoryCommunityPartner[];
};

function editSchedule(slug: string): string {
  return `/organizer/events/${slug}/schedule`;
}

function editSponsors(slug: string): string {
  return `/organizer/events/${slug}/sponsorship`;
}

function editCfp(slug: string): string {
  return `/organizer/events/${slug}/cfp`;
}

function editPartners(slug: string): string {
  return `/organizer/events/${slug}/community-partners`;
}

function editSettings(slug: string): string {
  return `/organizer/events/${slug}/settings`;
}

function editVirtual(slug: string): string {
  return `/organizer/events/${slug}/virtual`;
}

/**
 * Build the outbound link inventory from pre-fetched rows.
 */
export function buildOutboundLinkInventory(
  input: LinkInventoryInput
): OutboundLinkRef[] {
  const out: OutboundLinkRef[] = [];
  const seen = new Set<string>();

  for (const event of input.events ?? []) {
    if (event.websiteUrl) {
      push(out, seen, {
        url: event.websiteUrl,
        source: 'event.websiteUrl',
        eventId: event.id,
        eventSlug: event.slug,
        label: `${event.name} website`,
        editHref: editSettings(event.slug),
        entityId: event.id,
      });
    }
  }

  for (const sponsor of input.sponsors ?? []) {
    const primary = sponsor.events[0];
    const slug = primary?.event.slug ?? null;
    const eventId = primary?.eventId ?? null;
    if (sponsor.website) {
      push(out, seen, {
        url: sponsor.website,
        source: 'sponsor.website',
        eventId,
        eventSlug: slug,
        label: `${sponsor.companyName} website`,
        editHref: slug ? editSponsors(slug) : null,
        entityId: sponsor.id,
      });
    }
    if (sponsor.linkedinUrl) {
      push(out, seen, {
        url: sponsor.linkedinUrl,
        source: 'sponsor.linkedinUrl',
        eventId,
        eventSlug: slug,
        label: `${sponsor.companyName} LinkedIn`,
        editHref: slug ? editSponsors(slug) : null,
        entityId: sponsor.id,
      });
    }
  }

  for (const session of input.sessions ?? []) {
    const slug = session.event.slug;
    const base = {
      eventId: session.eventId,
      eventSlug: slug,
      entityId: session.id,
      editHref: editSchedule(slug),
    };
    if (session.slidesUrl) {
      push(out, seen, {
        ...base,
        url: session.slidesUrl,
        source: 'session.slidesUrl',
        label: `${session.title} slides`,
      });
    }
    if (session.recordingUrl) {
      push(out, seen, {
        ...base,
        url: session.recordingUrl,
        source: 'session.recordingUrl',
        label: `${session.title} recording`,
      });
    }
    if (session.speakerLinkedin) {
      push(out, seen, {
        ...base,
        url: session.speakerLinkedin,
        source: 'session.speakerLinkedin',
        label: `${session.title} speaker LinkedIn`,
      });
    }
    for (const speaker of session.speakers) {
      if (speaker.linkedinUrl) {
        push(out, seen, {
          url: speaker.linkedinUrl,
          source: 'session_speaker.linkedinUrl',
          eventId: session.eventId,
          eventSlug: slug,
          label: `${speaker.name} LinkedIn`,
          editHref: editSchedule(slug),
          entityId: speaker.id,
        });
      }
    }
    if (session.virtualSession?.recordingUrl) {
      push(out, seen, {
        ...base,
        url: session.virtualSession.recordingUrl,
        source: 'virtual_session.recordingUrl',
        label: `${session.title} virtual recording`,
        editHref: editVirtual(slug),
      });
    }
    if (session.virtualSession?.registrationUrl) {
      push(out, seen, {
        ...base,
        url: session.virtualSession.registrationUrl,
        source: 'virtual_session.registrationUrl',
        label: `${session.title} virtual registration`,
        editHref: editVirtual(slug),
      });
    }
  }

  for (const cfp of input.cfpSubmissions ?? []) {
    const slug = cfp.event.slug;
    const name = `${cfp.firstName} ${cfp.lastName}`.trim();
    const base = {
      eventId: cfp.eventId,
      eventSlug: slug,
      entityId: cfp.id,
      editHref: editCfp(slug),
    };
    const fields: Array<[OutboundLinkSource, string | null, string]> = [
      ['cfp.websiteUrl', cfp.websiteUrl, `${name} website`],
      ['cfp.slidesUrl', cfp.slidesUrl, `${name} slides`],
      ['cfp.linkedinUrl', cfp.linkedinUrl, `${name} LinkedIn`],
      ['cfp.youtubeUrl', cfp.youtubeUrl, `${name} YouTube`],
    ];
    for (const [source, url, label] of fields) {
      if (url) {
        push(out, seen, { ...base, url, source, label });
      }
    }
  }

  for (const offer of input.boothOffers ?? []) {
    const es = offer.booth.eventSponsor;
    push(out, seen, {
      url: offer.url,
      source: 'virtual_booth_offer.url',
      eventId: es.eventId,
      eventSlug: es.event.slug,
      label: `${es.sponsor.companyName}: ${offer.title}`,
      editHref: editSponsors(es.event.slug),
      entityId: offer.id,
    });
  }

  for (const partner of input.communityPartners ?? []) {
    if (!partner.website) continue;
    push(out, seen, {
      url: partner.website,
      source: 'community_partner.website',
      eventId: partner.eventId,
      eventSlug: partner.event.slug,
      label: `${partner.name} website`,
      editHref: editPartners(partner.event.slug),
      entityId: partner.id,
    });
  }

  return out;
}
