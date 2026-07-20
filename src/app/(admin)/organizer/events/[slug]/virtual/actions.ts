'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { prisma } from '@/lib/db';
import { requireAdmin } from '@/lib/auth';
import { WebinarProvider, VirtualSessionStatus } from '@prisma/client';
import {
  normalizeOptionalHttpUrl,
  normalizeOptionalRtmpUrl,
} from '@/lib/url-validation';

export interface CreateVirtualSessionData {
  provider: WebinarProvider;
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
    await requireAdmin();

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

    const virtualSession = await prisma.virtualSession.create({
      data: {
        sessionId,
        provider: data.provider,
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
    console.error('Error creating virtual session:', error);
    throw error;
  }
}

export async function updateVirtualSession(
  virtualSessionId: string,
  data: UpdateVirtualSessionData
) {
  try {
    await requireAdmin();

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
    console.error('Error updating virtual session:', error);
    throw error;
  }
}

export async function updateVirtualSessionStatus(
  virtualSessionId: string,
  status: VirtualSessionStatus
) {
  try {
    await requireAdmin();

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

    return {
      success: true,
      virtualSession: updated,
    };
  } catch (error) {
    console.error('Error updating virtual session status:', error);
    throw error;
  }
}

export async function getVirtualRegistrations(virtualSessionId: string) {
  try {
    await requireAdmin();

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
    console.error('Error getting virtual registrations:', error);
    throw error;
  }
}

export async function recordAttendance(
  virtualSessionId: string,
  registrationId: string | null,
  data: VirtualRegistrationData
) {
  try {
    await requireAdmin();

    // Check if registration already exists
    const existingReg = await prisma.virtualRegistration.findFirst({
      where: {
        virtualSessionId,
        email: data.email,
      },
    });

    if (existingReg) {
      // Update existing registration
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

    return {
      success: true,
      registration: created,
      isNew: true,
    };
  } catch (error) {
    console.error('Error recording attendance:', error);
    throw error;
  }
}

export async function deleteVirtualSession(virtualSessionId: string) {
  try {
    await requireAdmin();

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
    console.error('Error deleting virtual session:', error);
    throw error;
  }
}
