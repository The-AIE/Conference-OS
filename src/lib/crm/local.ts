/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";
import type { CrmPipelineStage, CrmSubjectKind } from "@prisma/client";
import {
  buildRegistrationSystemTimeline,
  clampCrmPeoplePageSize,
  CRM_ROLE_LABELS,
  isCrmPersonKind,
  isCrmPipelineStage,
  isCrmSubjectKind,
  isValidCrmNoteBody,
  isValidCrmTagName,
  isValidCrmTaskTitle,
  matchPeopleQuery,
  mergeCrmTimeline,
  normalizeCrmNoteBody,
  normalizeCrmTagName,
  normalizeCrmTaskTitle,
  personDisplayName,
  resolvePipelineStage,
  type CrmPersonKind,
  type CrmPipelineStageValue,
  type CrmSubjectKindValue,
  type CrmTimelineItem,
} from "@/lib/crm/local-core";
import { getSiteOrganizationId } from "@/lib/crm/contact-spine";
import {
  subjectKindWriteFields,
} from "@/lib/crm/registry";
import {
  isSponsorPipelineUserError,
  loadSponsorPipeline,
  persistSponsorPipelineStage,
  resolveSponsorDealStageKey,
  type SponsorPipelineStageDto,
} from "@/lib/crm/sponsor-pipeline";
import {
  PRIMARY_CONTACTS_SELECT,
  primaryFromSponsor,
} from "@/lib/org-partner-contacts";

const log = createLogger("crm-local-people");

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
  /**
   * True when one or more not-yet-backfilled source tables hit the safety
   * ceiling (#1598) and some legacy (pre-contact-spine) rows for this event
   * are not represented in `people`. This is a LOUD signal, not a silent
   * drop: it is always returned to the caller, logged, and the UI renders a
   * banner pointing at the backfill script. Contacts already on the spine
   * (the durable, growing majority of rows) are never subject to this cap.
   */
  truncated: boolean;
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

export interface CrmPipelineDealRow extends Omit<CrmOrgRow, "stage"> {
  /** Dynamic CrmPipelineStageDef.key. */
  stage: string;
  /** False when a legacy fallback key has no configured board column. */
  stageConfigured: boolean;
}

export interface CrmPipelineBoardData {
  stages: SponsorPipelineStageDto[];
  deals: CrmPipelineDealRow[];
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

  // Fallback subjects not yet represented by a contact (pre-backfill / no
  // org, or a subject written between backfill runs). #1598: the original
  // 2,000-row overall cap — and its 5,000-per-table successor — both
  // silently dropped rows once an event outgrew the limit. Real pagination
  // for this path means: never drop a row without saying so. The ceiling
  // below is a memory safety net, not a data-loss mechanism — if it is ever
  // actually hit, `truncated` is set true, the event is logged so ops can
  // see it, and the UI surfaces a banner pointing at the backfill script
  // (which is the actual fix: linking every legacy subject to a CrmContact
  // moves it onto the uncapped, durable contact-first path above).
  const FALLBACK_SAFETY_CEILING = 25_000;
  let truncated = false;
  // #1598 review round 2 (Codex note): query ceiling+1 and slice back down,
  // so a source table with EXACTLY the ceiling's worth of rows doesn't
  // trigger a false-positive truncation banner — only a genuine overflow does.
  function capFallback<T>(source: string, rows: T[]): T[] {
    if (rows.length > FALLBACK_SAFETY_CEILING) {
      truncated = true;
      log.error(
        `listCrmPeople fallback ceiling hit for ${source} on event ${eventId} ` +
          `(> ${FALLBACK_SAFETY_CEILING} rows). Some legacy records are not ` +
          `shown. Run the CRM contact-spine backfill for this organization.`,
      );
      return rows.slice(0, FALLBACK_SAFETY_CEILING);
    }
    return rows;
  }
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

  const [rawRegistrations, rawSpeakers, rawSponsors, rawVendors, rawVolunteers] =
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
        take: FALLBACK_SAFETY_CEILING + 1,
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
        take: FALLBACK_SAFETY_CEILING + 1,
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
              ...PRIMARY_CONTACTS_SELECT,
            },
          },
        },
        take: FALLBACK_SAFETY_CEILING + 1,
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
        take: FALLBACK_SAFETY_CEILING + 1,
      }),
      prisma.volunteerSignup.findMany({
        where: { eventId },
        select: {
          id: true,
          name: true,
          email: true,
        },
        orderBy: { name: "asc" },
        take: FALLBACK_SAFETY_CEILING + 1,
      }),
    ]);

  const registrations = capFallback("registration", rawRegistrations);
  const speakers = capFallback("cfpSubmission", rawSpeakers);
  const sponsors = capFallback("eventSponsor", rawSponsors);
  const vendors = capFallback("vendor", rawVendors);
  const volunteers = capFallback("volunteerSignup", rawVolunteers);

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
      const primary = primaryFromSponsor(es.sponsor);
      sponsorContacts.set(es.sponsor.id, {
        id: es.sponsor.id,
        companyName: es.sponsor.companyName,
        contactName: primary.name,
        contactEmail: primary.email,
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

  return { people: page, nextCursor, pageSize, truncated };
}

async function loadCrmOrgDealRows(eventId: string) {
  const deals = await prisma.eventSponsor.findMany({
    where: { eventId },
    select: {
      id: true,
      paid: true,
      pipelineStage: true,
      pipelineStageId: true,
      pipelineStageDef: {
        select: { id: true, key: true, pipelineId: true },
      },
      pipelineAmountCents: true,
      expectedCloseAt: true,
      sponsor: {
        select: {
          companyName: true,
          contactName: true,
          contactEmail: true,
          ...PRIMARY_CONTACTS_SELECT,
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

  return { deals, tags, tasks };
}

export async function listCrmOrgs(
  eventId: string,
  slug: string,
  opts?: { q?: string },
): Promise<CrmOrgRow[]> {
  const { deals, tags, tasks } = await loadCrmOrgDealRows(eventId);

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
        contactName: primaryFromSponsor(d.sponsor).name,
        contactEmail: primaryFromSponsor(d.sponsor).email,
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

export async function listCrmPipelineDeals(
  eventId: string,
  slug: string,
): Promise<CrmPipelineBoardData> {
  const [pipeline, loaded] = await Promise.all([
    loadSponsorPipeline(),
    loadCrmOrgDealRows(eventId),
  ]);
  const configuredStageKeys = new Set(
    pipeline.stages.map((stage) => stage.key),
  );
  const deals = loaded.deals.map((deal): CrmPipelineDealRow => {
    const primary = primaryFromSponsor(deal.sponsor);
    const stage = resolveSponsorDealStageKey(deal, pipeline);
    return {
      kind: "EVENT_SPONSOR",
      id: deal.id,
      name: deal.sponsor.companyName,
      contactName: primary.name,
      contactEmail: primary.email,
      tierName: deal.tier.name,
      stage,
      stageConfigured: configuredStageKeys.has(stage),
      paid: deal.paid,
      amountCents: deal.pipelineAmountCents,
      expectedCloseAt: deal.expectedCloseAt?.toISOString() ?? null,
      tags: loaded.tags.get(deal.id) ?? [],
      openTaskCount: loaded.tasks.get(deal.id) ?? 0,
      href: orgHref(slug, deal.id),
    };
  });

  return { stages: pipeline.stages, deals };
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
          ...PRIMARY_CONTACTS_SELECT,
        },
      });
      if (!sponsor) return null;
      const primary = primaryFromSponsor(sponsor);
      return {
        kind,
        id: sponsor.id,
        name: primary.name || sponsor.companyName,
        email: primary.email,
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
              ...PRIMARY_CONTACTS_SELECT,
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
        email: primaryFromSponsor(es.sponsor).email,
        organization: es.sponsor.companyName,
        roles: [CRM_ROLE_LABELS.EVENT_SPONSOR],
        extra: {
          contactName: primaryFromSponsor(es.sponsor).name,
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
      ...subjectKindWriteFields(input.subjectKind),
      subjectId: input.subjectId,
      kind: input.kind,
      summary: input.summary,
      actorClerkId: input.actorClerkId ?? null,
      payload: input.payload ?? undefined,
    },
  });
}

// ─── MCP / agent write path (F-25 dry-run) ───────────────────────────────
// Auth is enforced by MCP ACL before these run. No parallel query surface.

export type CrmMutationResult<T extends Record<string, unknown> = Record<string, unknown>> =
  | ({ ok: true; dryRun: true; preview: T } & { applied?: never })
  | ({ ok: true; dryRun: false; applied: T } & { preview?: never })
  | { ok: false; error: string };

async function assertCrmSubject(
  eventId: string,
  kind: string,
  subjectId: string,
): Promise<{ ok: true; kind: CrmSubjectKind } | { ok: false; error: string }> {
  if (!isCrmSubjectKind(kind)) {
    return { ok: false, error: "Invalid CRM subject kind" };
  }
  const detail = await resolveCrmSubject(eventId, kind, subjectId);
  if (!detail) {
    return { ok: false, error: "Subject not found for this event" };
  }
  return { ok: true, kind: kind as CrmSubjectKind };
}

/**
 * Add a CRM note on a subject. Delegates identity/scoping to resolveCrmSubject.
 * When dryRun is true (default for MCP), validates and returns a preview only.
 */
export async function addCrmNote(input: {
  eventId: string;
  subjectKind: string;
  subjectId: string;
  body: string;
  actorClerkId?: string | null;
  dryRun?: boolean;
}): Promise<CrmMutationResult<{ body: string; subjectKind: string; subjectId: string; noteId?: string }>> {
  const subject = await assertCrmSubject(
    input.eventId,
    input.subjectKind,
    input.subjectId,
  );
  if (!subject.ok) return { ok: false, error: subject.error };

  if (!isValidCrmNoteBody(input.body)) {
    return { ok: false, error: "Note must be 1–8000 characters" };
  }
  const body = normalizeCrmNoteBody(input.body);
  const dryRun = input.dryRun !== false;

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      preview: {
        body,
        subjectKind: subject.kind,
        subjectId: input.subjectId,
      },
    };
  }

  const note = await prisma.crmNote.create({
    data: {
      eventId: input.eventId,
      ...subjectKindWriteFields(subject.kind),
      subjectId: input.subjectId,
      body,
      createdByClerkId: input.actorClerkId ?? null,
    },
    select: { id: true },
  });

  await recordCrmActivity({
    eventId: input.eventId,
    subjectKind: subject.kind,
    subjectId: input.subjectId,
    kind: "note_added",
    summary: "Note added",
    actorClerkId: input.actorClerkId ?? null,
    payload: { noteId: note.id },
  });

  return {
    ok: true,
    dryRun: false,
    applied: {
      noteId: note.id,
      body,
      subjectKind: subject.kind,
      subjectId: input.subjectId,
    },
  };
}

/**
 * Create a CRM task on a subject. dryRun previews without writing.
 */
export async function addCrmTask(input: {
  eventId: string;
  subjectKind: string;
  subjectId: string;
  title: string;
  dueAtIso?: string | null;
  actorClerkId?: string | null;
  dryRun?: boolean;
}): Promise<
  CrmMutationResult<{
    title: string;
    dueAt: string | null;
    subjectKind: string;
    subjectId: string;
    taskId?: string;
  }>
> {
  const subject = await assertCrmSubject(
    input.eventId,
    input.subjectKind,
    input.subjectId,
  );
  if (!subject.ok) return { ok: false, error: subject.error };

  if (!isValidCrmTaskTitle(input.title)) {
    return { ok: false, error: "Task title must be 1–240 characters" };
  }
  const title = normalizeCrmTaskTitle(input.title);
  let dueAt: Date | null = null;
  if (input.dueAtIso && String(input.dueAtIso).trim()) {
    const parsed = new Date(input.dueAtIso);
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, error: "Invalid due date" };
    }
    dueAt = parsed;
  }
  const dryRun = input.dryRun !== false;
  const dueAtIso = dueAt?.toISOString() ?? null;

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      preview: {
        title,
        dueAt: dueAtIso,
        subjectKind: subject.kind,
        subjectId: input.subjectId,
      },
    };
  }

  const task = await prisma.crmTask.create({
    data: {
      eventId: input.eventId,
      ...subjectKindWriteFields(subject.kind),
      subjectId: input.subjectId,
      title,
      dueAt,
      createdByClerkId: input.actorClerkId ?? null,
    },
    select: { id: true },
  });

  await recordCrmActivity({
    eventId: input.eventId,
    subjectKind: subject.kind,
    subjectId: input.subjectId,
    kind: "task_created",
    summary: `Task created: ${title}`,
    actorClerkId: input.actorClerkId ?? null,
    payload: { taskId: task.id },
  });

  return {
    ok: true,
    dryRun: false,
    applied: {
      taskId: task.id,
      title,
      dueAt: dueAtIso,
      subjectKind: subject.kind,
      subjectId: input.subjectId,
    },
  };
}

/**
 * Upsert a tag name on a subject for the event. dryRun previews without writing.
 */
export async function assignCrmTag(input: {
  eventId: string;
  subjectKind: string;
  subjectId: string;
  tagName: string;
  actorClerkId?: string | null;
  dryRun?: boolean;
}): Promise<
  CrmMutationResult<{
    tagName: string;
    subjectKind: string;
    subjectId: string;
    tagId?: string;
  }>
> {
  const subject = await assertCrmSubject(
    input.eventId,
    input.subjectKind,
    input.subjectId,
  );
  if (!subject.ok) return { ok: false, error: subject.error };

  if (!isValidCrmTagName(input.tagName)) {
    return { ok: false, error: "Tag name must be 1–64 characters" };
  }
  const tagName = normalizeCrmTagName(input.tagName);
  const dryRun = input.dryRun !== false;

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      preview: {
        tagName,
        subjectKind: subject.kind,
        subjectId: input.subjectId,
      },
    };
  }

  const tag = await prisma.crmTag.upsert({
    where: { eventId_name: { eventId: input.eventId, name: tagName } },
    create: { eventId: input.eventId, name: tagName },
    update: {},
    select: { id: true, name: true },
  });

  await prisma.crmTagAssignment.upsert({
    where: {
      tagId_subjectKind_subjectId: {
        tagId: tag.id,
        subjectKind: subject.kind,
        subjectId: input.subjectId,
      },
    },
    create: {
      tagId: tag.id,
      eventId: input.eventId,
      ...subjectKindWriteFields(subject.kind),
      subjectId: input.subjectId,
    },
    update: {},
  });

  await recordCrmActivity({
    eventId: input.eventId,
    subjectKind: subject.kind,
    subjectId: input.subjectId,
    kind: "tag_added",
    summary: `Tag added: ${tag.name}`,
    actorClerkId: input.actorClerkId ?? null,
    payload: { tagId: tag.id, name: tag.name },
  });

  return {
    ok: true,
    dryRun: false,
    applied: {
      tagId: tag.id,
      tagName: tag.name,
      subjectKind: subject.kind,
      subjectId: input.subjectId,
    },
  };
}

/**
 * Set pipeline stage on an EVENT_SPONSOR deal. dryRun previews side effects.
 */
export async function setCrmPipelineStage(input: {
  eventId: string;
  eventSponsorId: string;
  stage: string;
  amountCents?: number | null;
  expectedCloseAtIso?: string | null;
  actorClerkId?: string | null;
  dryRun?: boolean;
}): Promise<
  CrmMutationResult<{
    eventSponsorId: string;
    stage: string;
    stageDefinitionId: string;
    paid: boolean;
    previousStage: string;
    amountCents?: number | null;
    expectedCloseAt?: string | null;
  }>
> {
  let amountCents: number | null | undefined = undefined;
  if (input.amountCents !== undefined) {
    if (
      input.amountCents != null &&
      (!Number.isFinite(input.amountCents) || input.amountCents < 0)
    ) {
      return { ok: false, error: "Invalid pipeline amount" };
    }
    amountCents =
      input.amountCents == null ? null : Math.floor(input.amountCents);
  }

  let expectedCloseAt: Date | null | undefined = undefined;
  if (input.expectedCloseAtIso !== undefined) {
    if (input.expectedCloseAtIso == null || input.expectedCloseAtIso === "") {
      expectedCloseAt = null;
    } else {
      const d = new Date(input.expectedCloseAtIso);
      if (Number.isNaN(d.getTime())) {
        return { ok: false, error: "Invalid expected close date" };
      }
      expectedCloseAt = d;
    }
  }

  const dryRun = input.dryRun !== false;
  let mutation: Awaited<ReturnType<typeof persistSponsorPipelineStage>>;
  try {
    mutation = await persistSponsorPipelineStage({
      eventId: input.eventId,
      eventSponsorId: input.eventSponsorId,
      stage: input.stage,
      amountCents,
      expectedCloseAt,
      dryRun,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (isSponsorPipelineUserError(message)) {
      return { ok: false, error: message };
    }
    log.error("setCrmPipelineStage failed", error, {
      eventId: input.eventId,
      eventSponsorId: input.eventSponsorId,
    });
    return { ok: false, error: "Failed to update pipeline stage" };
  }

  const result = {
    eventSponsorId: mutation.eventSponsorId,
    stage: mutation.stage,
    stageDefinitionId: mutation.stageDefinitionId,
    paid: mutation.paid,
    previousStage: mutation.previousStage,
    amountCents: mutation.amountCents,
    expectedCloseAt: mutation.expectedCloseAt?.toISOString() ?? null,
  };

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      preview: result,
    };
  }

  await recordCrmActivity({
    eventId: input.eventId,
    subjectKind: "EVENT_SPONSOR",
    subjectId: mutation.eventSponsorId,
    kind: "stage_changed",
    summary: `Pipeline stage → ${mutation.stage}`,
    actorClerkId: input.actorClerkId ?? null,
    payload: { stage: mutation.stage, paid: mutation.paid },
  });

  return {
    ok: true,
    dryRun: false,
    applied: result,
  };
}

/** Subject detail + notes/tasks/tags/activities + merged timeline. */
export async function getCrmSubjectBundle(
  eventId: string,
  kind: string,
  subjectId: string,
) {
  const detail = await resolveCrmSubject(eventId, kind, subjectId);
  if (!detail) return null;
  const enrichment = await loadCrmSubjectEnrichment(
    eventId,
    detail.kind,
    subjectId,
  );
  const timeline = await buildSubjectTimeline(
    eventId,
    detail.kind,
    subjectId,
    detail,
  );
  return {
    subject: detail,
    notes: enrichment.notes,
    tasks: enrichment.tasks,
    tags: enrichment.tags,
    activities: enrichment.activities,
    timeline: timeline.map((t) => ({
      id: t.id,
      kind: t.kind,
      summary: t.summary,
      at: t.at.toISOString(),
      source: t.source,
    })),
  };
}

/**
 * Cross-event role history for a contact spine id (or subject→contact resolve).
 */
export async function getCrmContactRoleHistory(contactId: string) {
  const organizationId = await getSiteOrganizationId();
  if (!organizationId) {
    return {
      available: false as const,
      contact: null,
      roles: [] as const,
      reason: "Organization / contact spine not configured",
    };
  }

  const contact = await prisma.crmContact.findFirst({
    where: { id: contactId, organizationId },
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
        select: {
          id: true,
          eventId: true,
          subjectKind: true,
          subjectId: true,
          createdAt: true,
          event: {
            select: {
              id: true,
              name: true,
              slug: true,
              startDate: true,
              endDate: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
      },
    },
  });

  if (!contact) {
    return {
      available: true as const,
      contact: null,
      roles: [] as const,
      reason: "Contact not found",
    };
  }

  return {
    available: true as const,
    contact: {
      id: contact.id,
      email: contact.email,
      name: personDisplayName(contact),
      companyName: contact.companyName,
      isProspect: contact.isProspect,
      tags: contact.tags,
      roleHints: contact.roleHints,
    },
    roles: contact.links.map((l) => ({
      linkId: l.id,
      subjectKind: l.subjectKind,
      subjectId: l.subjectId,
      roleLabel: CRM_ROLE_LABELS[l.subjectKind as CrmSubjectKindValue] ?? l.subjectKind,
      eventId: l.eventId,
      eventName: l.event?.name ?? null,
      eventSlug: l.event?.slug ?? null,
      eventStart: l.event?.startDate?.toISOString() ?? null,
      eventEnd: l.event?.endDate?.toISOString() ?? null,
      linkedAt: l.createdAt.toISOString(),
    })),
  };
}

function eventYear(startDate: Date): number {
  return startDate.getUTCFullYear();
}

/**
 * "Which year-A sponsors have not renewed for year-B?" via contact spine when
 * available, else company-name / contact-email fallback across EventSponsor rows.
 *
 * Prefer explicit event IDs; years resolve events by startDate year.
 */
export async function listUnrenewedSponsors(input: {
  priorYear?: number;
  targetYear?: number;
  priorEventId?: string;
  targetEventId?: string;
}): Promise<{
  priorEvents: Array<{ id: string; name: string; slug: string; year: number }>;
  targetEvents: Array<{ id: string; name: string; slug: string; year: number }>;
  unrenewed: Array<{
    companyName: string;
    contactEmail: string | null;
    contactId: string | null;
    matchKey: string;
    priorDeals: Array<{
      eventSponsorId: string;
      eventId: string;
      eventName: string;
      tierName: string;
      stage: CrmPipelineStageValue;
    }>;
  }>;
  matchMode: "contact_spine" | "company_or_email";
  note?: string;
}> {
  const allEvents = await prisma.event.findMany({
    select: {
      id: true,
      name: true,
      slug: true,
      startDate: true,
    },
    orderBy: { startDate: "asc" },
  });

  let priorEvents = allEvents;
  let targetEvents = allEvents;

  if (input.priorEventId) {
    priorEvents = allEvents.filter((e) => e.id === input.priorEventId);
  } else if (input.priorYear != null) {
    priorEvents = allEvents.filter(
      (e) => eventYear(e.startDate) === input.priorYear,
    );
  }

  if (input.targetEventId) {
    targetEvents = allEvents.filter((e) => e.id === input.targetEventId);
  } else if (input.targetYear != null) {
    targetEvents = allEvents.filter(
      (e) => eventYear(e.startDate) === input.targetYear,
    );
  } else if (input.priorYear != null && input.targetYear == null) {
    // Default target = prior + 1 when only priorYear is supplied.
    targetEvents = allEvents.filter(
      (e) => eventYear(e.startDate) === input.priorYear! + 1,
    );
  }

  if (priorEvents.length === 0 || targetEvents.length === 0) {
    return {
      priorEvents: priorEvents.map((e) => ({
        id: e.id,
        name: e.name,
        slug: e.slug,
        year: eventYear(e.startDate),
      })),
      targetEvents: targetEvents.map((e) => ({
        id: e.id,
        name: e.name,
        slug: e.slug,
        year: eventYear(e.startDate),
      })),
      unrenewed: [],
      matchMode: "company_or_email",
      note:
        priorEvents.length === 0
          ? "No prior-year events matched"
          : "No target-year events matched",
    };
  }

  const priorIds = priorEvents.map((e) => e.id);
  const targetIds = new Set(targetEvents.map((e) => e.id));

  const priorDeals = await prisma.eventSponsor.findMany({
    where: { eventId: { in: priorIds } },
    select: {
      id: true,
      eventId: true,
      paid: true,
      pipelineStage: true,
      event: { select: { id: true, name: true } },
      tier: { select: { name: true } },
      sponsor: {
        select: {
          id: true,
          companyName: true,
          contactEmail: true,
          ...PRIMARY_CONTACTS_SELECT,
        },
      },
    },
  });

  const targetDeals = await prisma.eventSponsor.findMany({
    where: { eventId: { in: Array.from(targetIds) } },
    select: {
      id: true,
      eventId: true,
      sponsor: {
        select: {
          companyName: true,
          contactEmail: true,
          ...PRIMARY_CONTACTS_SELECT,
        },
      },
    },
  });

  const organizationId = await getSiteOrganizationId();
  let matchMode: "contact_spine" | "company_or_email" = "company_or_email";

  // Contact spine: map target deal emails → contact ids that already renewed.
  const renewedContactIds = new Set<string>();
  const renewedKeys = new Set<string>();

  const normCompany = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const normEmail = (s: string | null | undefined) =>
    s?.trim().toLowerCase() || null;

  for (const d of targetDeals) {
    const email = normEmail(primaryFromSponsor(d.sponsor).email);
    if (email) renewedKeys.add(`email:${email}`);
    renewedKeys.add(`company:${normCompany(d.sponsor.companyName)}`);
  }

  if (organizationId) {
    matchMode = "contact_spine";
    const targetEmails = targetDeals
      .map((d) => normEmail(primaryFromSponsor(d.sponsor).email))
      .filter((e): e is string => Boolean(e));
    if (targetEmails.length > 0) {
      const contacts = await prisma.crmContact.findMany({
        where: {
          organizationId,
          email: { in: targetEmails },
        },
        select: { id: true, email: true },
      });
      for (const c of contacts) renewedContactIds.add(c.id);
    }

    // Also treat EVENT_SPONSOR links on target events as renewed.
    const renewedLinks = await prisma.crmContactLink.findMany({
      where: {
        eventId: { in: Array.from(targetIds) },
        subjectKind: "EVENT_SPONSOR",
      },
      select: { contactId: true },
    });
    for (const l of renewedLinks) renewedContactIds.add(l.contactId);
  }

  // Resolve prior deal → contactId when possible.
  const priorEmails = priorDeals
    .map((d) => normEmail(primaryFromSponsor(d.sponsor).email))
    .filter((e): e is string => Boolean(e));
  const emailToContact = new Map<string, string>();
  if (organizationId && priorEmails.length > 0) {
    const contacts = await prisma.crmContact.findMany({
      where: { organizationId, email: { in: priorEmails } },
      select: { id: true, email: true },
    });
    for (const c of contacts) emailToContact.set(c.email, c.id);
  }

  type UnrenewedRow = {
    companyName: string;
    contactEmail: string | null;
    contactId: string | null;
    matchKey: string;
    priorDeals: Array<{
      eventSponsorId: string;
      eventId: string;
      eventName: string;
      tierName: string;
      stage: CrmPipelineStageValue;
    }>;
  };

  const byKey = new Map<string, UnrenewedRow>();

  for (const d of priorDeals) {
    const email = normEmail(primaryFromSponsor(d.sponsor).email);
    const contactId = email ? (emailToContact.get(email) ?? null) : null;
    const companyKey = `company:${normCompany(d.sponsor.companyName)}`;
    const emailKey = email ? `email:${email}` : null;

    const renewedViaContact =
      contactId != null && renewedContactIds.has(contactId);
    const renewedViaKey =
      renewedKeys.has(companyKey) ||
      (emailKey != null && renewedKeys.has(emailKey));

    if (renewedViaContact || renewedViaKey) continue;

    const matchKey = contactId
      ? `contact:${contactId}`
      : emailKey ?? companyKey;

    const stage = resolvePipelineStage({
      paid: d.paid,
      pipelineStage: d.pipelineStage,
    });
    const dealRow = {
      eventSponsorId: d.id,
      eventId: d.eventId,
      eventName: d.event.name,
      tierName: d.tier.name,
      stage,
    };

    const existing = byKey.get(matchKey);
    if (existing) {
      existing.priorDeals.push(dealRow);
    } else {
      byKey.set(matchKey, {
        companyName: d.sponsor.companyName,
        contactEmail: primaryFromSponsor(d.sponsor).email,
        contactId,
        matchKey,
        priorDeals: [dealRow],
      });
    }
  }

  return {
    priorEvents: priorEvents.map((e) => ({
      id: e.id,
      name: e.name,
      slug: e.slug,
      year: eventYear(e.startDate),
    })),
    targetEvents: targetEvents.map((e) => ({
      id: e.id,
      name: e.name,
      slug: e.slug,
      year: eventYear(e.startDate),
    })),
    unrenewed: Array.from(byKey.values()).sort((a, b) =>
      a.companyName.localeCompare(b.companyName),
    ),
    matchMode,
    note:
      matchMode === "contact_spine"
        ? "Matched via CrmContact spine (email) with company/email fallback"
        : "Contact spine unavailable — matched by company name / contact email",
  };
}

/**
 * Support desk cases by queue/status. Degrades gracefully when SupportCase
 * models are not present (Phase 2 / #877 not yet deployed).
 */
export async function listSupportCases(input?: {
  /** Required for event-scoped MCP/API callers — never omit in multi-tenant paths. */
  eventId?: string | null;
  queue?: string | null;
  status?: string | null;
  limit?: number | null;
}): Promise<{
  available: boolean;
  cases: Array<Record<string, unknown>>;
  reason?: string;
}> {
  const delegate = (
    prisma as unknown as Record<
      string,
      | {
          findMany: (args: unknown) => Promise<Record<string, unknown>[]>;
        }
      | undefined
    >
  ).supportCase;

  if (!delegate || typeof delegate.findMany !== "function") {
    return {
      available: false,
      cases: [],
      reason:
        "SupportCase models are not available in this deployment (await Phase 2 / #877).",
    };
  }

  const take = Math.min(Math.max(input?.limit ?? 50, 1), 100);
  const where: Record<string, unknown> = {};
  // Fail closed: eventId is required for multi-tenant isolation.
  if (input?.eventId) {
    where.eventId = input.eventId;
  } else {
    return {
      available: false,
      cases: [],
      reason: "eventId is required to list support cases",
    };
  }
  if (input?.queue) where.queue = input.queue;
  if (input?.status) where.status = input.status;

  try {
    const cases = await delegate.findMany({
      where,
      take,
      orderBy: { updatedAt: "desc" },
    });
    return { available: true, cases };
  } catch (err) {
    return {
      available: false,
      cases: [],
      reason:
        err instanceof Error
          ? err.message
          : "Support desk query failed — models may be absent",
    };
  }
}

export type { CrmPipelineStage, CrmSubjectKind };
export { isCrmPersonKind, isCrmSubjectKind, isCrmPipelineStage };
