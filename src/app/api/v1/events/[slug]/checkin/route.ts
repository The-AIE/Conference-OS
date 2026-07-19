/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { validateApiKey } from '@/lib/api-auth';

interface CheckInRequest {
  qrCode?: string;
  registrationId?: string;
}

interface CheckInResponse {
  success: boolean;
  message: string;
  data?: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    avatarUrl: string | null;
    ticketTypeName: string;
    status: string;
    checkInAt: string;
  };
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
): Promise<NextResponse<CheckInResponse>> {
  try {
    const { slug } = await params;
    const auth = await validateApiKey(request, 'checkin:write');

    if (auth instanceof NextResponse) {
      return auth as NextResponse<CheckInResponse>;
    }

    const body: CheckInRequest = await request.json();
    const { qrCode, registrationId } = body;

    if (!qrCode && !registrationId) {
      return NextResponse.json(
        { success: false, message: 'Either qrCode or registrationId is required' },
        { status: 400 }
      );
    }

    // Verify event exists
    const event = await prisma.event.findUnique({
      where: { slug },
      select: { id: true },
    });

    if (!event) {
      return NextResponse.json(
        { success: false, message: 'Event not found' },
        { status: 404 }
      );
    }

    // Find registration
    let registration;
    if (qrCode) {
      registration = await prisma.registration.findUnique({
        where: { qrCode: qrCode.trim() },
        include: { ticketType: { select: { name: true } } },
      });
    } else {
      registration = await prisma.registration.findUnique({
        where: { id: registrationId! },
        include: { ticketType: { select: { name: true } } },
      });
    }

    if (!registration) {
      return NextResponse.json(
        { success: false, message: 'Registration not found' },
        { status: 404 }
      );
    }

    if (registration.eventId !== event.id) {
      return NextResponse.json(
        { success: false, message: 'Registration does not belong to this event' },
        { status: 403 }
      );
    }

    if (registration.status === 'CANCELLED') {
      return NextResponse.json(
        { success: false, message: 'Cannot check in a cancelled registration' },
        { status: 400 }
      );
    }

    if (registration.status === 'CHECKED_IN') {
      return NextResponse.json(
        {
          success: true,
          message: 'Attendee already checked in',
          data: {
            id: registration.id,
            firstName: registration.firstName,
            lastName: registration.lastName,
            email: registration.email,
            avatarUrl: registration.avatarUrl,
            ticketTypeName: registration.ticketType.name,
            status: registration.status,
            checkInAt: registration.checkInAt?.toISOString() || '',
          },
        },
        { status: 200 }
      );
    }

    // Perform check-in
    const updatedRegistration = await prisma.registration.update({
      where: { id: registration.id },
      data: {
        checkInAt: new Date(),
        status: 'CHECKED_IN',
      },
      include: { ticketType: { select: { name: true } } },
    });

    return NextResponse.json(
      {
        success: true,
        message: 'Attendee checked in successfully',
        data: {
          id: updatedRegistration.id,
          firstName: updatedRegistration.firstName,
          lastName: updatedRegistration.lastName,
          email: updatedRegistration.email,
          avatarUrl: updatedRegistration.avatarUrl,
          ticketTypeName: updatedRegistration.ticketType.name,
          status: updatedRegistration.status,
          checkInAt: updatedRegistration.checkInAt?.toISOString() || '',
        },
      },
      { status: 200 }
    );
  } catch (error) {
    console.error('Check-in API error:', error);
    return NextResponse.json(
      { success: false, message: 'Internal server error' },
      { status: 500 }
    );
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
): Promise<NextResponse> {
  try {
    const { slug } = await params;
    const auth = await validateApiKey(request, 'checkin:write');

    if (auth instanceof NextResponse) {
      return auth;
    }

    // Verify event exists
    const event = await prisma.event.findUnique({
      where: { slug },
      select: { id: true },
    });

    if (!event) {
      return NextResponse.json(
        { success: false, message: 'Event not found' },
        { status: 404 }
      );
    }

    // Get check-in statistics
    const [total, checkedIn] = await Promise.all([
      prisma.registration.count({
        where: {
          eventId: event.id,
          status: { not: 'CANCELLED' },
        },
      }),
      prisma.registration.count({
        where: {
          eventId: event.id,
          status: 'CHECKED_IN',
        },
      }),
    ]);

    const remaining = total - checkedIn;
    const percentage = total === 0 ? 0 : Math.round((checkedIn / total) * 100);

    return NextResponse.json(
      {
        success: true,
        data: {
          total,
          checkedIn,
          remaining,
          percentage,
        },
      },
      { status: 200 }
    );
  } catch (error) {
    console.error('Check-in stats API error:', error);
    return NextResponse.json(
      { success: false, message: 'Internal server error' },
      { status: 500 }
    );
  }
}
