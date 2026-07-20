/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from "@/lib/db";
import { checkDemoEventBySlug } from "@/lib/demo-mode-guard";
import { NextRequest, NextResponse } from "next/server";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ eventSlug: string }> }
) {
  try {
    const { eventSlug } = await params;
    const body = await request.json();
    const { email } = body;

    if (!email || typeof email !== "string") {
      return NextResponse.json(
        { error: "Valid email address is required" },
        { status: 400 }
      );
    }

    // Basic email validation
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return NextResponse.json(
        { error: "Invalid email format" },
        { status: 400 }
      );
    }

    const normalizedEmail = email.toLowerCase().trim();

    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true, earlyAccessEmails: true, status: true },
    });

    if (!event) {
      return NextResponse.json({ error: "Event not found" }, { status: 404 });
    }

    // Demo Mode: reject all mutations against demo-enabled events.
    const demoCheck = await checkDemoEventBySlug(eventSlug);
    if (demoCheck.rejected) {
      return NextResponse.json(
        { error: demoCheck.message },
        { status: demoCheck.status }
      );
    }

    if (event.status !== "COMING_SOON") {
      return NextResponse.json(
        { error: "Event is not in coming soon mode" },
        { status: 400 }
      );
    }

    // Check if already registered
    if (event.earlyAccessEmails.includes(normalizedEmail)) {
      return NextResponse.json({
        success: true,
        message: "You're already on the list!",
        alreadyRegistered: true,
      });
    }

    // Append email to the array
    await prisma.event.update({
      where: { id: event.id },
      data: {
        earlyAccessEmails: {
          push: normalizedEmail,
        },
      },
    });

    return NextResponse.json({
      success: true,
      message: "You've been added to the notification list!",
      alreadyRegistered: false,
    });
  } catch {
    return NextResponse.json(
      { error: "Something went wrong" },
      { status: 500 }
    );
  }
}
