/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  bestFieldRank,
  DEFAULT_SEARCH_LIMIT,
  MIN_SEARCH_QUERY_LENGTH,
  normalizeSearchQuery,
  rankAndLimit,
} from "./ranking";
import {
  isPublicEventStatus,
  isPubliclyListedEvent,
  isPublicPage,
  isPublicScheduleStatus,
  isPublicSession,
  PUBLIC_EVENT_STATUSES,
} from "./scope";
import type {
  PublicSearchResultType,
  SearchResponse,
  SearchResultGroup,
  SearchResultItem,
} from "./types";
import { PUBLIC_GROUP_LABELS } from "./types";
import { slugify } from "@/lib/slug";
import {
  isPublicEventSponsor,
  publicEventSponsorWhere,
} from "@/lib/public-sponsors";

/**
 * Prisma-shaped deps injectable for unit tests.
 * `args` is intentionally loose so a real PrismaClient is assignable
 * (contravariance on method parameters).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type FindMany = (args?: any) => Promise<any[]>;

export interface PublicSearchDb {
  event: { findMany: FindMany };
  session: { findMany: FindMany };
  track: { findMany: FindMany };
  eventSponsor: { findMany: FindMany };
  faqItem: { findMany: FindMany };
  eventPolicy: { findMany: FindMany };
}

type PublicEventRow = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  status: string;
  visibility?: string | null;
};

type PublicSessionRow = {
  id: string;
  title: string;
  slug: string | null;
  description: string | null;
  speakerName: string | null;
  speakerTitle: string | null;
  speakerCompany: string | null;
  isPublished: boolean;
  event: {
    id: string;
    name: string;
    slug: string;
    status: string;
    scheduleStatus: string | null;
  };
  speakers: Array<{ name: string }>;
};

type PublicTrackRow = {
  id: string;
  name: string;
  description: string | null;
  event: {
    id: string;
    name: string;
    slug: string;
    status: string;
    scheduleStatus: string | null;
  };
};

type PublicSponsorRow = {
  id: string;
  paid: boolean;
  pipelineStage: string | null;
  sponsor: {
    companyName: string;
    description: string | null;
  };
  event: {
    id: string;
    name: string;
    slug: string;
    status: string;
  };
};

type PublicFaqRow = {
  id: string;
  question: string;
  answer: string;
  isPublished: boolean;
  event: {
    id: string;
    name: string;
    slug: string;
    status: string;
  };
};

type PublicPolicyRow = {
  id: string;
  title: string;
  body: string;
  isPublished: boolean;
  event: {
    id: string;
    name: string;
    slug: string;
    status: string;
  };
};

const contains = (q: string) => ({
  contains: q,
  mode: "insensitive" as const,
});

function emptyResponse(query: string): SearchResponse {
  return { query, total: 0, groups: [] };
}

function groupItems(
  type: PublicSearchResultType,
  items: SearchResultItem[]
): SearchResultGroup | null {
  if (items.length === 0) return null;
  return {
    type,
    label: PUBLIC_GROUP_LABELS[type],
    items,
  };
}

/**
 * Public sitewide search across published/public content only.
 * Draft events, unpublished sessions, unpublished FAQ/policies, and private
 * schedule data are excluded (defense in depth: DB filters + pure predicates).
 */
export async function searchPublicContent(
  db: PublicSearchDb,
  rawQuery: string,
  options?: { limit?: number }
): Promise<SearchResponse> {
  const query = normalizeSearchQuery(rawQuery);
  if (query.length < MIN_SEARCH_QUERY_LENGTH) {
    return emptyResponse(query);
  }

  const limit = options?.limit ?? DEFAULT_SEARCH_LIMIT;
  // Fetch a bit more than limit so ranking can re-order before slicing.
  const take = Math.min(limit * 3, 60);
  const q = query;

  // #116: exclude PRIVATE (unlisted) events from public search.
  // Use AND so text-match OR does not overwrite the visibility OR.
  const publicEventFilter = {
    AND: [
      { status: { in: [...PUBLIC_EVENT_STATUSES] } },
      { OR: [{ visibility: null }, { visibility: "PUBLIC" as const }] },
    ],
  };

  const [
    eventsRaw,
    sessionsRaw,
    tracksRaw,
    sponsorsRaw,
    faqsRaw,
    policiesRaw,
  ] = (await Promise.all([
    db.event.findMany({
      where: {
        AND: [
          publicEventFilter,
          { OR: [{ name: contains(q) }, { description: contains(q) }] },
        ],
      },
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        status: true,
        visibility: true,
      },
      take,
    }),
    db.session.findMany({
      where: {
        isPublished: true,
        event: {
          AND: [
            publicEventFilter,
            { OR: [{ scheduleStatus: null }, { scheduleStatus: "PUBLISHED" }] },
          ],
        },
        OR: [
          { title: contains(q) },
          { description: contains(q) },
          { speakerName: contains(q) },
          { speakerTitle: contains(q) },
          { speakerCompany: contains(q) },
          { speakers: { some: { name: contains(q) } } },
        ],
      },
      select: {
        id: true,
        title: true,
        slug: true,
        description: true,
        speakerName: true,
        speakerTitle: true,
        speakerCompany: true,
        isPublished: true,
        event: {
          select: {
            id: true,
            name: true,
            slug: true,
            status: true,
            scheduleStatus: true,
          },
        },
        speakers: { select: { name: true } },
      },
      take,
    }),
    db.track.findMany({
      where: {
        event: {
          AND: [
            publicEventFilter,
            { OR: [{ scheduleStatus: null }, { scheduleStatus: "PUBLISHED" }] },
          ],
        },
        OR: [{ name: contains(q) }, { description: contains(q) }],
      },
      select: {
        id: true,
        name: true,
        description: true,
        event: {
          select: {
            id: true,
            name: true,
            slug: true,
            status: true,
            scheduleStatus: true,
          },
        },
      },
      take,
    }),
    db.eventSponsor.findMany({
      where: {
        event: publicEventFilter,
        // #735: PROSPECTs are not public search hits.
        ...publicEventSponsorWhere(),
        OR: [
          { sponsor: { companyName: contains(q) } },
          { sponsor: { description: contains(q) } },
        ],
      },
      select: {
        id: true,
        paid: true,
        pipelineStage: true,
        sponsor: {
          select: { companyName: true, description: true },
        },
        event: {
          select: { id: true, name: true, slug: true, status: true },
        },
      },
      take,
    }),
    db.faqItem.findMany({
      where: {
        isPublished: true,
        event: publicEventFilter,
        OR: [{ question: contains(q) }, { answer: contains(q) }],
      },
      select: {
        id: true,
        question: true,
        answer: true,
        isPublished: true,
        event: {
          select: { id: true, name: true, slug: true, status: true },
        },
      },
      take,
    }),
    db.eventPolicy.findMany({
      where: {
        isPublished: true,
        event: publicEventFilter,
        OR: [{ title: contains(q) }, { body: contains(q) }],
      },
      select: {
        id: true,
        title: true,
        body: true,
        isPublished: true,
        event: {
          select: { id: true, name: true, slug: true, status: true },
        },
      },
      take,
    }),
  ])) as [
    PublicEventRow[],
    PublicSessionRow[],
    PublicTrackRow[],
    PublicSponsorRow[],
    PublicFaqRow[],
    PublicPolicyRow[],
  ];

  const events: SearchResultItem[] = [];
  for (const e of eventsRaw) {
    if (
      !isPubliclyListedEvent({
        status: e.status,
        visibility: e.visibility,
      })
    ) {
      continue;
    }
    const rank = bestFieldRank([e.name, e.description], q);
    if (rank === null) continue;
    events.push({
      id: e.id,
      type: "event",
      title: e.name,
      subtitle: e.description?.slice(0, 160) ?? null,
      href: `/events/${e.slug}`,
      rank,
      label: e.name,
      eventSlug: e.slug,
      eventName: e.name,
    });
  }

  const sessions: SearchResultItem[] = [];
  const speakersByKey = new Map<string, SearchResultItem>();

  for (const s of sessionsRaw) {
    if (
      !isPublicSession({
        isPublished: s.isPublished,
        eventStatus: s.event.status,
        scheduleStatus: s.event.scheduleStatus,
      })
    ) {
      continue;
    }

    const sessionFields = [
      s.title,
      s.description,
      s.speakerName,
      s.speakerTitle,
      s.speakerCompany,
      ...s.speakers.map((sp) => sp.name),
    ];
    const sessionRank = bestFieldRank(sessionFields, q);
    if (sessionRank !== null) {
      // Prefer title/description match for session ranking weight.
      const titleRank = bestFieldRank([s.title, s.description], q);
      const rank = titleRank ?? sessionRank;
      sessions.push({
        id: s.id,
        type: "session",
        title: s.title,
        subtitle: s.speakerName
          ? `${s.speakerName}${s.speakerCompany ? ` · ${s.speakerCompany}` : ""} · ${s.event.name}`
          : s.event.name,
        href: `/events/${s.event.slug}/schedule/${s.id}`,
        rank,
        label: s.title,
        eventSlug: s.event.slug,
        eventName: s.event.name,
      });
    }

    const speakerNames = new Set<string>();
    if (s.speakerName) speakerNames.add(s.speakerName);
    for (const sp of s.speakers) {
      if (sp.name) speakerNames.add(sp.name);
    }
    for (const name of speakerNames) {
      const rank = bestFieldRank(
        [name, s.speakerTitle, s.speakerCompany],
        q
      );
      // Only emit speaker cards when the query matches the person (not just session title).
      const personRank = bestFieldRank([name], q);
      if (personRank === null) continue;
      const key = `${s.event.slug}::${name.toLowerCase()}`;
      const existing = speakersByKey.get(key);
      if (!existing || personRank < existing.rank) {
        speakersByKey.set(key, {
          id: key,
          type: "speaker",
          title: name,
          subtitle: [s.speakerTitle, s.speakerCompany, s.event.name]
            .filter(Boolean)
            .join(" · "),
          href: `/events/${s.event.slug}/speakers`,
          rank: personRank,
          label: name,
          eventSlug: s.event.slug,
          eventName: s.event.name,
        });
      }
      void rank;
    }
  }

  const tracks: SearchResultItem[] = [];
  for (const t of tracksRaw) {
    if (
      !isPublicEventStatus(t.event.status) ||
      !isPublicScheduleStatus(t.event.scheduleStatus)
    ) {
      continue;
    }
    const rank = bestFieldRank([t.name, t.description], q);
    if (rank === null) continue;
    tracks.push({
      id: t.id,
      type: "track",
      title: t.name,
      subtitle: t.event.name,
      href: `/events/${t.event.slug}/tracks/${t.id}`,
      rank,
      label: t.name,
      eventSlug: t.event.slug,
      eventName: t.event.name,
    });
  }

  const sponsors: SearchResultItem[] = [];
  for (const es of sponsorsRaw) {
    if (!isPublicEventStatus(es.event.status)) continue;
    if (!isPublicEventSponsor(es)) continue;
    const rank = bestFieldRank(
      [es.sponsor.companyName, es.sponsor.description],
      q
    );
    if (rank === null) continue;
    sponsors.push({
      id: es.id,
      type: "sponsor",
      title: es.sponsor.companyName,
      subtitle: es.event.name,
      href: `/events/${es.event.slug}/sponsors/${slugify(es.sponsor.companyName)}`,
      rank,
      label: es.sponsor.companyName,
      eventSlug: es.event.slug,
      eventName: es.event.name,
    });
  }

  const pages: SearchResultItem[] = [];
  for (const faq of faqsRaw) {
    if (
      !isPublicPage({
        isPublished: faq.isPublished,
        eventStatus: faq.event.status,
      })
    ) {
      continue;
    }
    const rank = bestFieldRank([faq.question, faq.answer], q);
    if (rank === null) continue;
    pages.push({
      id: `faq-${faq.id}`,
      type: "page",
      title: faq.question,
      subtitle: `FAQ · ${faq.event.name}`,
      href: `/events/${faq.event.slug}`,
      rank,
      label: faq.question,
      eventSlug: faq.event.slug,
      eventName: faq.event.name,
    });
  }
  for (const pol of policiesRaw) {
    if (
      !isPublicPage({
        isPublished: pol.isPublished,
        eventStatus: pol.event.status,
      })
    ) {
      continue;
    }
    const rank = bestFieldRank([pol.title, pol.body], q);
    if (rank === null) continue;
    pages.push({
      id: `policy-${pol.id}`,
      type: "page",
      title: pol.title,
      subtitle: `Policy · ${pol.event.name}`,
      href: `/events/${pol.event.slug}/policies`,
      rank,
      label: pol.title,
      eventSlug: pol.event.slug,
      eventName: pol.event.name,
    });
  }

  const rankedEvents = rankAndLimit(events, limit);
  const rankedSessions = rankAndLimit(sessions, limit);
  const rankedSpeakers = rankAndLimit(
    Array.from(speakersByKey.values()),
    limit
  );
  const rankedSponsors = rankAndLimit(sponsors, limit);
  const rankedTracks = rankAndLimit(tracks, limit);
  const rankedPages = rankAndLimit(pages, limit);

  const groups = [
    groupItems("event", rankedEvents),
    groupItems("session", rankedSessions),
    groupItems("speaker", rankedSpeakers),
    groupItems("sponsor", rankedSponsors),
    groupItems("track", rankedTracks),
    groupItems("page", rankedPages),
  ].filter((g): g is SearchResultGroup => g !== null);

  const total = groups.reduce((sum, g) => sum + g.items.length, 0);

  return { query, total, groups };
}
