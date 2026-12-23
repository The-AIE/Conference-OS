'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { withSerializableRetry, isPrismaSerializationConflict, SERIALIZABLE_CONFLICT } from "@/lib/prisma-retry";
import { appError, mapDatabaseError } from "@/lib/errors";
import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import { assertNotDemoEvent } from '@/lib/demo-mode-guard';
import {
  cancelSessionReminder,
  scheduleReminderForSignupId,
} from '@/lib/session-reminders-dispatch';
import {
  buildSessionSignupsCsv,
  decideSignupStatus,
  isSessionSignupsEnabled,
  notifyWaitlistPromotion,
  planCancelAndPromote,
  resolveSignupCapacity,
  SESSION_SIGNUPS_DISABLED_ERROR,
  sessionHasCapacity,
} from '@/lib/session-signups';

const log = createLogger("slug-schedule-signup-actions");

interface ActionResult {
  success: boolean;
  error?: string;
  code?: string;
  status?: number;
  promotedId?: string | null;
  csv?: string;
}

async function resolveEventBySlug(slug: string) {
  return prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, sessionSignupsEnabled: true },
  });
}

function refresh(slug: string, sessionId?: string) {
  revalidatePath(`/organizer/events/${slug}/schedule`);
  revalidatePath(`/events/${slug}/schedule`);
  if (sessionId) {
    revalidatePath(`/events/${slug}/schedule/${sessionId}`);
  }
  revalidatePath(`/events/${slug}/me/agenda`);
  revalidatePath(`/events/${slug}/me`);
}

/**
 * Organizer cancel. Promotes the waitlist head when a SIGNED_UP seat frees.
 */
export async function cancelSessionSignupAsOrganizer(
  slug: string,
  signupId: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const result = await withSerializableRetry(
      async (tx) => {
        const signup = await tx.sessionSignup.findFirst({
          where: { id: signupId, eventId: event.id },
          select: { id: true, status: true, sessionId: true },
        });
        if (!signup) {
          return {
            ok: false as const,
            error: 'Signup not found for this event',
          };
        }

        await tx.$queryRaw`
          SELECT id FROM "Session" WHERE id = ${signup.sessionId} FOR UPDATE
        `;

        const currentSession = await tx.session.findUnique({
          where: { id: signup.sessionId },
          select: {
            signupsEnabled: true,
            event: { select: { sessionSignupsEnabled: true } },
          },
        });
        const allowPromotion =
          currentSession != null &&
          isSessionSignupsEnabled(
            currentSession.event.sessionSignupsEnabled,
            currentSession.signupsEnabled
          );

        const activeRows = await tx.sessionSignup.findMany({
          where: {
            sessionId: signup.sessionId,
            eventId: event.id,
            status: { in: ['SIGNED_UP', 'WAITLISTED'] },
          },
          select: {
            id: true,
            status: true,
            createdAt: true,
            email: true,
            name: true,
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });

        const plan = planCancelAndPromote({
          signupId: signup.id,
          allowPromotion,
          signups: activeRows,
        });
        if (plan.error || !plan.cancelId) {
          return {
            ok: false as const,
            error: plan.error ?? 'Unable to cancel signup',
          };
        }

        await tx.sessionSignup.update({
          where: { id: plan.cancelId },
          data: { status: 'CANCELLED' },
        });

        let promotedId: string | null = null;
        let promotedEmail: string | null = null;
        let promotedName: string | null = null;
        if (plan.promoteId) {
          await tx.sessionSignup.update({
            where: { id: plan.promoteId },
            data: { status: 'SIGNED_UP' },
          });
          promotedId = plan.promoteId;
          const promoted = activeRows.find((r) => r.id === plan.promoteId);
          promotedEmail = promoted?.email ?? null;
          promotedName = promoted?.name ?? null;
        }

        return {
          ok: true as const,
          sessionId: signup.sessionId,
          promotedId,
          promotedEmail,
          promotedName,
        };
      },
      {
        maxWait: 5_000,
        timeout: 10_000,
      }
    ).catch((error: unknown) => {
      if (isPrismaSerializationConflict(error)) return { ok: false as const, ...SERIALIZABLE_CONFLICT };
      throw error;
    });

    if (!result.ok) {
      const { ok: _ok, ...failure } = result;
      return { success: false, ...failure };
    }

    // Cancel the removed seat's pending reminder and schedule one for any promoted attendee.
    await cancelSessionReminder(signupId);
    if (result.promotedId) {
      notifyWaitlistPromotion({
        eventId: event.id,
        sessionId: result.sessionId,
        promotedSignupId: result.promotedId,
        promotedEmail: result.promotedEmail,
        promotedName: result.promotedName,
        cancelledSignupId: signupId,
      });
      await scheduleReminderForSignupId(result.promotedId);
    }

    refresh(slug, result.sessionId);
    return { success: true, promotedId: result.promotedId };
  } catch (error) {
    const failure = mapDatabaseError(error) ?? appError('ERR_API_004');
    log.warn('cancelSessionSignupAsOrganizer failed', { code: failure.code });
    return {
      success: false,
      ...failure.toPublicJSON(),
    };
  }
}

/**
 * Organizer confirm: promote a WAITLISTED signup to SIGNED_UP when a seat
 * is available (capacity not exceeded).
 */
export async function confirmSessionSignupAsOrganizer(
  slug: string,
  signupId: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const result = await withSerializableRetry(
      async (tx) => {
        const signup = await tx.sessionSignup.findFirst({
          where: { id: signupId, eventId: event.id },
          select: {
            id: true,
            status: true,
            sessionId: true,
          },
        });
        if (!signup) {
          return {
            ok: false as const,
            error: 'Signup not found for this event',
          };
        }
        if (signup.status === 'SIGNED_UP') {
          return { ok: false as const, error: 'Signup is already confirmed' };
        }
        if (signup.status === 'CANCELLED') {
          return {
            ok: false as const,
            error: 'Cannot confirm a cancelled signup',
          };
        }
        if (signup.status !== 'WAITLISTED') {
          return {
            ok: false as const,
            error: 'Only waitlisted signups can be confirmed',
          };
        }

        await tx.$queryRaw`
          SELECT id FROM "Session" WHERE id = ${signup.sessionId} FOR UPDATE
        `;

        // Re-read mutable controls under the session lock so a concurrent
        // organizer toggle cannot confirm a seat from stale "on" state.
        const currentSession = await tx.session.findUnique({
          where: { id: signup.sessionId },
          select: {
            capacityOverride: true,
            signupsEnabled: true,
            event: { select: { sessionSignupsEnabled: true } },
          },
        });
        if (!currentSession) {
          return {
            ok: false as const,
            error: 'Session not found for this signup',
          };
        }
        if (
          !isSessionSignupsEnabled(
            currentSession.event.sessionSignupsEnabled,
            currentSession.signupsEnabled
          )
        ) {
          return {
            ok: false as const,
            error: SESSION_SIGNUPS_DISABLED_ERROR,
          };
        }

        const capacity = resolveSignupCapacity(
          currentSession.capacityOverride
        );

        const signedUpCount = await tx.sessionSignup.count({
          where: {
            sessionId: signup.sessionId,
            eventId: event.id,
            status: 'SIGNED_UP',
          },
        });

        // Same capacity decision path as public reserve — reject when full.
        if (
          sessionHasCapacity(capacity) &&
          decideSignupStatus(signedUpCount, capacity) === 'WAITLISTED'
        ) {
          return {
            ok: false as const,
            error:
              'Session is full. Cancel a confirmed seat first to free a spot.',
          };
        }

        await tx.sessionSignup.update({
          where: { id: signup.id },
          data: { status: 'SIGNED_UP' },
        });

        return { ok: true as const, sessionId: signup.sessionId };
      },
      {
        maxWait: 5_000,
        timeout: 10_000,
      }
    ).catch((error: unknown) => {
      if (isPrismaSerializationConflict(error)) return { ok: false as const, ...SERIALIZABLE_CONFLICT };
      throw error;
    });

    if (!result.ok) {
      const { ok: _ok, ...failure } = result;
      return { success: false, ...failure };
    }

    // Schedule the same agenda reminder for an organizer-confirmed seat.
    await scheduleReminderForSignupId(signupId);

    refresh(slug, result.sessionId);
    return { success: true };
  } catch (error) {
    const failure = mapDatabaseError(error) ?? appError('ERR_API_004');
    log.warn('confirmSessionSignupAsOrganizer failed', { code: failure.code });
    return {
      success: false,
      ...failure.toPublicJSON(),
    };
  }
}

/**
 * CSV export of active (and optional cancelled) sign-ups for check-in /
 * offline roster use. Event-scoped; requires admin.
 */
export async function exportSessionSignupsCsv(
  slug: string,
  options?: { sessionId?: string; includeCancelled?: boolean }
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const rows = await prisma.sessionSignup.findMany({
      where: {
        eventId: event.id,
        ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
        ...(options?.includeCancelled
          ? {}
          : { status: { in: ['SIGNED_UP', 'WAITLISTED'] } }),
      },
      select: {
        name: true,
        email: true,
        status: true,
        clerkUserId: true,
        createdAt: true,
        sessionId: true,
        session: { select: { title: true } },
      },
      orderBy: [
        { session: { startTime: 'asc' } },
        { status: 'asc' },
        { createdAt: 'asc' },
      ],
    });

    const csv = buildSessionSignupsCsv(
      rows.map((row) => ({
        sessionTitle: row.session.title,
        sessionId: row.sessionId,
        name: row.name,
        email: row.email,
        status: row.status,
        clerkUserId: row.clerkUserId,
        createdAt: row.createdAt,
      }))
    );

    return { success: true, csv };
  } catch (error) {
    log.error('exportSessionSignupsCsv failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to export CSV',
    };
  }
}
