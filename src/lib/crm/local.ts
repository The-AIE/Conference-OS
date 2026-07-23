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

export interface CrmPersonRow {
  kind: CrmPersonKind;
  /** All kinds when the same email appears as multiple roles. */
  kinds: CrmPersonKind[];
  id: string;
  name: string;
  email: string | null;
  organization: string | null;
  roles: string[];
  tags: string[];
  openTaskCount: number;
  href: string;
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

export async function listCrmPeople(
  eventId: string,
  slug: string,
  opts?: { q?: string; kind?: string | null },
): Promise<CrmPersonRow[]> {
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
          status: true,
        },
        orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
        take: 2000,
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
          status: true,
        },
        orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
        take: 1000,
      }),
      prisma.eventSponsor.findMany({
        where: { eventId },
        select: {
          id: true,
          sponsor: {
            select: {
              id: true,
              companyName: true,
              contactName: true,
              contactEmail: true,
            },
          },
        },
        take: 1000,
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
        take: 1000,
      }),
      prisma.volunteerSignup.findMany({
        where: { eventId },
        select: {
          id: true,
          name: true,
          email: true,
          status: true,
        },
        orderBy: { name: "asc" },
        take: 1000,
      }),
    ]);

  // Sponsor contacts keyed by Sponsor.id (company contact), not EventSponsor.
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

  const people: CrmPersonRow[] = [];

  for (const r of registrations) {
    people.push({
      kind: "REGISTRATION",
      kinds: ["REGISTRATION"],
      id: r.id,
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
    people.push({
      kind: "SPEAKER",
      kinds: ["SPEAKER"],
      id: s.id,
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
    people.push({
      kind: "SPONSOR_CONTACT",
      kinds: ["SPONSOR_CONTACT"],
      id: c.id,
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
    people.push({
      kind: "VENDOR",
      kinds: ["VENDOR"],
      id: v.id,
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
    people.push({
      kind: "VOLUNTEER",
      kinds: ["VOLUNTEER"],
      id: v.id,
      name: v.name,
      email: v.email,
      organization: null,
      roles: [CRM_ROLE_LABELS.VOLUNTEER],
      tags: volunteerTags.get(v.id) ?? [],
      openTaskCount: volunteerTasks.get(v.id) ?? 0,
      href: subjectHref(slug, "VOLUNTEER", v.id),
    });
  }

  // Merge duplicate emails into multi-role rows (keep first as primary, append roles).
  const byEmail = new Map<string, CrmPersonRow>();
  const withoutEmail: CrmPersonRow[] = [];
  for (const person of people) {
    const key = person.email?.trim().toLowerCase();
    if (!key) {
      withoutEmail.push(person);
      continue;
    }
    const existing = byEmail.get(key);
    if (!existing) {
      byEmail.set(key, {
        ...person,
        kinds: [...person.kinds],
        roles: [...person.roles],
        tags: [...person.tags],
      });
      continue;
    }
    for (const k of person.kinds) {
      if (!existing.kinds.includes(k)) existing.kinds.push(k);
    }
    for (const role of person.roles) {
      if (!existing.roles.includes(role)) existing.roles.push(role);
    }
    for (const tag of person.tags) {
      if (!existing.tags.includes(tag)) existing.tags.push(tag);
    }
    existing.openTaskCount += person.openTaskCount;
    // Prefer registration as the canonical detail when multi-role.
    if (person.kind === "REGISTRATION" && existing.kind !== "REGISTRATION") {
      existing.kind = person.kind;
      existing.id = person.id;
      existing.href = person.href;
      existing.name = person.name;
      existing.organization = person.organization ?? existing.organization;
    }
  }

  let merged = [...byEmail.values(), ...withoutEmail];
  const kindFilter = opts?.kind ?? null;
  const q = opts?.q ?? "";
  merged = merged.filter((p) => {
    if (
      kindFilter &&
      kindFilter !== "all" &&
      !p.kinds.includes(kindFilter as CrmPersonKind)
    ) {
      return false;
    }
    return matchPeopleQuery(p, q);
  });
  merged.sort((a, b) => a.name.localeCompare(b.name));
  return merged;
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
          boothNumber: es.boothNumber,
          notes: es.notes,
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
