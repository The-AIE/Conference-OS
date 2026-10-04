/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";
import { assertClerkProductionKeys } from "@/lib/clerk-production-keys";
import type {
  IdentityActor,
  IdentityProvider,
  IdentityResolution,
} from "@/lib/identity/types";
import {
  normalizeEmailAddress,
  normalizeVerifiedEmails,
} from "@/lib/identity/verified-emails";
import { captureException } from "@/lib/sentry/capture";

// Production hard-assert: refuse Clerk development keys (issue #120).
// No-op for local/preview/staging. See docs/runbooks/issue-120-clerk-production-keys.md.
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
  // #2001: every address Clerk has verified, primary first. Unverified
  // addresses are dropped here so no caller can link records through them.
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
 * Observable, non-secret report of an identity-resolution failure (#1964).
 * `captureException` never throws; extras are stage labels only.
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
 * Resolve Clerk identity with the dedup-safe retry introduced by #920.
 * Attempt two uses the list-by-id endpoint because repeating currentUser()
 * can replay Next.js request memoization's cached rejection for attempt one.
 */
async function resolveClerkIdentity(): Promise<IdentityResolution> {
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

/** Clerk list page size for the verified-email account lookup (#2001 PR 2). */
export const VERIFIED_EMAIL_LOOKUP_PAGE_SIZE = 100;
/** Pages read before the lookup stops and fails closed instead of guessing. */
export const VERIFIED_EMAIL_LOOKUP_MAX_PAGES = 5;

/**
 * Ids of the users on whom `email` is VERIFIED (#2001 PR 2). A user qualifies
 * only when the normalized address is one of the verified emails the actor
 * mapping keeps (mapClerkUserToActor): an unverified copy of the address, or a
 * different verified address, never counts. Unique ids, in input order.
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
 * Ask Clerk which accounts have verified this exact address (#2001 PR 2).
 * Clerk's `emailAddress` filter only narrows the list;
 * selectUserIdsWithVerifiedEmail decides. Every page is read; when even the
 * last allowed page is full the list may be incomplete, so this throws rather
 * than choose from part of it. Clerk errors and an unconfigured Clerk throw
 * too, so callers fail closed.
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

export const clerkIdentityProvider: IdentityProvider = {
  name: "clerk",
  isConfigured: () => isClerkIdentityConfigured(),
  resolveActor: resolveClerkIdentity,
  findUserIdsWithVerifiedEmail,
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
