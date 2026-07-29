/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * CRM → support reverse lookup (#888).
 * Cases matched by subjectKind/subjectId and/or normalized fromEmail.
 * Never unbounded: hard cap + open/total counts for the full match set.
 */

import type { CrmSubjectKind, SupportCaseStatus } from '@prisma/client';
import { prisma } from '@/lib/db';
import { normalizeEmail } from '@/lib/support/parse';

const OPEN_STATUSES: SupportCaseStatus[] = ['OPEN', 'PENDING'];
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 50;

export type CrmSupportHistoryCase = {
  id: string;
  number: number;
  subject: string;
  status: SupportCaseStatus;
  priority: string;
  assigneeClerkId: string | null;
  fromEmail: string;
  updatedAt: Date;
  queueName: string;
  queueSlug: string;
};

export type CrmSupportHistory = {
  cases: CrmSupportHistoryCase[];
  openCount: number;
  totalCount: number;
  truncated: boolean;
};

export type ListCrmSupportHistoryInput = {
  eventId: string;
  subjectKind?: CrmSubjectKind | string | null;
  subjectId?: string | null;
  /** Contact email(s) — normalized lowercase; empty ignored. */
  emails?: Array<string | null | undefined>;
  limit?: number;
};

/**
 * Load support-case history for a CRM person/org profile.
 * Match: (subjectKind + subjectId) OR fromEmail in emails, scoped to eventId.
 */
export async function listSupportHistoryForCrmSubject(
  input: ListCrmSupportHistoryInput,
): Promise<CrmSupportHistory> {
  const take = Math.min(
    Math.max(input.limit ?? DEFAULT_LIMIT, 1),
    MAX_LIMIT,
  );

  const emails = [
    ...new Set(
      (input.emails ?? [])
        .map((e) => (e ? normalizeEmail(e) : null))
        .filter((e): e is string => Boolean(e)),
    ),
  ];

  const hasSubject =
    Boolean(input.subjectKind) &&
    Boolean(input.subjectId) &&
    typeof input.subjectKind === 'string' &&
    typeof input.subjectId === 'string';

  if (!hasSubject && emails.length === 0) {
    return { cases: [], openCount: 0, totalCount: 0, truncated: false };
  }

  const or: Array<Record<string, unknown>> = [];
  if (hasSubject) {
    or.push({
      subjectKind: input.subjectKind as CrmSubjectKind,
      subjectId: input.subjectId as string,
    });
  }
  if (emails.length > 0) {
    or.push({ fromEmail: { in: emails } });
  }

  const where = {
    eventId: input.eventId,
    OR: or,
  };

  const [rows, totalCount, openCount] = await Promise.all([
    prisma.supportCase.findMany({
      where,
      take: take + 1, // detect truncation
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        number: true,
        subject: true,
        status: true,
        priority: true,
        assigneeClerkId: true,
        fromEmail: true,
        updatedAt: true,
        queue: { select: { name: true, slug: true } },
      },
    }),
    prisma.supportCase.count({ where }),
    prisma.supportCase.count({
      where: { ...where, status: { in: OPEN_STATUSES } },
    }),
  ]);

  const truncated = rows.length > take;
  const slice = truncated ? rows.slice(0, take) : rows;

  return {
    cases: slice.map((c) => ({
      id: c.id,
      number: c.number,
      subject: c.subject,
      status: c.status,
      priority: c.priority,
      assigneeClerkId: c.assigneeClerkId,
      fromEmail: c.fromEmail,
      updatedAt: c.updatedAt,
      queueName: c.queue.name,
      queueSlug: c.queue.slug,
    })),
    openCount,
    totalCount,
    truncated,
  };
}

/**
 * Resolve extra emails for an EVENT_SPONSOR (primary contact + linked CRM people).
 */
export async function resolveEmailsForEventSponsor(
  eventId: string,
  eventSponsorId: string,
  primaryEmail?: string | null,
): Promise<string[]> {
  const emails = new Set<string>();
  const primary = primaryEmail ? normalizeEmail(primaryEmail) : null;
  if (primary) emails.add(primary);

  // CrmContactLink rows attached to this deal
  const links = await prisma.crmContactLink.findMany({
    where: {
      eventId,
      subjectKind: 'EVENT_SPONSOR',
      subjectId: eventSponsorId,
    },
    select: { contact: { select: { email: true } } },
    take: 100,
  });
  for (const link of links) {
    const em = normalizeEmail(link.contact.email);
    if (em) emails.add(em);
  }
  return [...emails];
}

export type OrgOpenCaseCounts = {
  counts: Map<string, number>;
  /** True when the open-case scan hit the row cap; counts are lower bounds. */
  truncated: boolean;
};

/**
 * Aggregate open support-case counts for org list rows.
 * Matches by contact email, linked CRM contacts, and/or EVENT_SPONSOR subject id.
 * Uses ordered scan + overflow flag when the 500-row cap is hit.
 */
export async function countOpenSupportCasesForOrgs(
  eventId: string,
  orgs: Array<{ id: string; contactEmail?: string | null }>,
): Promise<OrgOpenCaseCounts> {
  const counts = new Map<string, number>();
  if (orgs.length === 0) return { counts, truncated: false };

  const sponsorIds = orgs.map((o) => o.id);
  for (const o of orgs) counts.set(o.id, 0);

  // Expand emails via CrmContactLink for each org (capped batch)
  const links = await prisma.crmContactLink.findMany({
    where: {
      eventId,
      subjectKind: 'EVENT_SPONSOR',
      subjectId: { in: sponsorIds },
    },
    select: {
      subjectId: true,
      contact: { select: { email: true } },
    },
    take: 1000,
  });

  const emailToOrgIds = new Map<string, string[]>();
  const addEmail = (orgId: string, raw: string | null | undefined) => {
    const em = raw ? normalizeEmail(raw) : null;
    if (!em) return;
    const list = emailToOrgIds.get(em) ?? [];
    if (!list.includes(orgId)) list.push(orgId);
    emailToOrgIds.set(em, list);
  };
  for (const o of orgs) addEmail(o.id, o.contactEmail);
  for (const link of links) {
    if (link.subjectId) addEmail(link.subjectId, link.contact.email);
  }

  const emails = [...emailToOrgIds.keys()];
  const or: Array<Record<string, unknown>> = [];
  if (emails.length > 0) or.push({ fromEmail: { in: emails } });
  if (sponsorIds.length > 0) {
    or.push({
      subjectKind: 'EVENT_SPONSOR' as CrmSubjectKind,
      subjectId: { in: sponsorIds },
    });
  }
  if (or.length === 0) return { counts, truncated: false };

  const CAP = 500;
  const cases = await prisma.supportCase.findMany({
    where: {
      eventId,
      status: { in: OPEN_STATUSES },
      OR: or,
    },
    select: {
      fromEmail: true,
      subjectKind: true,
      subjectId: true,
    },
    orderBy: { updatedAt: 'desc' },
    take: CAP + 1,
  });

  const truncated = cases.length > CAP;
  const slice = truncated ? cases.slice(0, CAP) : cases;

  for (const c of slice) {
    const counted = new Set<string>();
    if (c.subjectKind === 'EVENT_SPONSOR' && c.subjectId && counts.has(c.subjectId)) {
      counted.add(c.subjectId);
    }
    const em = normalizeEmail(c.fromEmail);
    if (em) {
      for (const orgId of emailToOrgIds.get(em) ?? []) {
        counted.add(orgId);
      }
    }
    for (const orgId of counted) {
      counts.set(orgId, (counts.get(orgId) ?? 0) + 1);
    }
  }

  return { counts, truncated };
}

/** @deprecated Prefer countOpenSupportCasesForOrgs — kept for tests. */
export async function countOpenSupportCasesByEmails(
  eventId: string,
  emailsByKey: Map<string, string[]>,
): Promise<Map<string, number>> {
  const orgs = [...emailsByKey.entries()].map(([id, emails]) => ({
    id,
    contactEmail: emails[0] ?? null,
  }));
  const { counts } = await countOpenSupportCasesForOrgs(eventId, orgs);
  return counts;
}
