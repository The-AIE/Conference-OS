/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import type { PortalDestination } from '@/lib/account-menu';
import { authorizeEventMember, resolvePostSignInPath } from '@/lib/authz';
import { prisma } from '@/lib/db';
import type { IdentityActor } from '@/lib/identity/types';
import { reviewerMembershipFilter } from '@/lib/reviewer-membership';
import { speakerPortalReadAccess } from '@/lib/speaker-portal';
import { sponsorAccessForUser } from '@/lib/sponsor-access';

async function sponsorships(actor: IdentityActor): Promise<PortalDestination[]> {
  const grants = await sponsorAccessForUser(actor.id, actor.email);
  if (!grants.length) return [];
  const rows = await prisma.eventSponsor.findMany({
    where: { OR: grants },
    select: {
      id: true, sponsorId: true, eventId: true,
      sponsor: { select: { companyName: true } },
      event: { select: { name: true } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
  });
  // Distinct deals can share a company and event. Group only after checking
  // each grant, and never group by display names (which can also repeat).
  const pairs = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = new URLSearchParams({ sponsorId: row.sponsorId, eventId: row.eventId }).toString();
    const pair = pairs.get(key);
    if (pair) pair.push(row);
    else pairs.set(key, [row]);
  }
  const labels = new Map<string, number>();
  return Array.from(pairs, ([key, deals]) => {
    const row = deals[0];
    const title = 'Sponsor · ' + row.sponsor.companyName + ' · ' + row.event.name;
    const occurrence = (labels.get(title) ?? 0) + 1;
    labels.set(title, occurrence);
    return {
      kind: 'sponsor',
      label: occurrence > 1 ? title + ' (' + occurrence + ')' : title,
      href: deals.length > 1 ? '/sponsor?' + key : '/sponsor/' + encodeURIComponent(row.id),
    };
  });
}

async function speaker(actor: IdentityActor): Promise<PortalDestination[]> {
  const { where, owns } = await speakerPortalReadAccess(actor);
  const rows = await prisma.cfpSubmission.findMany({
    where, select: { clerkUserId: true, email: true },
  });
  return rows.some(owns) ? [{ kind: 'speaker', label: 'Speaker portal', href: '/speaker' }] : [];
}

// Navigation must not claim invitations, link EventMember rows or read magic
// sessions. Compare the verified primary address literally, including % and _.
async function reviews(actor: IdentityActor): Promise<PortalDestination[]> {
  const [assignments, members] = await Promise.all([
    prisma.cfpReviewer.findMany({
      where: { status: { not: 'REMOVED' }, OR: reviewerMembershipFilter({ clerkUserId: actor.id }, actor.email) },
      select: { eventId: true },
    }).catch(() => []),
    prisma.eventMember.findMany({
      where: { status: 'ACTIVE', OR: reviewerMembershipFilter({ userId: actor.id }, actor.email) },
      select: { eventId: true, role: true, event: { select: { name: true, slug: true } } },
      orderBy: [{ event: { name: 'asc' } }, { eventId: 'asc' }],
    }).catch(() => []),
  ]);
  // /reviewer covers all direct CFP assignments. Membership-only reviewers
  // need the event queue because the global page does not load those rows.
  const covered = new Set(assignments.map(row => row.eventId));
  const links: PortalDestination[] = [];
  if (covered.size) links.push({ kind: 'reviewer', label: 'Reviewer queue', href: '/reviewer' });
  for (const row of members) {
    if (covered.has(row.eventId) || !authorizeEventMember(row.role, 'cfp:review')) continue;
    covered.add(row.eventId);
    links.push({
      kind: 'reviewer', label: 'Review · ' + row.event.name,
      href: '/events/' + encodeURIComponent(row.event.slug) + '/reviewer',
    });
  }
  return links;
}

/** A per-request projection only. A link never substitutes for the destination's own authorization. */
export async function portalMemberships(actor: IdentityActor): Promise<PortalDestination[]> {
  if (!actor.id) return [];
  const results = await Promise.allSettled([speaker(actor), sponsorships(actor), reviews(actor)]);
  return results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
}

export async function portalHome(actor: IdentityActor): Promise<string> {
  const home = resolvePostSignInPath(actor.role);
  if (actor.role !== 'sponsor' && actor.role !== 'speaker' && actor.role !== 'reviewer') return home;
  const resolve = { sponsor: sponsorships, speaker, reviewer: reviews }[actor.role];
  const links = actor.id ? await resolve(actor).catch(() => []) : [];
  if (!links.length) return '/profile';
  if (actor.role === 'reviewer' && !links.some(link => link.href === home)) {
    return links.length === 1 ? links[0].href : '/profile';
  }
  return home;
}
