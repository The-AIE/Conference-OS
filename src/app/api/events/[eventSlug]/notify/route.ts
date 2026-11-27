/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from "zod";
import { isNextControlFlowError, parseBody } from "@/lib/api-validation";
import { assertNotBot } from "@/lib/bot-protection";
import { prisma } from "@/lib/db";
import { checkDemoEventBySlug } from "@/lib/demo-mode-guard";
import { errorResponse, errorResponseFromUnknown } from "@/lib/errors";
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
import { acceptsSaveTheDateSignups } from "@/lib/save-the-date-availability";
import type { EventStatus } from "@prisma/client";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

const notifyBodySchema = z
  .object({
    email: z.unknown().optional(),
    website: z.unknown().optional(),
    kind: z.unknown().optional(),
  })
  .passthrough();

function canAcceptInterest(
  kind: InterestKind,
  event: { status: EventStatus; cfpOpen: boolean }
): { ok: true } | { ok: false; error: string } {
  if (event.status === "CANCELLED" || event.status === "COMPLETED") {
    return {
      ok: false,
      error: "This event is no longer accepting interest signups",
    };
  }

  if (kind === "cfp_interest") {
    if (event.cfpOpen) {
      return {
        ok: false,
        error: "CFP is already open — submit a proposal instead",
      };
    }
    return { ok: true };
  }

  // Save-the-date / early access. Same predicate as the public link and form.
  if (!acceptsSaveTheDateSignups(event.status)) {
    return {
      ok: false,
      error: "Event is not accepting save-the-date signups right now",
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
    const body = await parseBody(notifyBodySchema, request);
    if (body instanceof Response) return body;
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
      return errorResponse("ERR_AUTH_002", { message: bot.error });
    }

    if (!email || typeof email !== "string") {
      return errorResponse("ERR_API_001", {
        message: "Valid email address is required",
      });
    }

    if (!isValidInterestEmail(email)) {
      return errorResponse("ERR_API_001", { message: "Invalid email format" });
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
      return errorResponse("ERR_API_002", { message: "Event not found" });
    }

    // Demo Mode: reject all mutations against demo-enabled events.
    const demoCheck = await checkDemoEventBySlug(eventSlug);
    if (demoCheck.rejected) {
      return errorResponse("ERR_AUTH_002", { message: demoCheck.message });
    }

    const eligibility = canAcceptInterest(kind, event);
    if (!eligibility.ok) {
      return errorResponse("ERR_API_006", {
        message: eligibility.error,
      });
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
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err, "ERR_API_004", {
      message: "Something went wrong",
    });
  }
}
