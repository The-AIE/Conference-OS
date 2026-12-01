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

import { verifyConfirmationToken } from '@/lib/confirmation-token';
import { hashVerifySecret, isEmailVerifyTokenShape } from '@/lib/registration-verify';
import { hashTransferToken, isTransferTokenShape } from '@/lib/ticket-transfer';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getEventMemberAccess } from '@/lib/event-member';
import { getIdentityProvider } from '@/lib/identity/provider';
import {
  eventAccessCookieName, eventTicketPath,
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
  if (event.accessPasswordHash && hasValidEventAccessCookie(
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

/** A ticket capability authorizes its exact service page, never the event's content. */
export async function hasEventTicketAccess(req: NextRequest, slug: string, pathname: string): Promise<boolean> {
  const path = eventTicketPath(pathname, slug);
  if (!path || !['GET', 'HEAD', 'POST'].includes(req.method)) return false;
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
