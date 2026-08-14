/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createLogger } from "@/lib/logger";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser, isClerkConfigured } from "@/lib/auth";
import { errorResponse, errorResponseFromUnknown } from "@/lib/errors";
import {
  readMeetupLinkForUser,
  toMeetupLinkPublicView,
  updateUserMeetupLink,
} from "@/lib/meetup-member-link";
import { isMeetupProConfigured } from "@/lib/meetup";
import { isNextControlFlowError, parseBody } from "@/lib/api-validation";

const meetupPutSchema = z.unknown().superRefine((body, ctx) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    ctx.addIssue({ code: "custom", message: "Invalid Meetup link payload" });
    return;
  }
  const rec = body as Record<string, unknown>;
  if (typeof rec.displayConsent !== "boolean") {
    ctx.addIssue({
      code: "custom",
      path: ["displayConsent"],
      message: "displayConsent (boolean) is required",
    });
    return;
  }
  if (
    rec.profileUrl !== undefined &&
    rec.profileUrl !== null &&
    rec.profileUrl !== "" &&
    typeof rec.profileUrl !== "string"
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["profileUrl"],
      message: "profileUrl must be a string",
    });
  }
}).transform((body) => {
  const rec = body as Record<string, unknown>;
  let profileUrl: string | null | undefined;
  if (rec.profileUrl === undefined) {
    profileUrl = undefined;
  } else if (rec.profileUrl === null || rec.profileUrl === "") {
    profileUrl = null;
  } else {
    profileUrl = rec.profileUrl as string;
  }
  return {
    displayConsent: rec.displayConsent as boolean,
    profileUrl,
  };
});

const log = createLogger("profile-meetup-route");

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
  try {
    const gate = await requireProfileUser();
    if (gate.error) return gate.error;
    const { user } = gate;

    const state = await readMeetupLinkForUser(user.id);
    const view = toMeetupLinkPublicView(state, isMeetupProConfigured());
    return NextResponse.json({ meetup: view });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}

/**
 * PUT — save consent + optional Meetup profile URL, then verify membership
 * and import attendance when Pro GraphQL is configured.
 *
 * Body: { displayConsent: boolean, profileUrl?: string | null }
 */
export async function PUT(req: NextRequest) {
  try {
    const gate = await requireProfileUser();
    if (gate.error) return gate.error;
    const { user } = gate;

    const parsed = await parseBody(meetupPutSchema, req);
    if (parsed instanceof Response) return parsed;

    try {
      const { view } = await updateUserMeetupLink(
        user.id,
        {
          displayConsent: parsed.displayConsent,
          profileUrl: parsed.profileUrl,
        },
        { email: user.email ?? null }
      );
      return NextResponse.json({ meetup: view });
    } catch (err) {
      if (isNextControlFlowError(err)) throw err;
      const message =
        err instanceof Error ? err.message : "Failed to update Meetup link";
      // Validation (bad URL) vs server error
      if (/Meetup profile URL/i.test(message)) {
        return errorResponse("ERR_API_001", { message });
      }
      log.error("Meetup link update failed", err);
      return errorResponse("ERR_INT_002", {
        message: "Failed to update Meetup link",
      });
    }
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
