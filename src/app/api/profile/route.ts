/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { isClerkConfigured, getCurrentUser } from "@/lib/auth";
import { tryAwardEligibleBadges } from "@/lib/badges";
import {
  isProfileCompleteEnough,
  tryAwardKarma,
} from "@/lib/karma";
import { parseProfileInput } from "@/lib/profile-validation";
import { resolveAvatarUrl } from "@/lib/person-avatar";
import { isNextControlFlowError, parseBody } from "@/lib/api-validation";
import { errorResponse, errorResponseFromUnknown } from "@/lib/errors";

// Route Handler auth gate, matching requireAdminApi's fail-closed shape in
// src/lib/auth.ts (503 unconfigured, 401 unauthenticated) but without a role
// check — any signed-in user may read/edit their own profile. Reads the
// Clerk basics off getCurrentUser() (currentUser().publicMetadata under the
// hood — never sessionClaims.metadata, see src/lib/auth.ts).
type ProfileUser = NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>;

async function requireProfileUser(): Promise<
  { error: NextResponse; user: null } | { error: null; user: ProfileUser }
> {
  if (!isClerkConfigured) {
    return {
      error: errorResponse("ERR_AUTH_003"),
      user: null,
    };
  }
  const user = await getCurrentUser();
  if (!user) {
    return {
      error: errorResponse("ERR_AUTH_001"),
      user: null,
    };
  }
  return { error: null, user };
}

function displayName(user: { firstName: string | null; lastName: string | null }): string | null {
  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  return name || null;
}

// GET returns the UserProfile row merged with Clerk basics, upserting a
// blank row on first read so the client always gets a stable shape.
export async function GET() {
  try {
    const gate = await requireProfileUser();
    if (gate.error) return gate.error;
    const { user } = gate;

    const profile = await prisma.userProfile.upsert({
      where: { clerkUserId: user.id },
      update: {},
      create: { clerkUserId: user.id },
    });

    return NextResponse.json({
      ...profile,
      name: displayName(user),
      email: user.email ?? null,
      imageUrl: resolveAvatarUrl(profile.avatarUrl, user.imageUrl),
      oauthImageUrl: user.imageUrl ?? null,
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}

// PUT validates the editable fields and upserts them onto the caller's own
// UserProfile row. Never accepts a clerkUserId from the body — it's always
// the authenticated user's own id.
export async function PUT(req: NextRequest) {
  try {
    const gate = await requireProfileUser();
    if (gate.error) return gate.error;
    const { user } = gate;

    const body = await parseBody(z.unknown(), req);
    if (body instanceof Response) return body;

    const parsed = parseProfileInput(body);
    if (!parsed.success) {
      return errorResponse("ERR_API_001", { message: parsed.error });
    }

    const profile = await prisma.userProfile.upsert({
      where: { clerkUserId: user.id },
      update: parsed.data,
      create: { clerkUserId: user.id, ...parsed.data },
    });

    // Best-effort karma (#54): one-time profile_complete when the profile
    // looks complete enough, and one-time profile_photo once an avatar is
    // set. Never blocks the save. Then evaluate badges.
    if (isProfileCompleteEnough(profile)) {
      await tryAwardKarma(user.id, "profile_complete", {
        metadata: { source: "profile_put" },
      });
    }
    if (profile.avatarUrl?.trim()) {
      await tryAwardKarma(user.id, "profile_photo", {
        metadata: { source: "profile_put" },
      });
    }
    await tryAwardEligibleBadges(user.id, {
      roles: user.role ? [user.role] : [],
    });

    return NextResponse.json({
      ...profile,
      name: displayName(user),
      email: user.email ?? null,
      imageUrl: resolveAvatarUrl(profile.avatarUrl, user.imageUrl),
      oauthImageUrl: user.imageUrl ?? null,
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
