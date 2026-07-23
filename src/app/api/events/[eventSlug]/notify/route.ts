/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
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
import { NextRequest, NextResponse } from "next/server";

// In-memory rate limit: 20 requests/min/IP. Resets on redeploy — fine for
// this endpoint's threat model (form spam / list pollution), not a durable
// rate limiter. Matches the pattern in src/app/api/subscribe/route.ts and
// validate-discount.
const hits = new Map<string, { count: number; resetAt: number }>();
const WINDOW_MS = 60_000;
const LIMIT = 20;

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const entry = hits.get(ip);
  if (!entry || now > entry.resetAt) {
    hits.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return false;
  }
  entry.count += 1;
  return entry.count > LIMIT;
}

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
    const ip =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "unknown";
    if (isRateLimited(ip)) {
      return NextResponse.json(
        { error: "Too many requests. Try again in a minute." },
        { status: 429 }
      );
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
