/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Shared HMAC signing-secret resolution (#852).
 *
 * Walk env keys in order; use a public dev-only fallback outside production
 * auth environments; fail closed in production when nothing is set.
 *
 * Production detection matches Clerk / secrets guards:
 *   VERCEL_ENV === "production" || NEXT_PUBLIC_APP_ENV === "production"
 * NODE_ENV alone is not enough (local `next build` / CI set it).
 *
 * Never log or include secret values in errors.
 */

import { isProductionAuthEnvironment } from "@/lib/clerk-production-keys";

/** Env bag for pure resolution — accepts process.env or a test fixture. */
export type SigningSecretEnv = Readonly<Record<string, string | undefined>>;

/**
 * Resolve an HMAC signing secret from an ordered list of env keys.
 *
 * @param envKeys - Preferred env var names, first match wins (trimmed, non-empty).
 * @param devFallback - Public literal for local/dev only; never used in prod auth env.
 * @param env - Env bag (defaults to process.env).
 * @returns The resolved secret string.
 * @throws When no key is set and `isProductionAuthEnvironment(env)` is true.
 */
export function resolveSigningSecret(
  envKeys: string[],
  devFallback: string,
  env: SigningSecretEnv = process.env,
): string {
  for (const key of envKeys) {
    const value = env[key]?.trim();
    if (value) return value;
  }

  if (isProductionAuthEnvironment(env)) {
    const primary = envKeys[0] ?? "(none)";
    const fallbacks = envKeys.slice(1);
    const fallbackNote =
      fallbacks.length > 0
        ? ` (also checked: ${fallbacks.join(", ")})`
        : "";
    // Do not include secret values or the devFallback string content as "set"
    // secrets — only env key *names* so operators know what to configure.
    throw new Error(
      `Missing required HMAC signing secret: ${primary}${fallbackNote}. ` +
        `Set one of these env vars in production; public dev fallbacks must not be used.`,
    );
  }

  return devFallback;
}
