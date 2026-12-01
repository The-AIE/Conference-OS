/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Centralized public-event access guard for pages, API routes, and actions.
 *
 * Published public events, event-bound unlocks, and event staff may read content.
 * Other requests fail closed in both middleware and route handlers.
 */

import { hashInviteClaimToken, isInviteClaimTokenShape, inviteClaimUnavailableReason } from '@/lib/invite-lists';
import { findCompTicketByClaimToken } from '@/lib/services/sponsorship-read';
import { compClaimUnavailableReason } from '@/lib/sponsor-comp-tickets';
import { verifyCfpReviewerInviteToken, cfpReviewerInviteUnavailableReason, verifyCfpReviewerSessionToken, CFP_REVIEWER_SESSION_COOKIE } from '@/lib/cfp-reviewer-invite';
import { groupSeatClaimUnavailable } from '@/lib/registrations/group-seat-claim-state';
import { resolveMediaResourcesAccess } from '@/lib/media-resources-server';
import { resolveDirectoryConnectToken, type DirectoryConnectDb } from '@/lib/directory-connect';
import { verifyConfirmationToken } from '@/lib/confirmation-token';
import { hashVerifySecret, isEmailVerifyTokenShape } from '@/lib/registration-verify';
import { hashTransferToken, isTransferTokenShape } from '@/lib/ticket-transfer';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getEventMemberAccess } from '@/lib/event-member';
import { getIdentityProvider } from '@/lib/identity/provider';
import {
  eventAccessCookieName, eventTicketPath, eventCapabilityRoute,
  eventNeedsPasswordGate,
  hasValidEventAccessCookie,
  type EventVisibilityValue,
} from '@/lib/event-access';

export type PublicEventAccessRow = {
  id: string;
  slug: string;
  status: string;
  visibility: EventVisibilityValue;
  accessPasswordHash: string | null;
};

export type PublicEventAccessResult =
  | { ok: true; event: PublicEventAccessRow }
  | { ok: false; status: 404 | 401; error: string };

/**
 * Resolve whether a request may access public event content for `slug`.
 * Reads the unlock cookie from the request (works for /api/* when cookie path is /).
 */
export async function resolvePublicEventAccess(
  slug: string,
  cookieToken: string | undefined | null,
  options: { now?: number; request?: NextRequest } = {}
): Promise<PublicEventAccessResult> {
  const event = await prisma.event.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      status: true,
      visibility: true,
      accessPasswordHash: true,
    },
  });

  if (!event) {
    return { ok: false, status: 404, error: 'Event not found' };
  }

  const published = event.status === 'PUBLISHED' || event.status === 'COMPLETED';
  if (published && (event.visibility == null || event.visibility === 'PUBLIC')) {
    return { ok: true, event };
  }
  if (published && event.accessPasswordHash && hasValidEventAccessCookie(
    cookieToken, event.slug, event.accessPasswordHash, options.now
  )) return { ok: true, event };

  // Middleware has no App Router headers context. Authenticate its actual request,
  // then reuse the canonical membership resolver and verified Clerk actor mapping.
  const resolveIdentity = options.request ? async () => {
    const provider = getIdentityProvider();
    return provider.resolveRequestActor
      ? provider.resolveRequestActor(options.request!)
      : { status: 'unconfigured' as const };
  } : undefined;
  if (!await getEventMemberAccess(event.id, resolveIdentity)) {
    return published && eventNeedsPasswordGate(event.visibility, event.accessPasswordHash)
      ? { ok: false, status: 401, error: 'This event requires an access password' }
      : { ok: false, status: 404, error: 'Event not found' };
  }

  return { ok: true, event };
}

/** Read the per-event unlock cookie from a NextRequest (API routes). */
function eventAccessTokenFromRequest(
  req: NextRequest,
  eventSlug: string
): string | undefined {
  return req.cookies.get(eventAccessCookieName(eventSlug))?.value;
}

/**
 * Fail-closed guard for public API routes serving event content.
 * Returns a NextResponse error, or the authorized event row.
 */
export async function requirePublicEventAccess(
  req: NextRequest,
  slug: string
): Promise<
  | { ok: true; event: PublicEventAccessRow }
  | { ok: false; response: NextResponse }
> {
  const token = eventAccessTokenFromRequest(req, slug);
  const result = await resolvePublicEventAccess(slug, token, { request: req });
  if (!result.ok) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: result.error },
        { status: result.status, headers: { 'Cache-Control': 'private, no-store' } }
      ),
    };
  }
  return { ok: true, event: result.event };
}

/** True when the event row needs a password unlock (for callers with preloaded rows). */
export function publicEventNeedsUnlock(
  visibility: EventVisibilityValue,
  accessPasswordHash: string | null | undefined
): boolean {
  return eventNeedsPasswordGate(visibility, accessPasswordHash);
}

/** Resolve event ownership without returning event content to a visitor. */
export async function resolveEventAccessReference(kind: 'embed' | 'report' | 'domain', value: string) {
  if (kind === 'domain') {
    return (await prisma.event.findUnique({ where: { customDomain: value }, select: { slug: true } }))?.slug;
  }
  const select = { event: { select: { slug: true } } };
  const record = kind === 'embed'
    ? await prisma.embedConfig.findUnique({ where: { token: value }, select })
    : await prisma.promoterReport.findUnique({ where: { token: value }, select });
  return record?.event.slug;
}

/** A bearer capability authorizes only its exact service page, independently of publication. */
export async function hasEventTicketAccess(req: NextRequest, slug: string, pathname: string): Promise<boolean> {
  if (!['GET', 'HEAD', 'POST'].includes(req.method)) return false;
  const route = eventCapabilityRoute(pathname);
  if (route) {
    const token = decodeURIComponent(new RegExp(`^${route[0]}/?$`).exec(pathname)![1] ?? '');
    switch (route[2]) {
      case 'prisma.groupOrder.findFirst': return !!req.nextUrl.searchParams.get('order') && !!await prisma.groupOrder.findFirst({ where: { accessToken: req.nextUrl.searchParams.get('order')!, event: { slug } }, select: { id: true } });
      case 'getEventCfpReviewerAccess': {
        const proof = verifyCfpReviewerSessionToken(req.cookies.get(CFP_REVIEWER_SESSION_COOKIE)?.value ?? '');
        const row = proof && await prisma.cfpReviewer.findFirst({ where: { id: proof.rid, eventId: proof.eid, status: { not: 'REMOVED' }, event: { slug } }, select: { eventId: true, event: { select: { slug: true } } } });
        return !!row && row.event.slug === slug && row.eventId === proof.eid;
      }
      case 'prisma.invitee.findUnique': {
        if (!isInviteClaimTokenShape(token)) return false;
        const row = await prisma.invitee.findUnique({ where: { claimTokenHash: hashInviteClaimToken(token) }, include: { inviteList: { include: { event: { select: { slug: true } } } } } });
        return !!row && !inviteClaimUnavailableReason({ ...row, eventSlug: row.inviteList.event.slug, expectedEventSlug: slug });
      }
      case 'findCompTicketByClaimToken': {
        const row = await findCompTicketByClaimToken(token);
        return !!row && !compClaimUnavailableReason({ ...row, eventSlug: row.event.slug, expectedEventSlug: slug });
      }
      case 'verifyCfpReviewerInviteToken': {
        const proof = verifyCfpReviewerInviteToken(token);
        const row = proof && await prisma.cfpReviewer.findUnique({ where: { id: proof.rid }, include: { event: { select: { slug: true } } } });
        return !!row && row.event.slug === slug && !cfpReviewerInviteUnavailableReason({ ...row, expectedEventId: proof.eid, payloadJti: proof.jti });
      }
      case 'prisma.groupSeat.findUnique': {
        const row = await prisma.groupSeat.findUnique({ where: { claimToken: token }, include: { registration: true, groupOrder: { include: { event: { select: { slug: true } } } } } });
        return !!row && row.groupOrder.event.slug === slug && !groupSeatClaimUnavailable(row);
      }
      case 'resolveMediaResourcesAccess': return (await resolveMediaResourcesAccess({ eventSlug: slug, accessToken: token })).ok;
      case 'resolveDirectoryConnectToken': {
        const event = await prisma.event.findUnique({ where: { slug }, select: { id: true } });
        return !!event && (await resolveDirectoryConnectToken(prisma as unknown as DirectoryConnectDb, { eventId: event.id, rawToken: token, projectCard: false })).ok;
      }
      case 'prisma.embedConfig.findUnique': {
        const row = await prisma.embedConfig.findUnique({ where: { token }, select: { enabled: true, kind: true, event: { select: { slug: true } } } });
        return !!row?.enabled && row.kind === 'SCHEDULE' && row.event.slug === slug;
      }
      case 'prisma.promoterReport.findUnique': return await resolveEventAccessReference('report', token) === slug;
    }
  }
  const path = eventTicketPath(pathname, slug);
  if (!path) return false;
  const token = path.split('/')[2] ?? req.nextUrl.searchParams.get('token') ?? '';
  const event = { slug };
  if (path === 'confirmation') {
    const proof = verifyConfirmationToken(token, slug);
    return !!proof && !!await prisma.registration.findFirst({ where: { id: proof.rid, event, transferCount: proof.tc ?? 0 }, select: { id: true } });
  }
  if (path.startsWith('verify')) return isEmailVerifyTokenShape(token) && !!await prisma.registration.findFirst({
    where: { event, emailVerifyTokenHash: hashVerifySecret(token), emailVerifyExpiresAt: { gt: new Date() } }, select: { id: true },
  });
  if (!isTransferTokenShape(token)) return false;
  const hash = hashTransferToken(token);
  if (await prisma.registration.findFirst({ where: { event, transferTokenHash: hash, transferTokenExpiresAt: { gte: new Date() } }, select: { id: true } })) return true;
  const completed = await prisma.auditLog.findFirst({ where: { actorId: `transfer:${hash}`, action: 'REGISTRATION_TRANSFERRED' }, select: { entityId: true } });
  return !!completed && !!await prisma.registration.findFirst({ where: { id: completed.entityId, event }, select: { id: true } });
}
