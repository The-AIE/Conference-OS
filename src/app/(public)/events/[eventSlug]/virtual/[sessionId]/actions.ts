'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { prisma } from '@/lib/db';
import { assertNotBot } from '@/lib/bot-protection';
import { assertNotDemoEvent, DemoModeMutationError } from '@/lib/demo-mode-guard';
import { enqueueBeehiivRegistrantPush } from '@/lib/esp/webinar-registrant-dispatch';
import { recordVirtualRegistrationActivity } from '@/lib/activity-write-server';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';
import { isVirtualLinkOnlyMode } from '@/lib/virtual-link-only';

const log = createLogger("virtual-sessionid-actions");

export interface RegisterVirtualSessionData {
  firstName: string;
  lastName: string;
  email: string;
  organization?: string;
}

// server-action-guard: public — public virtual session page /events/[eventSlug]/virtual/[sessionId] calls assertPublicActionRateLimit public:virtual-register and assertNotBot
export async function registerForVirtualSession(
  virtualSessionId: string,
  data: RegisterVirtualSessionData
) {
  const rl = await assertPublicActionRateLimit(
    'public:virtual-register',
    'publicForm'
  );
  if (!rl.ok) return { success: false, error: rl.error };

  // Classify bots before reading or writing virtual registration data.
  const bot = await assertNotBot();
  if (!bot.ok) return { success: false, error: bot.error };

  // Demo Mode: resolve the event for this virtual session and reject if
  // demo-enabled. Uses the server-side DB flag, not any client-supplied param.
  const virtualSession = await prisma.virtualSession.findUnique({
    where: { id: virtualSessionId },
    select: {
      session: {
        select: {
          eventId: true,
          event: { select: { features: true } },
        },
      },
    },
  });
  if (virtualSession?.session?.eventId) {
    // Return demo mutation failures through the normal action-result shape so Next.js does not mask the
    // reason as a generic server error.
    try {
      await assertNotDemoEvent(virtualSession.session.eventId);
    } catch (error) {
      if (error instanceof DemoModeMutationError) {
        return { success: false, error: error.message };
      }
      throw error;
    }
  }

  // Reject in-app registration for link-only events; attendees register with the external provider.
  if (isVirtualLinkOnlyMode(virtualSession?.session?.event ?? null)) {
    return {
      success: false,
      error:
        'This session uses external registration. Use the Register / Join button on the session page.',
    };
  }

  try {
    // Check if registration already exists
    const existingReg = await prisma.virtualRegistration.findFirst({
      where: {
        virtualSessionId,
        email: data.email,
      },
    });

    if (existingReg) {
      // Re-enqueue the Beehiiv push when an existing registration has not completed synchronization.
      if (!existingReg.espSynced) {
        void enqueueBeehiivRegistrantPush(existingReg.id);
      }
      return {
        success: true,
        message: 'You are already registered for this session',
        registrationId: existingReg.id,
      };
    }

    // Create new virtual registration
    const registration = await prisma.virtualRegistration.create({
      data: {
        virtualSessionId,
        firstName: data.firstName,
        lastName: data.lastName,
        email: data.email.trim().toLowerCase(),
        organization: data.organization || null,
        joinedAt: null,
        leftAt: null,
        watchTimeSeconds: 0,
      },
      include: {
        virtualSession: {
          include: {
            session: {
              include: {
                event: true,
              },
            },
          },
        },
      },
    });

    // Record webinar registration activity without making registration depend on the activity feed.
    const eventId =
      registration.virtualSession?.session?.eventId ??
      registration.virtualSession?.session?.event?.id;
    if (eventId) {
      await recordVirtualRegistrationActivity({
        eventId,
        action: 'created',
        source: 'native',
        virtualRegistrationId: registration.id,
        virtualSessionId,
        firstName: registration.firstName,
        lastName: registration.lastName,
        email: registration.email,
        sessionTitle: registration.virtualSession?.session?.title ?? null,
        espSynced: registration.espSynced,
        beehiivSyncStatus: registration.espSynced ? 'SUCCESS' : 'PENDING',
        externalId: registration.externalId,
      });
    }

    // Enqueue the Beehiiv registrant push without making the successful registration response depend on
    // it.
    void enqueueBeehiivRegistrantPush(registration.id);

    return {
      success: true,
      message: 'Successfully registered for this session',
      registrationId: registration.id,
    };
  } catch (error) {
    log.error('Error registering for virtual session:', error);
    return {
      success: false,
      error: 'Failed to register for session. Please try again.',
    };
  }
}

// server-action-guard: public — public virtual session page /events/[eventSlug]/virtual/[sessionId] calls assertPublicActionRateLimit public:virtual-status
export async function getVirtualSessionStatus(virtualSessionId: string) {
  const rl = await assertPublicActionRateLimit(
    'public:virtual-status',
    'publicForm'
  );
  if (!rl.ok) return { success: false, error: rl.error };

  try {
    const virtualSession = await prisma.virtualSession.findUnique({
      where: { id: virtualSessionId },
      select: {
        id: true,
        status: true,
        attendeeCount: true,
        peakConcurrent: true,
        avgWatchTime: true,
      },
    });

    if (!virtualSession) {
      return {
        success: false,
        error: 'Virtual session not found',
      };
    }

    return {
      success: true,
      status: virtualSession.status,
      attendeeCount: virtualSession.attendeeCount,
      peakConcurrent: virtualSession.peakConcurrent,
      avgWatchTime: virtualSession.avgWatchTime,
    };
  } catch (error) {
    log.error('Error fetching virtual session status:', error);
    return {
      success: false,
      error: 'Failed to fetch session status',
    };
  }
}
