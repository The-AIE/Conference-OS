/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
 * Resolve accounts that verified the exact email through the configured provider. Propagate
 * provider errors so callers fail closed, while allowing isolated unit-test substitution.
 */
export function findUserIdsWithVerifiedEmail(email: string): Promise<string[]> {
  return getIdentityProvider().findUserIdsWithVerifiedEmail(email);
}

export function findVerifiedEmailsForUser(userId: string): Promise<string[]> {
  const provider = getIdentityProvider();
  if (!provider.findVerifiedEmailsForUser) throw new Error("Verified account addresses unavailable");
  return provider.findVerifiedEmailsForUser(userId);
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
 * Allow plain-actor provider overrides only in unit tests. Browser and E2E testing must use signed,
 * administrator-bound Test Mode instead of enabling this seam in previews or production.
 */
export function setIdentityProviderForTests(
  provider: IdentityProvider | null
): void {
  if (!isIdentityProviderOverrideAllowed(process.env)) {
    throw new Error("Identity provider overrides are allowed only in unit tests.");
  }
  testProvider = provider;
}
