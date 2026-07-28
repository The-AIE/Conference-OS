/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import { prisma } from "@/lib/db";
import type { CrmPipelineStage, CrmSubjectKind } from "@prisma/client";
import {
  buildRegistrationSystemTimeline,
  clampCrmPeoplePageSize,
  CRM_ROLE_LABELS,
  isCrmPersonKind,
  isCrmSubjectKind,
  matchPeopleQuery,
  mergeCrmTimeline,
  personDisplayName,
  resolvePipelineStage,
  type CrmPersonKind,
  type CrmPipelineStageValue,
  type CrmSubjectKindValue,
  type CrmTimelineItem,
} from "@/lib/crm/local-core";
import { getSiteOrganizationId } from "@/lib/crm/contact-spine";

export interface CrmPersonRow {
  kind: CrmPersonKind;
  /** All kinds when the same email appears as multiple roles. */
  kinds: CrmPersonKind[];
  id: string;
  /** Org-scoped contact spine id when known (#876). */
  contactId: string | null;
  name: string;
  email: string | null;
  organization: string | null;
  roles: string[];
  tags: string[];
  openTaskCount: number;
  href: string;
  /** CSV / outreach prospect — not an attendee. */
  isProspect?: boolean;
}

export interface ListCrmPeopleResult {
  people: CrmPersonRow[];
  /** Opaque cursor for the next page (contact id or synthetic key). */
  nextCursor: string | null;
  pageSize: number;
}

export interface CrmOrgRow {
  kind: "EVENT_SPONSOR";
  id: string;
  name: string;
  contactName: string | null;
  contactEmail: string | null;
  tierName: string;
  stage: CrmPipelineStageValue;
  paid: boolean;
  /** #876 deal amount for RevenueTarget forecast. */
  amountCents: number | null;
  expectedCloseAt: string | null;
  tags: string[];
  openTaskCount: number;
  href: string;
}

export interface CrmSubjectDetail {
  kind: CrmSubjectKindValue;
  id: string;
  name: string;
  email: string | null;
  organization: string | null;
  roles: string[];
  extra: Record<string, string | null | undefined>;
}

function subjectHref(
  slug: string,
  kind: CrmSubjectKindValue,
  id: string,
): string {
  return `/organizer/events/${slug}/crm/people/${kind}/${id}`;
}

function orgHref(slug: string, id: string): string {
  return `/organizer/events/${slug}/crm/people/EVENT_SPONSOR/${id}`;
}

async function loadTagMap(
  eventId: string,
  subjectKind: CrmSubjectKind,
  subjectIds: string[],
): Promise<Map<string, string[]>> {
  if (subjectIds.length === 0) return new Map();
  const rows = await prisma.crmTagAssignment.findMany({
    where: {
      eventId,
      subjectKind,
      subjectId: { in: subjectIds },
    },
    select: {
      subjectId: true,
      tag: { select: { name: true } },
    },
  });
  const map = new Map<string, string[]>();
  for (const row of rows) {
    const list = map.get(row.subjectId) ?? [];
    list.push(row.tag.name);
    map.set(row.subjectId, list);
  }
  return map;
}

async function loadOpenTaskCounts(
  eventId: string,
  subjectKind: CrmSubjectKind,
  subjectIds: string[],
): Promise<Map<string, number>> {
  if (subjectIds.length === 0) return new Map();
  const groups = await prisma.crmTask.groupBy({
    by: ["subjectId"],
    where: {
      eventId,
      subjectKind,
      subjectId: { in: subjectIds },
      completedAt: null,
    },
    _count: { _all: true },
  });
  return new Map(groups.map((g) => [g.subjectId, g._count._all]));
}

/**
 * #876 contact-first people list with real pagination (no silent 2k cap).
 * Prefers CrmContact rows linked to this event (or org prospects); falls back
 * to event-scoped subject rows that are not yet linked.
 */
export async function listCrmPeople(
  eventId: string,
  slug: string,
  opts?: {
    q?: string;
    kind?: string | null;
    cursor?: string | null;
    limit?: number | null;
  },
): Promise<ListCrmPeopleResult> {
  const pageSize = clampCrmPeoplePageSize(opts?.limit);
  const kindFilter = opts?.kind ?? null;
  const q = opts?.q ?? "";
  const cursor = opts?.cursor?.trim() || null;

  const organizationId = await getSiteOrganizationId();
  const people: CrmPersonRow[] = [];

  if (organizationId) {
    // Contacts with a link to this event, plus unlinked prospects for outreach.
    const contacts = await prisma.crmContact.findMany({
      where: {
        organizationId,
        OR: [
          { links: { some: { eventId } } },
          {
            isProspect: true,
            links: { none: { subjectKind: "REGISTRATION" } },
          },
        ],
      },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        companyName: true,
        isProspect: true,
        tags: true,
        roleHints: true,
        links: {
          where: {
            OR: [{ eventId }, { eventId: null }],
          },
          select: {
            subjectKind: true,
            subjectId: true,
            eventId: true,
          },
        },
      },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { email: "asc" }],
    });

    const subjectIdsByKind = new Map<string, string[]>();
    for (const c of contacts) {
      for (const link of c.links) {
        if (link.subjectKind === "EVENT_SPONSOR") continue;
        if (!isCrmPersonKind(link.subjectKind) && link.subjectKind !== "PARTNER") {
          continue;
        }
        const list = subjectIdsByKind.get(link.subjectKind) ?? [];
        list.push(link.subjectId);
        subjectIdsByKind.set(link.subjectKind, list);
      }
    }

    const kindKeys = Array.from(subjectIdsByKind.keys()) as CrmSubjectKind[];
    const tagMaps = new Map<string, Map<string, string[]>>();
    const taskMaps = new Map<string, Map<string, number>>();
    await Promise.all(
      kindKeys.map(async (k) => {
        const ids = subjectIdsByKind.get(k) ?? [];
        tagMaps.set(k, await loadTagMap(eventId, k, ids));
        taskMaps.set(k, await loadOpenTaskCounts(eventId, k, ids));
      }),
    );

    for (const c of contacts) {
      const kinds: CrmPersonKind[] = [];
      const roles: string[] = [];
      const tags = new Set<string>(c.tags ?? []);
      let openTaskCount = 0;
      let primaryKind: CrmPersonKind = "PARTNER";
      let primaryId = c.id;
      let href = subjectHref(slug, "PARTNER", c.id);

      const eventLinks = c.links.filter(
        (l) => l.eventId === eventId || l.eventId == null,
      );
      for (const link of eventLinks) {
        if (link.subjectKind === "EVENT_SPONSOR") continue;
        if (!isCrmPersonKind(link.subjectKind)) {
          if (link.subjectKind === "PARTNER") {
            if (!kinds.includes("PARTNER")) kinds.push("PARTNER");
            roles.push(CRM_ROLE_LABELS.PARTNER);
          }
          continue;
        }
        if (!kinds.includes(link.subjectKind)) kinds.push(link.subjectKind);
        roles.push(CRM_ROLE_LABELS[link.subjectKind]);
        for (const t of tagMaps.get(link.subjectKind)?.get(link.subjectId) ?? []) {
          tags.add(t);
        }
        openTaskCount +=
          taskMaps.get(link.subjectKind)?.get(link.subjectId) ?? 0;

        // Prefer registration as canonical detail.
        if (
          link.subjectKind === "REGISTRATION" ||
          (primaryKind === "PARTNER" && link.subjectKind !== "PARTNER")
        ) {
          primaryKind = link.subjectKind;
          primaryId = link.subjectId;
          href = subjectHref(slug, link.subjectKind, link.subjectId);
        }
      }

      if (kinds.length === 0) {
        kinds.push("PARTNER");
        for (const hint of c.roleHints ?? []) {
          roles.push(hint);
        }
        if (roles.length === 0) roles.push(CRM_ROLE_LABELS.PARTNER);
      }

      people.push({
        kind: primaryKind,
        kinds,
        id: primaryId,
        contactId: c.id,
        name: personDisplayName(c),
        email: c.email,
        organization: c.companyName,
        roles: Array.from(new Set(roles)),
        tags: Array.from(tags),
        openTaskCount,
        href,
        isProspect: c.isProspect,
      });
    }
  }

  // Fallback subjects not yet represented by a contact (pre-backfill / no org).
  // Cap per-source scans to avoid unbounded memory after the silent 2k cap was
  // removed; contact-first path is the durable scale path after backfill.
  const FALLBACK_TAKE = 5000;
  const linkedSubjectKeys = new Set(
    people.flatMap((p) => p.kinds.map((k) => `${k}:${p.id}`)),
  );
  // When the event already has contact links, skip reloading every subject row
  // for emails already on the contact spine (major win on large events).
  const contactEmails = new Set(
    people
      .map((p) => p.email?.trim().toLowerCase())
      .filter((e): e is string => Boolean(e)),
  );

  const [registrations, speakers, sponsors, vendors, volunteers] =
    await Promise.all([
      prisma.registration.findMany({
        where: { eventId },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          organization: true,
        },
        orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
        take: FALLBACK_TAKE,
      }),
      prisma.cfpSubmission.findMany({
        where: {
          eventId,
          status: { in: ["ACCEPTED", "CONFIRMED"] },
        },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          organization: true,
        },
        orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
        take: FALLBACK_TAKE,
      }),
      prisma.eventSponsor.findMany({
        where: { eventId },
        select: {
          sponsor: {
            select: {
              id: true,
              companyName: true,
              contactName: true,
              contactEmail: true,
            },
          },
        },
        take: FALLBACK_TAKE,
      }),
      prisma.vendor.findMany({
        where: { eventId },
        select: {
          id: true,
          name: true,
          contactName: true,
          contactEmail: true,
        },
        orderBy: { name: "asc" },
        take: FALLBACK_TAKE,
      }),
      prisma.volunteerSignup.findMany({
        where: { eventId },
        select: {
          id: true,
          name: true,
          email: true,
        },
        orderBy: { name: "asc" },
        take: FALLBACK_TAKE,
      }),
    ]);

  const sponsorContacts = new Map<
    string,
    {
      id: string;
      companyName: string;
      contactName: string;
      contactEmail: string;
    }
  >();
  for (const es of sponsors) {
    if (!sponsorContacts.has(es.sponsor.id)) {
      sponsorContacts.set(es.sponsor.id, {
        id: es.sponsor.id,
        companyName: es.sponsor.companyName,
        contactName: es.sponsor.contactName,
        contactEmail: es.sponsor.contactEmail,
      });
    }
  }

  const regIds = registrations.map((r) => r.id);
  const speakerIds = speakers.map((s) => s.id);
  const sponsorIds = Array.from(sponsorContacts.keys());
  const vendorIds = vendors.map((v) => v.id);
  const volunteerIds = volunteers.map((v) => v.id);

  const [
    regTags,
    speakerTags,
    sponsorTags,
    vendorTags,
    volunteerTags,
    regTasks,
    speakerTasks,
    sponsorTasks,
    vendorTasks,
    volunteerTasks,
  ] = await Promise.all([
    loadTagMap(eventId, "REGISTRATION", regIds),
    loadTagMap(eventId, "SPEAKER", speakerIds),
    loadTagMap(eventId, "SPONSOR_CONTACT", sponsorIds),
    loadTagMap(eventId, "VENDOR", vendorIds),
    loadTagMap(eventId, "VOLUNTEER", volunteerIds),
    loadOpenTaskCounts(eventId, "REGISTRATION", regIds),
    loadOpenTaskCounts(eventId, "SPEAKER", speakerIds),
    loadOpenTaskCounts(eventId, "SPONSOR_CONTACT", sponsorIds),
    loadOpenTaskCounts(eventId, "VENDOR", vendorIds),
    loadOpenTaskCounts(eventId, "VOLUNTEER", volunteerIds),
  ]);

  function pushFallback(row: CrmPersonRow) {
    const key = `${row.kind}:${row.id}`;
    if (linkedSubjectKeys.has(key)) return;
    // Also skip if email already on a contact row.
    if (row.email) {
      const em = row.email.trim().toLowerCase();
      if (contactEmails.has(em)) return;
    }
    people.push(row);
    linkedSubjectKeys.add(key);
    if (row.email) contactEmails.add(row.email.trim().toLowerCase());
  }

  for (const r of registrations) {
    pushFallback({
      kind: "REGISTRATION",
      kinds: ["REGISTRATION"],
      id: r.id,
      contactId: null,
      name: personDisplayName(r),
      email: r.email,
      organization: r.organization,
      roles: [CRM_ROLE_LABELS.REGISTRATION],
      tags: regTags.get(r.id) ?? [],
      openTaskCount: regTasks.get(r.id) ?? 0,
      href: subjectHref(slug, "REGISTRATION", r.id),
    });
  }
  for (const s of speakers) {
    pushFallback({
      kind: "SPEAKER",
      kinds: ["SPEAKER"],
      id: s.id,
      contactId: null,
      name: personDisplayName(s),
      email: s.email,
      organization: s.organization,
      roles: [CRM_ROLE_LABELS.SPEAKER],
      tags: speakerTags.get(s.id) ?? [],
      openTaskCount: speakerTasks.get(s.id) ?? 0,
      href: subjectHref(slug, "SPEAKER", s.id),
    });
  }
  for (const c of sponsorContacts.values()) {
    pushFallback({
      kind: "SPONSOR_CONTACT",
      kinds: ["SPONSOR_CONTACT"],
      id: c.id,
      contactId: null,
      name: c.contactName || c.companyName,
      email: c.contactEmail,
      organization: c.companyName,
      roles: [CRM_ROLE_LABELS.SPONSOR_CONTACT],
      tags: sponsorTags.get(c.id) ?? [],
      openTaskCount: sponsorTasks.get(c.id) ?? 0,
      href: subjectHref(slug, "SPONSOR_CONTACT", c.id),
    });
  }
  for (const v of vendors) {
    pushFallback({
      kind: "VENDOR",
      kinds: ["VENDOR"],
      id: v.id,
      contactId: null,
      name: v.contactName || v.name,
      email: v.contactEmail,
      organization: v.name,
      roles: [CRM_ROLE_LABELS.VENDOR],
      tags: vendorTags.get(v.id) ?? [],
      openTaskCount: vendorTasks.get(v.id) ?? 0,
      href: subjectHref(slug, "VENDOR", v.id),
    });
  }
  for (const v of volunteers) {
    pushFallback({
      kind: "VOLUNTEER",
      kinds: ["VOLUNTEER"],
      id: v.id,
      contactId: null,
      name: v.name,
      email: v.email,
      organization: null,
      roles: [CRM_ROLE_LABELS.VOLUNTEER],
      tags: volunteerTags.get(v.id) ?? [],
      openTaskCount: volunteerTasks.get(v.id) ?? 0,
      href: subjectHref(slug, "VOLUNTEER", v.id),
    });
  }

  const merged = people.filter((p) => {
    if (
      kindFilter &&
      kindFilter !== "all" &&
      !p.kinds.includes(kindFilter as CrmPersonKind)
    ) {
      return false;
    }
    return matchPeopleQuery(p, q);
  });
  merged.sort((a, b) => {
    const byName = a.name.localeCompare(b.name);
    if (byName !== 0) return byName;
    return (a.contactId ?? a.id).localeCompare(b.contactId ?? b.id);
  });

  // Cursor = last contactId|id from previous page.
  let start = 0;
  if (cursor) {
    const idx = merged.findIndex(
      (p) => (p.contactId ?? p.id) === cursor || p.id === cursor,
    );
    start = idx >= 0 ? idx + 1 : 0;
  }
  const page = merged.slice(start, start + pageSize);
  const last = page[page.length - 1];
  const nextCursor =
    start + pageSize < merged.length && last
      ? (last.contactId ?? last.id)
      : null;

  return { people: page, nextCursor, pageSize };
}

export async function listCrmOrgs(
  eventId: string,
  slug: string,
  opts?: { q?: string },
): Promise<CrmOrgRow[]> {
  const deals = await prisma.eventSponsor.findMany({
    where: { eventId },
    select: {
      id: true,
      paid: true,
      pipelineStage: true,
      pipelineAmountCents: true,
      expectedCloseAt: true,
      sponsor: {
        select: {
          companyName: true,
          contactName: true,
          contactEmail: true,
        },
      },
      tier: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  const ids = deals.map((d) => d.id);
  const [tags, tasks] = await Promise.all([
    loadTagMap(eventId, "EVENT_SPONSOR", ids),
    loadOpenTaskCounts(eventId, "EVENT_SPONSOR", ids),
  ]);

  const q = opts?.q?.trim().toLowerCase() ?? "";
  return deals
    .map((d) => {
      const stage = resolvePipelineStage({
        paid: d.paid,
        pipelineStage: d.pipelineStage,
      });
      return {
        kind: "EVENT_SPONSOR" as const,
        id: d.id,
        name: d.sponsor.companyName,
        contactName: d.sponsor.contactName,
        contactEmail: d.sponsor.contactEmail,
        tierName: d.tier.name,
        stage,
        paid: d.paid,
        amountCents: d.pipelineAmountCents,
        expectedCloseAt: d.expectedCloseAt?.toISOString() ?? null,
        tags: tags.get(d.id) ?? [],
        openTaskCount: tasks.get(d.id) ?? 0,
        href: orgHref(slug, d.id),
      };
    })
    .filter((row) => {
      if (!q) return true;
      const hay = [
        row.name,
        row.contactName ?? "",
        row.contactEmail ?? "",
        row.tierName,
        row.stage,
        ...row.tags,
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
}

export async function listCrmPipelineDeals(eventId: string, slug: string) {
  return listCrmOrgs(eventId, slug);
}

export async function resolveCrmSubject(
  eventId: string,
  kind: string,
  id: string,
): Promise<CrmSubjectDetail | null> {
  if (!isCrmSubjectKind(kind)) return null;

  switch (kind) {
    case "REGISTRATION": {
      const r = await prisma.registration.findFirst({
        where: { id, eventId },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          organization: true,
          jobTitle: true,
          phone: true,
          status: true,
          checkInAt: true,
        },
      });
      if (!r) return null;
      return {
        kind,
        id: r.id,
        name: personDisplayName(r),
        email: r.email,
        organization: r.organization,
        roles: [CRM_ROLE_LABELS.REGISTRATION],
        extra: {
          jobTitle: r.jobTitle,
          phone: r.phone,
          status: r.status,
          checkInAt: r.checkInAt?.toISOString() ?? null,
        },
      };
    }
    case "SPEAKER": {
      const s = await prisma.cfpSubmission.findFirst({
        where: { id, eventId },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          organization: true,
          jobTitle: true,
          status: true,
          talkTitle: true,
        },
      });
      if (!s) return null;
      return {
        kind,
        id: s.id,
        name: personDisplayName(s),
        email: s.email,
        organization: s.organization,
        roles: [CRM_ROLE_LABELS.SPEAKER],
        extra: {
          jobTitle: s.jobTitle,
          status: s.status,
          talkTitle: s.talkTitle,
        },
      };
    }
    case "SPONSOR_CONTACT": {
      const sponsor = await prisma.sponsor.findFirst({
        where: {
          id,
          events: { some: { eventId } },
        },
        select: {
          id: true,
          companyName: true,
          contactName: true,
          contactEmail: true,
          contactPhone: true,
          website: true,
        },
      });
      if (!sponsor) return null;
      return {
        kind,
        id: sponsor.id,
        name: sponsor.contactName || sponsor.companyName,
        email: sponsor.contactEmail,
        organization: sponsor.companyName,
        roles: [CRM_ROLE_LABELS.SPONSOR_CONTACT],
        extra: {
          phone: sponsor.contactPhone,
          website: sponsor.website,
        },
      };
    }
    case "EVENT_SPONSOR": {
      const es = await prisma.eventSponsor.findFirst({
        where: { id, eventId },
        select: {
          id: true,
          paid: true,
          pipelineStage: true,
          pipelineAmountCents: true,
          expectedCloseAt: true,
          notes: true,
          boothNumber: true,
          sponsor: {
            select: {
              companyName: true,
              contactName: true,
              contactEmail: true,
            },
          },
          tier: { select: { name: true } },
        },
      });
      if (!es) return null;
      const stage = resolvePipelineStage({
        paid: es.paid,
        pipelineStage: es.pipelineStage,
      });
      return {
        kind,
        id: es.id,
        name: es.sponsor.companyName,
        email: es.sponsor.contactEmail,
        organization: es.sponsor.companyName,
        roles: [CRM_ROLE_LABELS.EVENT_SPONSOR],
        extra: {
          contactName: es.sponsor.contactName,
          tier: es.tier.name,
          stage,
          paid: es.paid ? "yes" : "no",
          amountCents:
            es.pipelineAmountCents != null
              ? String(es.pipelineAmountCents)
              : null,
          expectedCloseAt: es.expectedCloseAt?.toISOString() ?? null,
          boothNumber: es.boothNumber,
          notes: es.notes,
        },
      };
    }
    case "PARTNER": {
      // Scope to contacts linked to this event (or self-linked PARTNER for import).
      const contact = await prisma.crmContact.findFirst({
        where: {
          id,
          OR: [
            { links: { some: { eventId, subjectKind: "PARTNER", subjectId: id } } },
            { links: { some: { eventId } } },
          ],
        },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          companyName: true,
          jobTitle: true,
          phone: true,
          isProspect: true,
          tags: true,
          roleHints: true,
        },
      });
      if (!contact) return null;
      return {
        kind,
        id: contact.id,
        name: personDisplayName(contact),
        email: contact.email,
        organization: contact.companyName,
        roles: [CRM_ROLE_LABELS.PARTNER],
        extra: {
          jobTitle: contact.jobTitle,
          phone: contact.phone,
          isProspect: contact.isProspect ? "yes" : "no",
          tags: contact.tags.join(", ") || null,
          roleHints: contact.roleHints.join(", ") || null,
        },
      };
    }
    case "VENDOR": {
      const v = await prisma.vendor.findFirst({
        where: { id, eventId },
        select: {
          id: true,
          name: true,
          contactName: true,
          contactEmail: true,
          contactPhone: true,
          website: true,
          notes: true,
        },
      });
      if (!v) return null;
      return {
        kind,
        id: v.id,
        name: v.contactName || v.name,
        email: v.contactEmail,
        organization: v.name,
        roles: [CRM_ROLE_LABELS.VENDOR],
        extra: {
          phone: v.contactPhone,
          website: v.website,
          notes: v.notes,
        },
      };
    }
    case "VOLUNTEER": {
      const v = await prisma.volunteerSignup.findFirst({
        where: { id, eventId },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          status: true,
          notes: true,
          need: { select: { title: true } },
        },
      });
      if (!v) return null;
      return {
        kind,
        id: v.id,
        name: v.name,
        email: v.email,
        organization: null,
        roles: [CRM_ROLE_LABELS.VOLUNTEER],
        extra: {
          phone: v.phone,
          status: v.status,
          shift: v.need.title,
          notes: v.notes,
        },
      };
    }
    default:
      return null;
  }
}

export async function loadCrmSubjectEnrichment(
  eventId: string,
  kind: CrmSubjectKindValue,
  subjectId: string,
) {
  const subjectKind = kind as CrmSubjectKind;
  const [notes, tasks, tags, activities] = await Promise.all([
    prisma.crmNote.findMany({
      where: { eventId, subjectKind, subjectId },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
    prisma.crmTask.findMany({
      where: { eventId, subjectKind, subjectId },
      orderBy: [{ completedAt: "asc" }, { dueAt: "asc" }, { createdAt: "desc" }],
      take: 100,
    }),
    prisma.crmTagAssignment.findMany({
      where: { eventId, subjectKind, subjectId },
      select: {
        id: true,
        tag: { select: { id: true, name: true, color: true } },
      },
      orderBy: { createdAt: "asc" },
    }),
    prisma.crmActivity.findMany({
      where: { eventId, subjectKind, subjectId },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
  ]);

  return {
    notes: notes.map((n) => ({
      id: n.id,
      body: n.body,
      createdAt: n.createdAt.toISOString(),
      createdByClerkId: n.createdByClerkId,
    })),
    tasks: tasks.map((t) => ({
      id: t.id,
      title: t.title,
      dueAt: t.dueAt?.toISOString() ?? null,
      completedAt: t.completedAt?.toISOString() ?? null,
      createdAt: t.createdAt.toISOString(),
    })),
    tags: tags.map((a) => ({
      assignmentId: a.id,
      id: a.tag.id,
      name: a.tag.name,
      color: a.tag.color,
    })),
    activities: activities.map((a) => ({
      id: a.id,
      kind: a.kind,
      summary: a.summary,
      createdAt: a.createdAt.toISOString(),
      actorClerkId: a.actorClerkId,
    })),
  };
}

export async function buildSubjectTimeline(
  eventId: string,
  kind: CrmSubjectKindValue,
  subjectId: string,
  detail: CrmSubjectDetail,
): Promise<CrmTimelineItem[]> {
  const crmRows = await prisma.crmActivity.findMany({
    where: {
      eventId,
      subjectKind: kind as CrmSubjectKind,
      subjectId,
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });

  const crmItems: CrmTimelineItem[] = crmRows.map((a) => ({
    id: a.id,
    kind: a.kind,
    summary: a.summary,
    at: a.createdAt,
    source: "crm" as const,
  }));

  let systemItems: CrmTimelineItem[] = [];

  if (kind === "REGISTRATION") {
    const reg = await prisma.registration.findFirst({
      where: { id: subjectId, eventId },
      select: {
        id: true,
        createdAt: true,
        checkInAt: true,
        status: true,
        email: true,
      },
    });
    if (reg) {
      const broadcasts = await prisma.broadcastRecipient.findMany({
        where: {
          registrationId: reg.id,
          broadcast: { eventId, sentAt: { not: null } },
        },
        select: {
          id: true,
          broadcast: { select: { subject: true, sentAt: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 20,
      });
      systemItems = buildRegistrationSystemTimeline({
        registrationId: reg.id,
        createdAt: reg.createdAt,
        checkInAt: reg.checkInAt,
        status: reg.status,
        broadcastHits: broadcasts
          .filter((b) => b.broadcast.sentAt)
          .map((b) => ({
            id: b.id,
            sentAt: b.broadcast.sentAt!,
            subject: b.broadcast.subject,
          })),
      });
    }
  } else if (kind === "EVENT_SPONSOR") {
    const es = await prisma.eventSponsor.findFirst({
      where: { id: subjectId, eventId },
      select: {
        id: true,
        createdAt: true,
        paid: true,
        pipelineStage: true,
      },
    });
    if (es) {
      systemItems.push({
        id: `deal-created-${es.id}`,
        kind: "deal_created",
        summary: "Sponsor deal created",
        at: es.createdAt,
        source: "system",
      });
      if (es.paid) {
        systemItems.push({
          id: `deal-paid-${es.id}`,
          kind: "paid",
          summary: "Marked paid",
          at: es.createdAt,
          source: "system",
        });
      }
      const stage = resolvePipelineStage({
        paid: es.paid,
        pipelineStage: es.pipelineStage,
      });
      systemItems.push({
        id: `deal-stage-${es.id}`,
        kind: "stage",
        summary: `Pipeline stage: ${stage}`,
        at: es.createdAt,
        source: "system",
      });
    }
  } else {
    systemItems.push({
      id: `subject-${kind}-${subjectId}`,
      kind: "record",
      summary: `${detail.roles[0] ?? kind} record`,
      at: new Date(0),
      source: "system",
    });
  }

  return mergeCrmTimeline(systemItems, crmItems);
}

export async function listEventCrmTags(eventId: string) {
  return prisma.crmTag.findMany({
    where: { eventId },
    orderBy: { name: "asc" },
    select: { id: true, name: true, color: true },
  });
}

export async function recordCrmActivity(input: {
  eventId: string;
  subjectKind: CrmSubjectKind;
  subjectId: string;
  kind: string;
  summary: string;
  actorClerkId?: string | null;
  payload?: Record<string, string | number | boolean | null>;
}) {
  return prisma.crmActivity.create({
    data: {
      eventId: input.eventId,
      subjectKind: input.subjectKind,
      subjectId: input.subjectId,
      kind: input.kind,
      summary: input.summary,
      actorClerkId: input.actorClerkId ?? null,
      payload: input.payload ?? undefined,
    },
  });
}

export type { CrmPipelineStage, CrmSubjectKind };
export { isCrmPersonKind, isCrmSubjectKind };
