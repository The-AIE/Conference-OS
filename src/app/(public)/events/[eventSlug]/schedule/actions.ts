'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { Prisma } from '@prisma/client';
import { revalidatePath } from 'next/cache';
import { requirePageActor } from '@/lib/auth';
import { tryAwardEligibleBadges } from '@/lib/badges';
import { assertNotBot } from '@/lib/bot-protection';
import { prisma } from '@/lib/db';
import {
  assertNotDemoEventBySlug,
  DemoModeMutationError,
} from '@/lib/demo-mode-guard';
import { tryAwardKarma } from '@/lib/karma';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import {
  cancelSessionReminder,
  scheduleReminderForSignupId,
} from '@/lib/session-reminders-dispatch';
import {
  decideSignupStatus,
  findOverlappingReservation,
  isSessionSignupsEnabled,
  notifyWaitlistPromotion,
  parseSessionSignupInput,
  planCancelAndPromote,
  resolveSignupCapacity,
  SESSION_SIGNUPS_DISABLED_ERROR,
  sessionEnforcesOnePerTimeslot,
  sessionHasCapacity,
  type SessionSignupInput,
} from '@/lib/session-signups';

const log = createLogger("eventslug-schedule-actions");

export interface SessionSignupActionResult {
  success: boolean;
  error?: string;
  id?: string;
  status?: 'SIGNED_UP' | 'WAITLISTED' | 'CANCELLED';
  promotedId?: string | null;
}

const MAX_SERIALIZATION_ATTEMPTS = 5;

function isSerializationFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const msg = error.message.toLowerCase();
  return (
    msg.includes('could not serialize') ||
    msg.includes('serialization failure') ||
    msg.includes('40001') ||
    (error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2034')
  );
}

async function runSignupTransaction<T>(
  operation: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  for (let attempt = 1; attempt <= MAX_SERIALIZATION_ATTEMPTS; attempt += 1) {
    try {
      return await prisma.$transaction(operation, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 5_000,
        timeout: 10_000,
      });
    } catch (error) {
      if (
        !isSerializationFailure(error) ||
        attempt === MAX_SERIALIZATION_ATTEMPTS
      ) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 20));
    }
  }
  throw new Error('Session signup transaction retry loop exited unexpectedly');
}

function refresh(eventSlug: string, sessionId?: string) {
  revalidatePath(`/events/${eventSlug}/schedule`);
  if (sessionId) {
    revalidatePath(`/events/${eventSlug}/schedule/${sessionId}`);
  }
  revalidatePath(`/organizer/events/${eventSlug}/schedule`);
  revalidatePath(`/events/${eventSlug}/me/agenda`);
  revalidatePath(`/events/${eventSlug}/me`);
}

/**
 * Public session sign-up. Signed-in attendees only (clerkUserId).
 * eventId is bound from the route slug — never trusted from the client.
 *
 * Capacity guard: Serializable transaction + `SELECT … FOR UPDATE` on the
 * Session row, then count SIGNED_UP and assign status. The Nth+1 concurrent
 * seat cannot oversell under the lock.
 */
export async function signUpForSession(
  eventSlug: string,
  input: SessionSignupInput
): Promise<SessionSignupActionResult> {
  try {
    const user = await requirePageActor(`/events/${eventSlug}/schedule`).catch(
      () => null
    );
    if (!user?.id) {
      return {
        success: false,
        error: 'Sign in to reserve a seat for this session.',
      };
    }

    // Bot classification before any database call. It follows the session
    // gate: a signed-out caller is refused before the classifier or Prisma.
    const bot = await assertNotBot();
    if (!bot.ok) return { success: false, error: bot.error };

    await assertNotDemoEventBySlug(eventSlug);

    const parsed = parseSessionSignupInput(input);
    if (!parsed.ok) {
      return { success: false, error: parsed.error };
    }

    // Prefer Clerk profile email when available; fall back to form.
    const email =
      (user.email?.trim().toLowerCase() || parsed.value.email).toLowerCase();
    const name =
      [user.firstName, user.lastName].filter(Boolean).join(' ').trim() ||
      parsed.value.name;

    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: {
        id: true,
        slug: true,
        scheduleStatus: true,
        sessionSignupsEnabled: true,
      },
    });
    if (!event || !isSchedulePublished(event.scheduleStatus)) {
      return { success: false, error: 'Event schedule is not available' };
    }

    const session = await prisma.session.findFirst({
      where: {
        id: parsed.value.sessionId,
        eventId: event.id,
        isPublished: true,
      },
      select: {
        id: true,
        title: true,
        capacityOverride: true,
        signupsEnabled: true,
        startTime: true,
        endTime: true,
        tags: true,
        room: { select: { capacity: true } },
      },
    });
    if (!session) {
      return {
        success: false,
        error: 'That session is not available for sign-up.',
      };
    }

    // #726: fail closed when the effective product flag is off (hidden UI is
    // not enough — reject direct action calls too).
    if (
      !isSessionSignupsEnabled(
        event.sessionSignupsEnabled,
        session.signupsEnabled
      )
    ) {
      return { success: false, error: SESSION_SIGNUPS_DISABLED_ERROR };
    }

    const capacity = resolveSignupCapacity(session.capacityOverride);
    if (!sessionHasCapacity(capacity)) {
      return {
        success: false,
        error:
          'This session does not require (or offer) capacity-limited sign-up.',
      };
    }

    const result = await runSignupTransaction(async (tx) => {
      // Row-level lock serializes concurrent reserves on this session.
      await tx.$queryRaw`
        SELECT id FROM "Session" WHERE id = ${session.id} FOR UPDATE
      `;

      // Re-read mutable controls under the session lock. The organizer can
      // change the flag or capacity between the initial page/action lookup and
      // this transaction; a stale "on" value must never create a new seat.
      const currentSession = await tx.session.findUnique({
        where: { id: session.id },
        select: {
          isPublished: true,
          capacityOverride: true,
          signupsEnabled: true,
          tags: true,
          event: {
            select: {
              scheduleStatus: true,
              sessionSignupsEnabled: true,
            },
          },
        },
      });
      if (
        !currentSession ||
        !currentSession.isPublished ||
        !isSchedulePublished(currentSession.event.scheduleStatus)
      ) {
        return {
          ok: false as const,
          error: 'That session is not available for sign-up.',
        };
      }
      if (
        !isSessionSignupsEnabled(
          currentSession.event.sessionSignupsEnabled,
          currentSession.signupsEnabled
        )
      ) {
        return { ok: false as const, error: SESSION_SIGNUPS_DISABLED_ERROR };
      }
      const currentCapacity = resolveSignupCapacity(
        currentSession.capacityOverride
      );
      if (!sessionHasCapacity(currentCapacity)) {
        return {
          ok: false as const,
          error:
            'This session does not require (or offer) capacity-limited sign-up.',
        };
      }
      const enforceOnePer = sessionEnforcesOnePerTimeslot(currentSession.tags);

      const existingByUser = await tx.sessionSignup.findFirst({
        where: {
          sessionId: session.id,
          eventId: event.id,
          clerkUserId: user.id,
          status: { in: ['SIGNED_UP', 'WAITLISTED'] },
        },
        select: { id: true, status: true },
      });
      if (existingByUser) {
        return {
          ok: false as const,
          error: 'You already have a reservation for this session.',
        };
      }

      if (enforceOnePer) {
        const myActive = await tx.sessionSignup.findMany({
          where: {
            eventId: event.id,
            clerkUserId: user.id,
            status: { in: ['SIGNED_UP', 'WAITLISTED'] },
            sessionId: { not: session.id },
          },
          select: {
            sessionId: true,
            session: { select: { startTime: true, endTime: true } },
          },
        });
        const conflictId = findOverlappingReservation({
          enforce: true,
          targetStart: session.startTime,
          targetEnd: session.endTime,
          activeReservations: myActive.map((row) => ({
            sessionId: row.sessionId,
            startTime: row.session.startTime,
            endTime: row.session.endTime,
          })),
        });
        if (conflictId) {
          return {
            ok: false as const,
            error:
              'You already have a reservation in this time slot. Cancel it first or pick a non-overlapping session.',
          };
        }
      }

      const signedUpCount = await tx.sessionSignup.count({
        where: {
          sessionId: session.id,
          eventId: event.id,
          status: 'SIGNED_UP',
        },
      });

      // Conditional status assignment — under lock, signedUpCount cannot
      // race past capacity for SIGNED_UP seats (extras go WAITLISTED).
      const status = decideSignupStatus(signedUpCount, currentCapacity);

      const signup = await tx.sessionSignup.create({
        data: {
          sessionId: session.id,
          eventId: event.id,
          name,
          email,
          clerkUserId: user.id,
          status,
        },
        select: { id: true, status: true },
      });

      return { ok: true as const, signup };
    });

    if (!result.ok) {
      return { success: false, error: result.error };
    }

    // Best-effort karma for a successful session reservation.
    await tryAwardKarma(user.id, 'session_signup', {
      eventId: event.id,
      metadata: {
        sessionId: session.id,
        signupId: result.signup.id,
        status: result.signup.status,
        source: 'session_signup',
      },
    });
    await tryAwardEligibleBadges(user.id, {
      roles: user.role ? [user.role] : [],
    });

    // #422: schedule agenda reminder for confirmed seats only.
    if (result.signup.status === 'SIGNED_UP') {
      await scheduleReminderForSignupId(result.signup.id);
    }

    refresh(event.slug, session.id);
    return {
      success: true,
      id: result.signup.id,
      status: result.signup.status,
    };
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { success: false, error: error.message };
    }
    log.error('signUpForSession failed:', error);
    return {
      success: false,
      error: 'Sign-up failed. Please try again.',
    };
  }
}

/**
 * Cancel a session signup for this event. If the cancelled row held a
 * SIGNED_UP seat, promote the oldest WAITLISTED person in the same
 * transaction and fire the notification hook.
 */
export async function cancelSessionSignup(
  eventSlug: string,
  signupId: string
): Promise<SessionSignupActionResult> {
  try {
    const user = await requirePageActor(`/events/${eventSlug}/schedule`).catch(
      () => null
    );
    if (!user?.id) {
      return { success: false, error: 'Sign in to manage your reservation.' };
    }

    await assertNotDemoEventBySlug(eventSlug);

    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true, slug: true },
    });
    if (!event) {
      return { success: false, error: 'Event not found' };
    }

    const result = await runSignupTransaction(async (tx) => {
      const signup = await tx.sessionSignup.findFirst({
        where: { id: signupId, eventId: event.id },
        select: {
          id: true,
          status: true,
          sessionId: true,
          email: true,
          clerkUserId: true,
        },
      });
      if (!signup) {
        return { ok: false as const, error: 'Signup not found' };
      }

      if (!signup.clerkUserId || signup.clerkUserId !== user.id) {
        return {
          ok: false as const,
          error: 'You can only cancel your own sign-up.',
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
    });

    if (!result.ok) {
      return { success: false, error: result.error };
    }

    // #422: drop the cancelled attendee's pending reminder; schedule one for
    // whoever was promoted off the waitlist (if anyone).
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

    refresh(event.slug, result.sessionId);
    return {
      success: true,
      id: signupId,
      status: 'CANCELLED',
      promotedId: result.promotedId,
    };
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { success: false, error: error.message };
    }
    log.error('cancelSessionSignup failed:', error);
    return {
      success: false,
      error: 'Could not cancel sign-up. Please try again.',
    };
  }
}
