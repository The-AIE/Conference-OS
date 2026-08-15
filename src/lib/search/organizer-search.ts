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
import { isEventScoped } from "./scope";
import type {
  OrganizerSearchResultType,
  SearchResponse,
  SearchResultGroup,
  SearchResultItem,
} from "./types";
import { ORGANIZER_GROUP_LABELS } from "./types";
import { resolvePrimaryContact } from "../org-partner-contacts-core";

/**
 * Prisma-shaped deps injectable for unit tests.
 * `args` is intentionally loose so a real PrismaClient is assignable.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type FindMany = (args?: any) => Promise<any[]>;

export interface OrganizerSearchDb {
  session: { findMany: FindMany };
  registration: { findMany: FindMany };
  eventSponsor: { findMany: FindMany };
  cfpSubmission: { findMany: FindMany };
  expenseItem: { findMany: FindMany };
  vendor: { findMany: FindMany };
}

type OrgSessionRow = {
  id: string;
  eventId: string;
  title: string;
  description: string | null;
  speakerName: string | null;
  isPublished: boolean;
};

type OrgRegRow = {
  id: string;
  eventId: string;
  firstName: string;
  lastName: string;
  email: string;
  organization: string | null;
};

type OrgSponsorRow = {
  id: string;
  eventId: string;
  sponsor: {
    companyName: string;
    contactEmail: string;
    contactName?: string;
    contacts?: Array<{ name: string; email: string; isPrimary: boolean }>;
  };
};

type OrgCfpRow = {
  id: string;
  eventId: string;
  firstName: string;
  lastName: string;
  email: string;
  talkTitle: string;
  talkAbstract: string;
  status: string;
};

type OrgExpenseRow = {
  id: string;
  description: string;
  vendor: string | null;
  notes: string | null;
  category: { eventId: string; name: string };
};

type OrgVendorRow = {
  id: string;
  eventId: string;
  name: string;
  contactName: string | null;
  contactEmail: string | null;
};

const contains = (q: string) => ({
  contains: q,
  mode: "insensitive" as const,
});

function emptyResponse(query: string): SearchResponse {
  return { query, total: 0, groups: [] };
}

function groupItems(
  type: OrganizerSearchResultType,
  items: SearchResultItem[]
): SearchResultGroup | null {
  if (items.length === 0) return null;
  return {
    type,
    label: ORGANIZER_GROUP_LABELS[type],
    items,
  };
}

/**
 * Organizer console search — strictly event-scoped.
 * Callers must enforce requireAdmin before invoking. Rows whose eventId
 * does not match `eventId` are dropped even if the DB filter were wrong.
 */
export async function searchOrganizerContent(
  db: OrganizerSearchDb,
  rawQuery: string,
  eventId: string,
  eventSlug: string,
  options?: { limit?: number }
): Promise<SearchResponse> {
  const query = normalizeSearchQuery(rawQuery);
  if (!eventId || query.length < MIN_SEARCH_QUERY_LENGTH) {
    return emptyResponse(query);
  }

  const limit = options?.limit ?? DEFAULT_SEARCH_LIMIT;
  const take = Math.min(limit * 3, 60);
  const q = query;
  const base = `/organizer/events/${eventSlug}`;

  const [
    sessionsRaw,
    regsRaw,
    sponsorsRaw,
    cfpRaw,
    expensesRaw,
    vendorsRaw,
  ] = (await Promise.all([
    db.session.findMany({
      where: {
        eventId,
        OR: [
          { title: contains(q) },
          { description: contains(q) },
          { speakerName: contains(q) },
        ],
      },
      select: {
        id: true,
        eventId: true,
        title: true,
        description: true,
        speakerName: true,
        isPublished: true,
      },
      take,
    }),
    db.registration.findMany({
      where: {
        eventId,
        OR: [
          { firstName: contains(q) },
          { lastName: contains(q) },
          { email: contains(q) },
          { organization: contains(q) },
        ],
      },
      select: {
        id: true,
        eventId: true,
        firstName: true,
        lastName: true,
        email: true,
        organization: true,
      },
      take,
    }),
    db.eventSponsor.findMany({
      where: {
        eventId,
        OR: [
          { sponsor: { companyName: contains(q) } },
          { sponsor: { contactEmail: contains(q) } },
          { sponsor: { contactName: contains(q) } },
          { sponsor: { contacts: { some: { email: contains(q) } } } },
          { sponsor: { contacts: { some: { name: contains(q) } } } },
        ],
      },
      select: {
        id: true,
        eventId: true,
        sponsor: {
          select: {
            companyName: true,
            contactEmail: true,
            contactName: true,
            contacts: {
              where: { isPrimary: true },
              take: 1,
              select: { name: true, email: true, isPrimary: true },
            },
          },
        },
      },
      take,
    }),
    db.cfpSubmission.findMany({
      where: {
        eventId,
        OR: [
          { firstName: contains(q) },
          { lastName: contains(q) },
          { email: contains(q) },
          { talkTitle: contains(q) },
          { talkAbstract: contains(q) },
          { organization: contains(q) },
        ],
      },
      select: {
        id: true,
        eventId: true,
        firstName: true,
        lastName: true,
        email: true,
        talkTitle: true,
        talkAbstract: true,
        status: true,
      },
      take,
    }),
    db.expenseItem.findMany({
      where: {
        category: { eventId },
        OR: [
          { description: contains(q) },
          { vendor: contains(q) },
          { notes: contains(q) },
        ],
      },
      select: {
        id: true,
        description: true,
        vendor: true,
        notes: true,
        category: { select: { eventId: true, name: true } },
      },
      take,
    }),
    db.vendor.findMany({
      where: {
        eventId,
        OR: [
          { name: contains(q) },
          { contactName: contains(q) },
          { contactEmail: contains(q) },
        ],
      },
      select: {
        id: true,
        eventId: true,
        name: true,
        contactName: true,
        contactEmail: true,
      },
      take,
    }),
  ])) as [
    OrgSessionRow[],
    OrgRegRow[],
    OrgSponsorRow[],
    OrgCfpRow[],
    OrgExpenseRow[],
    OrgVendorRow[],
  ];

  const sessions: SearchResultItem[] = [];
  for (const s of sessionsRaw) {
    if (!isEventScoped(s.eventId, eventId)) continue;
    const rank = bestFieldRank([s.title, s.description, s.speakerName], q);
    if (rank === null) continue;
    sessions.push({
      id: s.id,
      type: "session",
      title: s.title,
      subtitle: s.isPublished
        ? s.speakerName
        : `Draft${s.speakerName ? ` · ${s.speakerName}` : ""}`,
      href: `${base}/schedule`,
      rank,
      label: s.title,
    });
  }

  const registrations: SearchResultItem[] = [];
  for (const r of regsRaw) {
    if (!isEventScoped(r.eventId, eventId)) continue;
    const fullName = `${r.firstName} ${r.lastName}`.trim();
    const rank = bestFieldRank(
      [fullName, r.firstName, r.lastName, r.email, r.organization],
      q
    );
    if (rank === null) continue;
    registrations.push({
      id: r.id,
      type: "registration",
      title: fullName || r.email,
      subtitle: [r.email, r.organization].filter(Boolean).join(" · "),
      href: `${base}/registrations`,
      rank,
      label: fullName || r.email,
    });
  }

  const sponsors: SearchResultItem[] = [];
  for (const es of sponsorsRaw) {
    if (!isEventScoped(es.eventId, eventId)) continue;
    const primary = resolvePrimaryContact(es.sponsor.contacts, {
      name: es.sponsor.contactName,
      email: es.sponsor.contactEmail,
    });
    const rank = bestFieldRank(
      [es.sponsor.companyName, primary.email, primary.name],
      q
    );
    if (rank === null) continue;
    sponsors.push({
      id: es.id,
      type: "sponsor",
      title: es.sponsor.companyName,
      subtitle: primary.email,
      href: `${base}/sponsorship`,
      rank,
      label: es.sponsor.companyName,
    });
  }

  const cfps: SearchResultItem[] = [];
  for (const c of cfpRaw) {
    if (!isEventScoped(c.eventId, eventId)) continue;
    const fullName = `${c.firstName} ${c.lastName}`.trim();
    const rank = bestFieldRank(
      [c.talkTitle, c.talkAbstract, fullName, c.email],
      q
    );
    if (rank === null) continue;
    cfps.push({
      id: c.id,
      type: "cfp",
      title: c.talkTitle,
      subtitle: `${fullName} · ${c.status}`,
      href: `${base}/cfp`,
      rank,
      label: c.talkTitle,
    });
  }

  const expenses: SearchResultItem[] = [];
  for (const e of expensesRaw) {
    if (!isEventScoped(e.category.eventId, eventId)) continue;
    const rank = bestFieldRank([e.description, e.vendor, e.notes], q);
    if (rank === null) continue;
    expenses.push({
      id: e.id,
      type: "expense",
      title: e.description,
      subtitle: [e.vendor, e.category.name].filter(Boolean).join(" · "),
      href: `${base}/expenses`,
      rank,
      label: e.description,
    });
  }

  const vendors: SearchResultItem[] = [];
  for (const v of vendorsRaw) {
    if (!isEventScoped(v.eventId, eventId)) continue;
    const rank = bestFieldRank([v.name, v.contactName, v.contactEmail], q);
    if (rank === null) continue;
    vendors.push({
      id: v.id,
      type: "vendor",
      title: v.name,
      subtitle: [v.contactName, v.contactEmail].filter(Boolean).join(" · "),
      href: `${base}/vendors`,
      rank,
      label: v.name,
    });
  }

  const groups = [
    groupItems("session", rankAndLimit(sessions, limit)),
    groupItems("registration", rankAndLimit(registrations, limit)),
    groupItems("sponsor", rankAndLimit(sponsors, limit)),
    groupItems("cfp", rankAndLimit(cfps, limit)),
    groupItems("expense", rankAndLimit(expenses, limit)),
    groupItems("vendor", rankAndLimit(vendors, limit)),
  ].filter((g): g is SearchResultGroup => g !== null);

  const total = groups.reduce((sum, g) => sum + g.items.length, 0);
  return { query, total, groups };
}
