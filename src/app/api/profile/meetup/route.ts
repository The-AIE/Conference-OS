/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, isClerkConfigured } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import {
  readMeetupLinkForUser,
  toMeetupLinkPublicView,
  updateUserMeetupLink,
} from "@/lib/meetup-member-link";
import { isMeetupProConfigured } from "@/lib/meetup";

async function requireProfileUser() {
  if (!isClerkConfigured) {
    return { error: errorResponse("ERR_AUTH_003"), user: null as null };
  }
  const user = await getCurrentUser();
  if (!user) {
    return { error: errorResponse("ERR_AUTH_001"), user: null as null };
  }
  return { error: null, user };
}

/** GET — current user's Meetup link state (consent-aware public view). */
export async function GET() {
  const gate = await requireProfileUser();
  if (gate.error) return gate.error;
  const { user } = gate;

  const state = await readMeetupLinkForUser(user.id);
  const view = toMeetupLinkPublicView(state, isMeetupProConfigured());
  return NextResponse.json({ meetup: view });
}

/**
 * PUT — save consent + optional Meetup profile URL, then verify membership
 * and import attendance when Pro GraphQL is configured.
 *
 * Body: { displayConsent: boolean, profileUrl?: string | null }
 */
export async function PUT(req: NextRequest) {
  const gate = await requireProfileUser();
  if (gate.error) return gate.error;
  const { user } = gate;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return errorResponse("ERR_API_003");
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return errorResponse("ERR_API_001", { message: "Invalid Meetup link payload" });
  }

  const rec = body as Record<string, unknown>;
  if (typeof rec.displayConsent !== "boolean") {
    return errorResponse("ERR_API_001", {
      message: "displayConsent (boolean) is required",
    });
  }

  let profileUrl: string | null | undefined;
  if (rec.profileUrl === undefined) {
    profileUrl = undefined;
  } else if (rec.profileUrl === null || rec.profileUrl === "") {
    profileUrl = null;
  } else if (typeof rec.profileUrl === "string") {
    profileUrl = rec.profileUrl;
  } else {
    return errorResponse("ERR_API_001", { message: "profileUrl must be a string" });
  }

  try {
    const { view } = await updateUserMeetupLink(
      user.id,
      {
        displayConsent: rec.displayConsent,
        profileUrl,
      },
      { email: user.email ?? null }
    );
    return NextResponse.json({ meetup: view });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to update Meetup link";
    // Validation (bad URL) vs server error
    if (/Meetup profile URL/i.test(message)) {
      return errorResponse("ERR_API_001", { message });
    }
    console.error("Meetup link update failed", err);
    return NextResponse.json(
      { error: "Failed to update Meetup link" },
      { status: 502 }
    );
  }
}
