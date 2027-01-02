/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "server-only";
import { assertClerkProductionKeys } from "@/lib/clerk-production-keys";
import {
  IdentityAccountMissingError,
  type IdentityActor,
  type IdentityProvider,
  type IdentityResolution,
} from "@/lib/identity/types";
import {
  normalizeEmailAddress,
  normalizeVerifiedEmails,
} from "@/lib/identity/verified-emails";
import { captureException } from "@/lib/sentry/capture";

// Reject Clerk development keys in production while allowing local, preview, and staging use. See
// docs/runbooks/issue-120-clerk-production-keys.md.
assertClerkProductionKeys();

type ClerkEmailLike = {
  id: string;
  emailAddress: string;
  verification?: { status?: string | null } | null;
};

export type ClerkUserLike = {
  id: string;
  primaryEmailAddressId?: string | null;
  emailAddresses?: ClerkEmailLike[];
  firstName?: string | null;
  lastName?: string | null;
  imageUrl?: string | null;
  publicMetadata?: unknown;
};

/** Pure configuration check shared by the adapter and compatibility export. */
function isClerkIdentityConfigured(
  env: Record<string, string | undefined> = process.env
): boolean {
  return Boolean(
    env.CLERK_SECRET_KEY &&
      env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY &&
      !env.CLERK_SECRET_KEY.includes("placeholder") &&
      !env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.includes("placeholder")
  );
}

/** Map the provider SDK object to the stable ConferenceOS actor contract. */
export function mapClerkUserToActor(user: ClerkUserLike): IdentityActor {
  const primaryEmail = (user.emailAddresses ?? []).find(
    (emailAddress) => emailAddress.id === user.primaryEmailAddressId
  );
  const verifiedPrimaryEmail =
    primaryEmail?.verification?.status === "verified"
      ? primaryEmail.emailAddress
      : undefined;
  // Collect all verified Clerk addresses with the primary address first. Drop unverified addresses so
  // downstream record linking cannot treat them as ownership proof.
  const verifiedEmails = normalizeVerifiedEmails([
    verifiedPrimaryEmail,
    ...(user.emailAddresses ?? [])
      .filter(
        (emailAddress) => emailAddress.verification?.status === "verified"
      )
      .map((emailAddress) => emailAddress.emailAddress),
  ]);
  const rawRole = (user.publicMetadata as { role?: unknown } | null)?.role;
  const role =
    typeof rawRole === "string" && rawRole.length > 0
      ? rawRole
      : "attendee";

  return {
    id: user.id,
    email: verifiedPrimaryEmail,
    verifiedEmails,
    firstName: user.firstName ?? null,
    lastName: user.lastName ?? null,
    imageUrl: user.imageUrl ?? null,
    role,
  };
}

const CLERK_ATTEMPT_TIMEOUT_MS = 900;
const CLERK_RETRY_BACKOFF_MS = 150;

class ClerkAttemptTimeoutError extends Error {
  constructor() {
    super("Clerk API attempt exceeded its timeout budget");
    this.name = "ClerkAttemptTimeoutError";
  }
}

class ClerkIdentityUnknownError extends Error {
  constructor() {
    super("Clerk identity subject could not be resolved");
    this.name = "ClerkIdentityUnknownError";
  }
}

/**
 * Report identity failures with stage labels and no secret extras. captureException must not throw
 * into identity resolution.
 */
function reportClerkIdentityFailure(error: unknown, stage: string): void {
  void captureException(error, {
    scope: "identity",
    provider: "clerk",
    stage,
  });
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer!: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ClerkAttemptTimeoutError()), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Retry identity through list-by-id on the second attempt. Repeating currentUser() could replay
 * Next.js request memoization's cached rejection.
 */
async function resolveClerkIdentity(fresh = false): Promise<IdentityResolution> {
  if (!isClerkIdentityConfigured()) return { status: "unconfigured" };

  const { auth, currentUser } = await import("@clerk/nextjs/server");
  let userId: string | null;
  try {
    ({ userId } = await auth());
  } catch (error) {
    reportClerkIdentityFailure(error, "resolveActor.auth");
    return { status: "transient_error" };
  }
  if (!userId) return { status: "unauthenticated" };

  if (fresh) {
    // currentUser() is request-memoized. Use the direct provider lookup;
    // if it fails, never fall back to the earlier cached profile.
    try {
      const { clerkClient } = await import("@clerk/nextjs/server");
      const client = await clerkClient();
      const user = await withTimeout(client.users.getUser(userId), CLERK_ATTEMPT_TIMEOUT_MS);
      if (!user || user.id !== userId) return { status: "transient_error" };
      return { status: "ok", subject: userId, actor: mapClerkUserToActor(user) };
    } catch (error) {
      reportClerkIdentityFailure(error, "resolveFreshActor.profile");
      return { status: "transient_error" };
    }
  }

  try {
    const user = await withTimeout(currentUser(), CLERK_ATTEMPT_TIMEOUT_MS);
    return {
      status: "ok",
      subject: userId,
      actor: user ? mapClerkUserToActor(user) : null,
    };
  } catch {
    // Fall through to a genuinely different Clerk endpoint.
  }

  await new Promise((resolve) => setTimeout(resolve, CLERK_RETRY_BACKOFF_MS));

  try {
    const { clerkClient } = await import("@clerk/nextjs/server");
    const client = await clerkClient();
    const { data } = await withTimeout(
      client.users.getUserList({ userId: [userId], limit: 1 }),
      CLERK_ATTEMPT_TIMEOUT_MS
    );
    const user = data[0] ?? null;
    return {
      status: "ok",
      subject: userId,
      actor: user ? mapClerkUserToActor(user) : null,
    };
  } catch (error) {
    reportClerkIdentityFailure(error, "resolveActor.profile");
    return { status: "transient_error" };
  }
}

/** Bound each page of the verified-email account lookup. */
export const VERIFIED_EMAIL_LOOKUP_PAGE_SIZE = 100;
/** Pages read before the lookup stops and fails closed instead of guessing. */
export const VERIFIED_EMAIL_LOOKUP_MAX_PAGES = 5;

/**
 * Return unique user IDs in input order only when the exact normalized address appears among
 * verified actor emails. Unverified copies or a different verified address do not prove ownership.
 */
export function selectUserIdsWithVerifiedEmail(
  users: readonly ClerkUserLike[],
  email: string
): string[] {
  const normalized = normalizeEmailAddress(email);
  if (!normalized) return [];
  const owners = users
    .filter((user) =>
      mapClerkUserToActor(user).verifiedEmails.includes(normalized)
    )
    .map((user) => user.id);
  return [...new Set(owners)];
}

/**
 * Use Clerk's email filter only to narrow candidates, then verify exact ownership locally across
 * every page. Fail closed on provider errors, missing configuration, or a full last permitted page
 * that could hide more matches.
 */
export async function findUserIdsWithVerifiedEmail(
  email: string
): Promise<string[]> {
  const normalized = normalizeEmailAddress(email);
  if (!normalized) return [];
  if (!isClerkIdentityConfigured()) {
    throw new Error("Clerk is not configured; email ownership can't be checked");
  }
  const { clerkClient } = await import("@clerk/nextjs/server");
  const client = await clerkClient();
  const users: ClerkUserLike[] = [];
  for (let page = 0; page < VERIFIED_EMAIL_LOOKUP_MAX_PAGES; page += 1) {
    const { data } = await client.users.getUserList({
      emailAddress: [normalized],
      limit: VERIFIED_EMAIL_LOOKUP_PAGE_SIZE,
      offset: page * VERIFIED_EMAIL_LOOKUP_PAGE_SIZE,
    });
    users.push(...data);
    if (data.length < VERIFIED_EMAIL_LOOKUP_PAGE_SIZE) {
      return selectUserIdsWithVerifiedEmail(users, normalized);
    }
  }
  throw new Error("Too many Clerk users match that email to check them all");
}

export async function findVerifiedEmailsForUser(userId: string): Promise<string[]> {
  if (!userId.trim() || !isClerkIdentityConfigured()) throw new Error("Verified account addresses unavailable");
  const { clerkClient } = await import("@clerk/nextjs/server");
  const client = await clerkClient();
  const { data, totalCount } = await client.users.getUserList({ userId: [userId], limit: 1 });
  // A missing user is distinct from a failed lookup and from a present
  // account with no verified addresses. Both failure cases still throw.
  if (Array.isArray(data) && data.length === 0 && totalCount === 0) throw new IdentityAccountMissingError();
  if (!Array.isArray(data) || data.length !== 1 || totalCount !== 1 || data[0]?.id !== userId ||
      !Array.isArray(data[0].emailAddresses) ||
      data[0].emailAddresses.some(address => !normalizeEmailAddress(address?.emailAddress))) {
    throw new Error("Verified account addresses unavailable");
  }
  return mapClerkUserToActor(data[0]).verifiedEmails;
}

export const clerkIdentityProvider: IdentityProvider = {
  name: "clerk",
  isConfigured: () => isClerkIdentityConfigured(),
  resolveActor: () => resolveClerkIdentity(),
  resolveFreshActor: () => resolveClerkIdentity(true),
  async resolveRequestActor(request) {
    if (!isClerkIdentityConfigured()) return { status: "unconfigured" };
    try {
      const { clerkClient } = await import("@clerk/nextjs/server");
      const client = await clerkClient();
      const state = await client.authenticateRequest(request);
      const subject = state.toAuth()?.userId;
      if (!subject) return { status: "unauthenticated" };
      const actor = mapClerkUserToActor(await client.users.getUser(subject));
      return { status: "ok", subject, actor };
    } catch {
      return { status: "transient_error" };
    }
  },
  findUserIdsWithVerifiedEmail,
  findVerifiedEmailsForUser,
  async getSubject() {
    if (!isClerkIdentityConfigured()) return null;
    const { auth } = await import("@clerk/nextjs/server");
    try {
      const { userId } = await auth();
      return userId ?? null;
    } catch (error) {
      reportClerkIdentityFailure(error, "getSubject.auth");
      throw new ClerkIdentityUnknownError();
    }
  },
  async getActor() {
    const resolution = await resolveClerkIdentity();
    return resolution.status === "ok" &&
      resolution.actor?.id === resolution.subject
      ? resolution.actor
      : null;
  },
};
