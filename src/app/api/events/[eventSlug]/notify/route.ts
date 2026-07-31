/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { assertNotBot } from "@/lib/bot-protection";
import { prisma } from "@/lib/db";
import { checkDemoEventBySlug } from "@/lib/demo-mode-guard";
import {
  encodeInterestEntry,
  hasInterestEntry,
  isValidInterestEmail,
  normalizeInterestEmail,
  parseInterestKind,
  type InterestKind,
} from "@/lib/event-interest";
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from "@/lib/rate-limit";
import { NextRequest, NextResponse } from "next/server";

function canAcceptInterest(
  kind: InterestKind,
  event: { status: string; cfpOpen: boolean }
): { ok: true } | { ok: false; error: string; status: number } {
  if (event.status === "CANCELLED" || event.status === "COMPLETED") {
    return {
      ok: false,
      error: "This event is no longer accepting interest signups",
      status: 400,
    };
  }

  if (kind === "cfp_interest") {
    if (event.cfpOpen) {
      return {
        ok: false,
        error: "CFP is already open — submit a proposal instead",
        status: 400,
      };
    }
    return { ok: true };
  }

  // Save-the-date / early access: coming-soon or published future events.
  if (event.status !== "COMING_SOON" && event.status !== "PUBLISHED") {
    return {
      ok: false,
      error: "Event is not accepting save-the-date signups right now",
      status: 400,
    };
  }
  return { ok: true };
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ eventSlug: string }> }
) {
  try {
    const ip = clientIpFromRequest(request);
    const rl = await checkRateLimitPreset("public:notify", ip, "publicBurst");
    if (!rl.allowed) {
      return rateLimitResponse(rl);
    }

    const { eventSlug } = await params;
    const body = await request.json();
    const { email, website } = body;
    const kind = parseInterestKind(body.kind);

    // Honeypot — a hidden field bots fill in but humans never see.
    if (typeof website === "string" && website.length > 0) {
      // Pretend success so bots don't learn the honeypot rejected them.
      return NextResponse.json({ success: true });
    }

    // #963 item 4 / #965 finding 3: additive bot classification, checked
    // before any DB read/write.
    const bot = await assertNotBot();
    if (!bot.ok) {
      return NextResponse.json({ error: bot.error }, { status: 403 });
    }

    if (!email || typeof email !== "string") {
      return NextResponse.json(
        { error: "Valid email address is required" },
        { status: 400 }
      );
    }

    if (!isValidInterestEmail(email)) {
      return NextResponse.json(
        { error: "Invalid email format" },
        { status: 400 }
      );
    }

    const normalizedEmail = normalizeInterestEmail(email);

    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: {
        id: true,
        earlyAccessEmails: true,
        status: true,
        cfpOpen: true,
      },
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

    const eligibility = canAcceptInterest(kind, event);
    if (!eligibility.ok) {
      return NextResponse.json(
        { error: eligibility.error },
        { status: eligibility.status }
      );
    }

    if (hasInterestEntry(event.earlyAccessEmails, kind, normalizedEmail)) {
      return NextResponse.json({
        success: true,
        message:
          kind === "cfp_interest"
            ? "You're already on the speaker interest list!"
            : "You're already on the list!",
        alreadyRegistered: true,
        kind,
      });
    }

    const entry = encodeInterestEntry(kind, normalizedEmail);

    await prisma.event.update({
      where: { id: event.id },
      data: {
        earlyAccessEmails: {
          push: entry,
        },
      },
    });

    return NextResponse.json({
      success: true,
      message:
        kind === "cfp_interest"
          ? "We'll email you when the call for speakers opens."
          : "You've been added to the notification list!",
      alreadyRegistered: false,
      kind,
    });
  } catch {
    return NextResponse.json(
      { error: "Something went wrong" },
      { status: 500 }
    );
  }
}
