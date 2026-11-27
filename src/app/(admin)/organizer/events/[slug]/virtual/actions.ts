'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { prisma } from '@/lib/db';
import { requireEventPermission, requireSiteAdmin } from '@/lib/event-permission';
import { WebinarProvider, VirtualSessionStatus } from '@prisma/client';
import {
  normalizeOptionalHttpUrl,
  normalizeOptionalRtmpUrl,
} from '@/lib/url-validation';
import {
  createBeehiivWebinarsClient,
  getBeehiivWebinarsEnvStatus,
  isBeehiivWebinarOperationSupported,
  isBeehiivWebinarsConfigured,
  type BeehiivWebinar,
} from '@/lib/esp/beehiiv-webinars';
import {
  buildCreateBeehiivWebinarInput,
  formatBeehiivVirtualSessionMapError,
  mapBeehiivWebinarToVirtualSessionFields,
  type VirtualSessionBeehiivFields,
} from '@/lib/esp/beehiiv-virtual-session-map';
import { mergeEventFeatures } from '@/lib/event-features';
import { VIRTUAL_LINK_ONLY_FEATURE } from '@/lib/virtual-link-only';
import { recordVirtualRegistrationActivity } from '@/lib/activity-write-server';

const log = createLogger("slug-virtual-actions");

export interface CreateVirtualSessionData {
  provider: WebinarProvider;
  externalId?: string;
  joinUrl?: string;
  hostUrl?: string;
  registrationUrl?: string;
  streamKey?: string;
  streamUrl?: string;
  youtubeVideoId?: string;
  youtubeStreamKey?: string;
  recordingUrl?: string;
}

export interface UpdateVirtualSessionData {
  provider?: WebinarProvider;
  externalId?: string | null;
  joinUrl?: string | null;
  hostUrl?: string | null;
  registrationUrl?: string | null;
  streamKey?: string | null;
  streamUrl?: string | null;
  youtubeVideoId?: string | null;
  youtubeStreamKey?: string | null;
  recordingUrl?: string | null;
  attendeeCount?: number | null;
  peakConcurrent?: number | null;
  avgWatchTime?: number | null;
}

/** Safe Beehiiv status for organizer virtual-session UI (no secrets). */
export interface BeehiivWebinarUiStatus {
  connectionStatus: 'connected' | 'not_configured' | 'error';
  configured: boolean;
  operations: {
    create: boolean;
    get: boolean;
    list: boolean;
  };
  integrationsPathHint: string;
}

export type BeehiivMapActionResult =
  | {
      success: true;
      fields: VirtualSessionBeehiivFields;
      webinar: BeehiivWebinar;
      virtualSessionId: string;
      message?: string;
    }
  | {
      success: false;
      error: string;
      code:
        | 'not_configured'
        | 'not_supported'
        | 'error'
        | 'not_found'
        | 'validation';
      /** Partial fields when the organizer already stored an id manually. */
      fields?: Partial<VirtualSessionBeehiivFields>;
    };

export interface VirtualRegistrationData {
  firstName: string;
  lastName: string;
  email: string;
  organization?: string;
  joinedAt?: Date;
  leftAt?: Date;
  watchTimeSeconds?: number;
}

export async function createVirtualSession(
  sessionId: string,
  data: CreateVirtualSessionData
) {
  try {
    await requireEventPermission('event:manage', { resource: 'session', id: sessionId });

    const validatedUrls = {
      joinUrl: normalizeOptionalHttpUrl(data.joinUrl, {
        label: 'Attendee join URL',
      }),
      hostUrl: normalizeOptionalHttpUrl(data.hostUrl, {
        label: 'Host URL',
      }),
      registrationUrl: normalizeOptionalHttpUrl(data.registrationUrl, {
        label: 'Registration URL',
      }),
      streamUrl: normalizeOptionalRtmpUrl(data.streamUrl, {
        label: 'Stream URL',
      }),
      recordingUrl: normalizeOptionalHttpUrl(data.recordingUrl, {
        label: 'Virtual session recording URL',
      }),
    };

    // Verify session exists
    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      include: { virtualSession: true },
    });

    if (!session) {
      throw new Error('Session not found');
    }

    if (session.virtualSession) {
      throw new Error('Virtual session already exists for this session');
    }

    const externalId = data.externalId?.trim() || null;

    const virtualSession = await prisma.virtualSession.create({
      data: {
        sessionId,
        provider: data.provider,
        externalId,
        joinUrl: validatedUrls.joinUrl,
        hostUrl: validatedUrls.hostUrl,
        registrationUrl: validatedUrls.registrationUrl,
        streamKey: data.streamKey || null,
        streamUrl: validatedUrls.streamUrl,
        youtubeVideoId: data.youtubeVideoId || null,
        youtubeStreamKey: data.youtubeStreamKey || null,
        recordingUrl: validatedUrls.recordingUrl,
        status: VirtualSessionStatus.SCHEDULED,
      },
      include: {
        session: true,
        registrations: true,
      },
    });

    return {
      success: true,
      virtualSession,
    };
  } catch (error) {
    log.error('Error creating virtual session:', error);
    throw error;
  }
}

export async function updateVirtualSession(
  virtualSessionId: string,
  data: UpdateVirtualSessionData
) {
  try {
    await requireSiteAdmin();

    const validatedUrls = {
      ...(data.joinUrl !== undefined && {
        joinUrl: normalizeOptionalHttpUrl(data.joinUrl, {
          label: 'Attendee join URL',
        }),
      }),
      ...(data.hostUrl !== undefined && {
        hostUrl: normalizeOptionalHttpUrl(data.hostUrl, {
          label: 'Host URL',
        }),
      }),
      ...(data.registrationUrl !== undefined && {
        registrationUrl: normalizeOptionalHttpUrl(data.registrationUrl, {
          label: 'Registration URL',
        }),
      }),
      ...(data.streamUrl !== undefined && {
        streamUrl: normalizeOptionalRtmpUrl(data.streamUrl, {
          label: 'Stream URL',
        }),
      }),
      ...(data.recordingUrl !== undefined && {
        recordingUrl: normalizeOptionalHttpUrl(data.recordingUrl, {
          label: 'Virtual session recording URL',
        }),
      }),
    };

    // Verify virtual session exists
    const virtualSession = await prisma.virtualSession.findUnique({
      where: { id: virtualSessionId },
    });

    if (!virtualSession) {
      throw new Error('Virtual session not found');
    }

    const updated = await prisma.virtualSession.update({
      where: { id: virtualSessionId },
      data: {
        ...(data.provider && { provider: data.provider }),
        ...(data.externalId !== undefined && {
          externalId: data.externalId?.trim() || null,
        }),
        ...validatedUrls,
        ...(data.streamKey !== undefined && { streamKey: data.streamKey }),
        ...(data.youtubeVideoId !== undefined && { youtubeVideoId: data.youtubeVideoId }),
        ...(data.youtubeStreamKey !== undefined && { youtubeStreamKey: data.youtubeStreamKey }),
        ...(data.attendeeCount !== undefined && { attendeeCount: data.attendeeCount }),
        ...(data.peakConcurrent !== undefined && { peakConcurrent: data.peakConcurrent }),
        ...(data.avgWatchTime !== undefined && { avgWatchTime: data.avgWatchTime }),
      },
      include: {
        session: true,
        registrations: true,
      },
    });

    return {
      success: true,
      virtualSession: updated,
    };
  } catch (error) {
    log.error('Error updating virtual session:', error);
    throw error;
  }
}

export async function updateVirtualSessionStatus(
  virtualSessionId: string,
  status: VirtualSessionStatus
) {
  try {
    await requireSiteAdmin();

    const virtualSession = await prisma.virtualSession.findUnique({
      where: { id: virtualSessionId },
    });

    if (!virtualSession) {
      throw new Error('Virtual session not found');
    }

    const updated = await prisma.virtualSession.update({
      where: { id: virtualSessionId },
      data: { status },
      include: {
        session: true,
        registrations: true,
      },
    });

    // After a Beehiiv-linked session ends (or goes live), request attendance pull.
    // Fire-and-forget — never block status changes on Inngest/API availability.
    if (
      updated.provider === 'BEEHIIV' &&
      updated.externalId &&
      (status === 'ENDED' || status === 'LIVE')
    ) {
      try {
        const { inngest } = await import('@/inngest/client');
        const { BEEHIIV_ATTENDANCE_SYNC_EVENT } = await import(
          '@/inngest/beehiiv-attendance'
        );
        await inngest.send({
          name: BEEHIIV_ATTENDANCE_SYNC_EVENT,
          data: {
            virtualSessionId: updated.id,
            liveOrRecent: false,
            allowLiveStatus: true,
          },
        });
      } catch (err) {
        log.warn('[virtual-session] attendance sync enqueue failed', { arg0: err instanceof Error ? err.message : err });
      }
    }

    return {
      success: true,
      virtualSession: updated,
    };
  } catch (error) {
    log.error('Error updating virtual session status:', error);
    throw error;
  }
}

export async function getVirtualRegistrations(virtualSessionId: string) {
  try {
    await requireSiteAdmin();

    const registrations = await prisma.virtualRegistration.findMany({
      where: { virtualSessionId },
      include: {
        registration: {
          select: {
            clerkUserId: true,
            status: true,
          },
        },
      },
      orderBy: { joinedAt: 'desc' },
    });

    return {
      success: true,
      registrations,
    };
  } catch (error) {
    log.error('Error getting virtual registrations:', error);
    throw error;
  }
}

export async function recordAttendance(
  virtualSessionId: string,
  registrationId: string | null,
  data: VirtualRegistrationData
) {
  try {
    await requireSiteAdmin();

    // Check if registration already exists
    const existingReg = await prisma.virtualRegistration.findFirst({
      where: {
        virtualSessionId,
        email: data.email,
      },
    });

    if (existingReg) {
      // Update existing registration (attendance fields only — not a registration rewrite).
      const updated = await prisma.virtualRegistration.update({
        where: { id: existingReg.id },
        data: {
          ...(data.joinedAt && { joinedAt: data.joinedAt }),
          ...(data.leftAt && { leftAt: data.leftAt }),
          ...(data.watchTimeSeconds !== undefined && { watchTimeSeconds: data.watchTimeSeconds }),
        },
      });

      return {
        success: true,
        registration: updated,
        isNew: false,
      };
    }

    // Create new registration
    const created = await prisma.virtualRegistration.create({
      data: {
        virtualSessionId,
        registrationId: registrationId || undefined,
        firstName: data.firstName,
        lastName: data.lastName,
        email: data.email,
        organization: data.organization || null,
        joinedAt: data.joinedAt || new Date(),
        leftAt: data.leftAt || null,
        watchTimeSeconds: data.watchTimeSeconds || 0,
      },
    });

    // #788: native organizer-recorded webinar registration → activity feed.
    const vs = await prisma.virtualSession.findUnique({
      where: { id: virtualSessionId },
      select: {
        session: { select: { eventId: true, title: true } },
      },
    });
    if (vs?.session.eventId) {
      await recordVirtualRegistrationActivity({
        eventId: vs.session.eventId,
        action: 'created',
        source: 'native',
        virtualRegistrationId: created.id,
        virtualSessionId,
        firstName: created.firstName,
        lastName: created.lastName,
        email: created.email,
        sessionTitle: vs.session.title,
        espSynced: created.espSynced,
        beehiivSyncStatus: created.espSynced ? 'SUCCESS' : 'PENDING',
        externalId: created.externalId,
        actorType: 'HUMAN',
      });
    }

    return {
      success: true,
      registration: created,
      isNew: true,
    };
  } catch (error) {
    log.error('Error recording attendance:', error);
    throw error;
  }
}

export async function deleteVirtualSession(virtualSessionId: string) {
  try {
    await requireSiteAdmin();

    const virtualSession = await prisma.virtualSession.findUnique({
      where: { id: virtualSessionId },
    });

    if (!virtualSession) {
      throw new Error('Virtual session not found');
    }

    await prisma.virtualSession.delete({
      where: { id: virtualSessionId },
    });

    return {
      success: true,
      message: 'Virtual session deleted successfully',
    };
  } catch (error) {
    log.error('Error deleting virtual session:', error);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Beehiiv webinar create / link (#468)
// ---------------------------------------------------------------------------

/**
 * Passive Beehiiv webinars status for the organizer virtual UI.
 * Never includes credentials. `eventSlug` builds an Integrations deep-link path.
 */
export async function getBeehiivWebinarUiStatus(
  eventSlug: string,
): Promise<BeehiivWebinarUiStatus> {
  await requireEventPermission('event:manage', { eventSlug });
  const slug = eventSlug?.trim() || '';
  return {
    connectionStatus: getBeehiivWebinarsEnvStatus(),
    configured: isBeehiivWebinarsConfigured(),
    operations: {
      create: isBeehiivWebinarOperationSupported('create_webinar'),
      get: isBeehiivWebinarOperationSupported('get_webinar'),
      list: isBeehiivWebinarOperationSupported('list_webinars'),
    },
    integrationsPathHint: slug
      ? `/organizer/events/${slug}/integrations`
      : '/organizer',
  };
}

/**
 * Create a Beehiiv webinar from a ConferenceOS session and store id + URLs
 * on the linked VirtualSession (creating a BEEHIIV VirtualSession when needed).
 * Degrades with a typed error when the API is not configured or not supported;
 * manual URL fields remain the fallback.
 */
export async function createBeehiivWebinarForSession(
  sessionId: string,
): Promise<BeehiivMapActionResult> {
  try {
    await requireEventPermission('event:manage', { resource: 'session', id: sessionId });

    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      include: { virtualSession: true, event: { select: { slug: true } } },
    });

    if (!session) {
      return {
        success: false,
        error: 'Session not found',
        code: 'not_found',
      };
    }

    const client = createBeehiivWebinarsClient();
    const input = buildCreateBeehiivWebinarInput({
      title: session.title,
      description: session.description,
      startTime: session.startTime,
      endTime: session.endTime,
    });

    const result = await client.createWebinar(input);

    if (result.status !== 'ok') {
      return {
        success: false,
        error: formatBeehiivVirtualSessionMapError(result),
        code:
          result.status === 'not_configured'
            ? 'not_configured'
            : result.status === 'not_supported'
              ? 'not_supported'
              : 'error',
      };
    }

    const fields = mapBeehiivWebinarToVirtualSessionFields(result.data);
    if (!fields.externalId) {
      return {
        success: false,
        error: 'Beehiiv created a webinar without an id. Paste URLs manually.',
        code: 'error',
      };
    }

    const validated = validateBeehiivFieldUrls(fields);
    const virtualSession = await upsertBeehiivVirtualSession(
      session,
      validated,
    );

    return {
      success: true,
      fields: validated,
      webinar: result.data,
      virtualSessionId: virtualSession.id,
      message: 'Beehiiv webinar created and linked to this virtual session.',
    };
  } catch (error) {
    log.error('Error creating Beehiiv webinar for session:', error);
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : 'Failed to create Beehiiv webinar',
      code: 'error',
    };
  }
}

/**
 * Link an existing Beehiiv webinar id onto the session's VirtualSession,
 * pulling metadata + URLs from the API when available.
 */
export async function linkBeehiivWebinarToSession(
  sessionId: string,
  webinarId: string,
): Promise<BeehiivMapActionResult> {
  try {
    await requireEventPermission('event:manage', { resource: 'session', id: sessionId });

    const id = webinarId?.trim();
    if (!id) {
      return {
        success: false,
        error: 'Enter a Beehiiv webinar id to link.',
        code: 'validation',
      };
    }

    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      include: { virtualSession: true, event: { select: { slug: true } } },
    });

    if (!session) {
      return {
        success: false,
        error: 'Session not found',
        code: 'not_found',
      };
    }

    const client = createBeehiivWebinarsClient();
    const result = await client.getWebinar(id);

    if (result.status !== 'ok') {
      // When get is unavailable, still allow storing the external id so the
      // organizer can finish with manual URLs (graceful degrade).
      if (
        result.status === 'not_supported' ||
        result.status === 'not_configured'
      ) {
        const fields: VirtualSessionBeehiivFields = {
          externalId: id,
          registrationUrl: null,
          joinUrl: null,
          hostUrl: null,
          recordingUrl: null,
        };
        const virtualSession = await upsertBeehiivVirtualSession(
          session,
          fields,
          { preserveExistingUrls: true },
        );
        return {
          success: true,
          fields: {
            externalId: id,
            registrationUrl: virtualSession.registrationUrl,
            joinUrl: virtualSession.joinUrl,
            hostUrl: virtualSession.hostUrl,
            recordingUrl: virtualSession.recordingUrl,
          },
          webinar: {
            id,
            name: session.title,
          },
          virtualSessionId: virtualSession.id,
          message: formatBeehiivVirtualSessionMapError(result),
        };
      }

      return {
        success: false,
        error: formatBeehiivVirtualSessionMapError(result),
        code: 'error',
        fields: { externalId: id },
      };
    }

    const fields = mapBeehiivWebinarToVirtualSessionFields(result.data);
    if (!fields.externalId) fields.externalId = id;
    const validated = validateBeehiivFieldUrls(fields);
    const virtualSession = await upsertBeehiivVirtualSession(
      session,
      validated,
    );

    return {
      success: true,
      fields: validated,
      webinar: result.data,
      virtualSessionId: virtualSession.id,
      message: 'Beehiiv webinar linked. URLs filled from the API when present.',
    };
  } catch (error) {
    log.error('Error linking Beehiiv webinar to session:', error);
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : 'Failed to link Beehiiv webinar',
      code: 'error',
    };
  }
}

/**
 * List Beehiiv webinars for the organizer picker. Returns empty list + message
 * when not configured / not supported so the UI can show paste-id fallback.
 */
export async function listBeehiivWebinarsForPicker(): Promise<
  | { success: true; webinars: BeehiivWebinar[] }
  | {
      success: false;
      error: string;
      code: 'not_configured' | 'not_supported' | 'error';
      webinars: BeehiivWebinar[];
    }
> {
  try {
    await requireSiteAdmin();
    const client = createBeehiivWebinarsClient();
    const result = await client.listWebinars({ limit: 50 });

    if (result.status === 'ok') {
      return { success: true, webinars: result.data };
    }

    return {
      success: false,
      error: formatBeehiivVirtualSessionMapError(result),
      code:
        result.status === 'not_configured'
          ? 'not_configured'
          : result.status === 'not_supported'
            ? 'not_supported'
            : 'error',
      webinars: [],
    };
  } catch (error) {
    log.error('Error listing Beehiiv webinars:', error);
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : 'Failed to list Beehiiv webinars',
      code: 'error',
      webinars: [],
    };
  }
}

function validateBeehiivFieldUrls(
  fields: VirtualSessionBeehiivFields,
): VirtualSessionBeehiivFields {
  return {
    externalId: fields.externalId,
    registrationUrl: normalizeOptionalHttpUrl(fields.registrationUrl, {
      label: 'Beehiiv registration URL',
    }),
    joinUrl: normalizeOptionalHttpUrl(fields.joinUrl, {
      label: 'Beehiiv join URL',
    }),
    hostUrl: normalizeOptionalHttpUrl(fields.hostUrl, {
      label: 'Beehiiv host URL',
    }),
    recordingUrl: normalizeOptionalHttpUrl(fields.recordingUrl, {
      label: 'Beehiiv recording URL',
    }),
  };
}

/**
 * #786: event-level link-only mode (default ON). Stores on Event.features —
 * no schema change. When enabled, the public virtual page is a single
 * external CTA (no in-app player or registration form).
 */
export async function setVirtualLinkOnlyMode(
  eventId: string,
  enabled: boolean
): Promise<{ success: true; linkOnly: boolean } | { success: false; error: string }> {
  try {
    await requireEventPermission('event:manage', { eventId });

    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, features: true },
    });
    if (!event) {
      return { success: false, error: 'Event not found' };
    }

    const features = mergeEventFeatures(event.features, {
      [VIRTUAL_LINK_ONLY_FEATURE]: enabled,
    });

    await prisma.event.update({
      where: { id: eventId },
      data: { features },
    });

    return { success: true, linkOnly: enabled };
  } catch (error) {
    log.error('Error updating virtual link-only mode:', error);
    return {
      success: false,
      error: 'Failed to update link-only mode',
    };
  }
}

async function upsertBeehiivVirtualSession(
  session: {
    id: string;
    virtualSession: {
      id: string;
      registrationUrl: string | null;
      joinUrl: string | null;
      hostUrl: string | null;
      recordingUrl: string | null;
    } | null;
  },
  fields: VirtualSessionBeehiivFields,
  options?: { preserveExistingUrls?: boolean },
) {
  const preserve = options?.preserveExistingUrls === true;
  const existing = session.virtualSession;

  const nextUrls = {
    registrationUrl: preserve
      ? (fields.registrationUrl ?? existing?.registrationUrl ?? null)
      : fields.registrationUrl,
    joinUrl: preserve
      ? (fields.joinUrl ?? existing?.joinUrl ?? null)
      : fields.joinUrl,
    hostUrl: preserve
      ? (fields.hostUrl ?? existing?.hostUrl ?? null)
      : fields.hostUrl,
    recordingUrl: preserve
      ? (fields.recordingUrl ?? existing?.recordingUrl ?? null)
      : fields.recordingUrl,
  };

  if (existing) {
    return prisma.virtualSession.update({
      where: { id: existing.id },
      data: {
        provider: WebinarProvider.BEEHIIV,
        externalId: fields.externalId,
        ...nextUrls,
      },
    });
  }

  return prisma.virtualSession.create({
    data: {
      sessionId: session.id,
      provider: WebinarProvider.BEEHIIV,
      externalId: fields.externalId,
      ...nextUrls,
      status: VirtualSessionStatus.SCHEDULED,
    },
  });
}
