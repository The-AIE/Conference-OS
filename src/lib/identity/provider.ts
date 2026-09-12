/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";
import { isProductionAuthEnvironment } from "@/lib/clerk-production-keys";
import { clerkIdentityProvider } from "@/lib/identity/clerk";
import type { IdentityProvider } from "@/lib/identity/types";

let testProvider: IdentityProvider | null = null;

/** The provider product code should use for the current request. */
export function getIdentityProvider(): IdentityProvider {
  return testProvider ?? clerkIdentityProvider;
}

export function isIdentityProviderConfigured(): boolean {
  return getIdentityProvider().isConfigured();
}

/**
 * Ids of the accounts on which this exact address is verified, through the
 * current provider so unit tests can override it (#2001 PR 2). Throws on
 * provider errors; callers fail closed.
 */
export function findUserIdsWithVerifiedEmail(email: string): Promise<string[]> {
  return getIdentityProvider().findUserIdsWithVerifiedEmail(email);
}

export function isIdentityProviderOverrideAllowed(
  env: Record<string, string | undefined>
): boolean {
  return (
    env.NODE_ENV === "test" &&
    env.VITEST === "true" &&
    !env.VERCEL &&
    !isProductionAuthEnvironment(env)
  );
}

/**
 * Unit-test seam for plain actors. It is intentionally impossible to enable
 * in development previews or production: browser/E2E persona testing uses the
 * signed, admin-bound Test Mode from issue #742 instead.
 */
export function setIdentityProviderForTests(
  provider: IdentityProvider | null
): void {
  if (!isIdentityProviderOverrideAllowed(process.env)) {
    throw new Error("Identity provider overrides are allowed only in unit tests.");
  }
  testProvider = provider;
}
