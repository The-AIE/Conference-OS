/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Server-side Clerk session fixture for spec/integration tests.
 *
 * Authz under test stays real (`requireAdmin` / `requireAdminOrDemoEvent`).
 * Sessions are installed through `setIdentityProviderForTests` — the
 * Vitest-only identity seam — so the Clerk SDK's request-memoized
 * `currentUser()` is not required. Product authorization code still runs.
 *
 * Client `useUser` tests should keep using `clerk-use-user.ts`.
 */

import type {
  IdentityActor,
  IdentityProvider,
} from "@/lib/identity/types";

export type ClerkServerSession = {
  userId: string;
  role: string;
  email?: string;
  emailVerified?: boolean;
  firstName?: string;
  lastName?: string;
};

type ClerkEmailLike = {
  id: string;
  emailAddress: string;
  verification: { status: string };
};

export type ClerkServerUser = {
  id: string;
  primaryEmailAddressId: string;
  emailAddresses: ClerkEmailLike[];
  firstName: string;
  lastName: string;
  imageUrl: string | null;
  publicMetadata: { role: string };
};

export function buildClerkServerUser(
  session: ClerkServerSession
): ClerkServerUser {
  return {
    id: session.userId,
    primaryEmailAddressId: "email_primary",
    emailAddresses: [
      {
        id: "email_primary",
        emailAddress: session.email ?? `${session.role}@example.com`,
        verification: {
          status: session.emailVerified === false ? "unverified" : "verified",
        },
      },
    ],
    firstName: session.firstName ?? "Test",
    lastName: session.lastName ?? "User",
    imageUrl: null,
    publicMetadata: { role: session.role },
  };
}

export function clerkActorFromSession(
  session: ClerkServerSession
): IdentityActor {
  const user = buildClerkServerUser(session);
  const verifiedPrimary =
    user.emailAddresses[0]?.verification.status === "verified"
      ? user.emailAddresses[0].emailAddress
      : undefined;
  return {
    id: user.id,
    email: verifiedPrimary,
    verifiedEmails: verifiedPrimary
      ? [verifiedPrimary.trim().toLowerCase()]
      : [],
    firstName: user.firstName,
    lastName: user.lastName,
    imageUrl: user.imageUrl,
    role: user.publicMetadata.role,
  };
}

export function clerkSessionProvider(
  session: ClerkServerSession | null
): IdentityProvider {
  const actor = session ? clerkActorFromSession(session) : null;
  const subject = session?.userId ?? null;
  return {
    name: "clerk-session-fixture",
    isConfigured: () => true,
    resolveActor: async () =>
      subject
        ? { status: "ok", subject, actor }
        : { status: "unauthenticated" },
    getSubject: async () => subject,
    getActor: async () => actor,
    findUserIdsWithVerifiedEmail: async (email) =>
      actor?.verifiedEmails.includes(email.trim().toLowerCase())
        ? [actor.id]
        : [],
  };
}

/**
 * Present a signed-in Clerk actor to real server guards. Must be called
 * after the modules under test are imported so it mutates the same
 * identity-provider instance they closed over.
 */
export async function actAsClerkSession(
  session: ClerkServerSession | null
): Promise<void> {
  const { setIdentityProviderForTests } = await import(
    "@/lib/identity/provider"
  );
  setIdentityProviderForTests(
    session ? clerkSessionProvider(session) : null
  );
}

/** Non-placeholder keys so leftover Clerk-config checks stay true. */
export function installClerkServerEnv(): () => void {
  const previousSecret = process.env.CLERK_SECRET_KEY;
  const previousPublishable = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  process.env.CLERK_SECRET_KEY = "sk_test_live_configured_key";
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_live_configured_key";
  return () => {
    if (previousSecret === undefined) delete process.env.CLERK_SECRET_KEY;
    else process.env.CLERK_SECRET_KEY = previousSecret;
    if (previousPublishable === undefined) {
      delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    } else {
      process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = previousPublishable;
    }
  };
}
