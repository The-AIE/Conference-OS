/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Demo Mode — server-only mutation guard (issue #236).
 *
 * SECURITY MODEL:
 * The server-trustworthy signal for Demo Mode is the event's `demoMode` column
 * in the database — NOT any client-supplied parameter (query param, body field,
 * cookie, or header). Client-supplied signals are forgeable; the DB flag is not.
 *
 * When `event.demoMode === true`, every public-facing mutation targeting that
 * event is rejected with a 403-equivalent error. This is the authoritative
 * enforcement — disabled UI buttons are cosmetic only. An attacker can craft a
 * POST or Server Action invocation directly; the guard at the top of each
 * mutation handler rejects it before any DB write occurs.
 *
 * Admin Server Actions gated by `requireAdmin()` do NOT need this guard because
 * an unauthenticated demo visitor cannot obtain a Clerk admin session. API routes
 * gated by `validateApiKey()` (Bearer token) are similarly protected — demo
 * visitors have no API key. The guard is wired into the public-facing mutation
 * surface: public Server Actions and unauthenticated API routes.
 *
 * The guard CANNOT grant auth or roles. It only rejects. A non-demo event passes
 * through unchanged. An authenticated admin operating on a demo-enabled event is
 * not blocked — admin actions are exempt by their Clerk gate.
 */

import { prisma } from '@/lib/db';

/**
 * Error thrown when a mutation is attempted against a demo-enabled event.
 * Carries a stable 403-equivalent status for both Server Action and API callers.
 */
export class DemoModeMutationError extends Error {
  readonly demoMode = true as const;
  readonly status = 403 as const;

  constructor(
    message = 'Mutations are not permitted in Demo Mode.'
  ) {
    super(message);
    this.name = 'DemoModeMutationError';
  }
}

/**
 * Throws `DemoModeMutationError` if the event with the given ID has
 * `demoMode = true`. This is the narrowest centralized check: a single DB
 * read of one column.
 *
 * Call this at the top of every public Server Action that mutates data for a
 * specific event, before any other logic or DB write.
 *
 * @param eventId - The Prisma event ID to check
 * @throws {DemoModeMutationError} when the event has demoMode enabled
 */
export async function assertNotDemoEvent(eventId: string): Promise<void> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { demoMode: true },
  });
  if (event?.demoMode === true) {
    throw new DemoModeMutationError();
  }
}

/**
 * Throws `DemoModeMutationError` if the event with the given slug has
 * `demoMode = true`. Convenience for routes that only have the slug.
 *
 * @param eventSlug - The event slug to check
 * @throws {DemoModeMutationError} when the event has demoMode enabled
 */
export async function assertNotDemoEventBySlug(eventSlug: string): Promise<void> {
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { demoMode: true },
  });
  if (event?.demoMode === true) {
    throw new DemoModeMutationError();
  }
}

/**
 * Checks whether a mutation should be rejected for a demo-enabled event.
 * Returns a structured result instead of throwing — for use in API routes
 * that prefer to return a NextResponse rather than throw.
 *
 * @param eventId - The Prisma event ID to check
 * @returns `{ rejected: true, status: 403, message }` or `{ rejected: false }`
 */
export async function checkDemoEvent(
  eventId: string
): Promise<
  | { rejected: true; status: 403; message: string }
  | { rejected: false }
> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { demoMode: true },
  });
  if (event?.demoMode === true) {
    return {
      rejected: true,
      status: 403,
      message: 'Mutations are not permitted in Demo Mode.',
    };
  }
  return { rejected: false };
}

/**
 * Checks by slug. Returns a structured result for API routes.
 *
 * @param eventSlug - The event slug to check
 * @returns `{ rejected: true, status: 403, message }` or `{ rejected: false }`
 */
export async function checkDemoEventBySlug(
  eventSlug: string
): Promise<
  | { rejected: true; status: 403; message: string }
  | { rejected: false }
> {
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { demoMode: true },
  });
  if (event?.demoMode === true) {
    return {
      rejected: true,
      status: 403,
      message: 'Mutations are not permitted in Demo Mode.',
    };
  }
  return { rejected: false };
}
