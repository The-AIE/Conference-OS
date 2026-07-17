'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { prisma } from '@/lib/db';
import { requireAdmin } from '@/lib/auth';
import { WebinarProvider, VirtualSessionStatus } from '@prisma/client';

export interface CreateVirtualSessionData {
  provider: WebinarProvider;
  joinUrl?: string;
  hostUrl?: string;
  registrationUrl?: string;
  streamKey?: string;
  streamUrl?: string;
  youtubeVideoId?: string;
  youtubeStreamKey?: string;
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
        joinUrl: data.joinUrl || null,
        hostUrl: data.hostUrl || null,
        registrationUrl: data.registrationUrl || null,
        streamKey: data.streamKey || null,
        streamUrl: data.streamUrl || null,
        youtubeVideoId: data.youtubeVideoId || null,
        youtubeStreamKey: data.youtubeStreamKey || null,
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
        ...(data.joinUrl !== undefined && { joinUrl: data.joinUrl }),
        ...(data.hostUrl !== undefined && { hostUrl: data.hostUrl }),
        ...(data.registrationUrl !== undefined && { registrationUrl: data.registrationUrl }),
        ...(data.streamKey !== undefined && { streamKey: data.streamKey }),
        ...(data.streamUrl !== undefined && { streamUrl: data.streamUrl }),
        ...(data.youtubeVideoId !== undefined && { youtubeVideoId: data.youtubeVideoId }),
        ...(data.youtubeStreamKey !== undefined && { youtubeStreamKey: data.youtubeStreamKey }),
        ...(data.recordingUrl !== undefined && { recordingUrl: data.recordingUrl }),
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
