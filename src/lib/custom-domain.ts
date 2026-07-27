/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Node-only custom domain verification (#3).
 * Edge-safe helpers live in `custom-domain-core.ts` for middleware.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { resolveTxt } from "node:dns/promises";
import {
  CUSTOM_DOMAIN_TXT_VALUE_PREFIX,
  customDomainChallengeHostname,
  normalizeCustomDomain,
} from "@/lib/custom-domain-core";
import { resolveSigningSecret } from "@/lib/hmac-signing-secret";

export {
  CUSTOM_DOMAIN_CHALLENGE_PREFIX,
  CUSTOM_DOMAIN_TXT_VALUE_PREFIX,
  customDomainChallengeHostname,
  eventPublicOrigin,
  isPlatformHost,
  mapCustomDomainPath,
  normalizeCustomDomain,
  normalizeHostHeader,
} from "@/lib/custom-domain-core";

function verificationSecret(env: NodeJS.ProcessEnv = process.env): string {
  return resolveSigningSecret(
    [
      "CUSTOM_DOMAIN_VERIFY_SECRET",
      "CLERK_SECRET_KEY",
      "NEXTAUTH_SECRET",
    ],
    "conferenceos-custom-domain-dev-only",
    env,
  );
}

/**
 * Deterministic verification token for an event+domain pair.
 * Safe to show in the organizer UI; ownership is proven via DNS, not secrecy alone.
 */
export function buildCustomDomainVerificationToken(
  eventId: string,
  domain: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const normalized = normalizeCustomDomain(domain);
  if (!normalized) {
    throw new Error("Invalid domain for verification token");
  }
  return createHmac("sha256", verificationSecret(env))
    .update(`custom-domain|${eventId}|${normalized}`)
    .digest("base64url")
    .slice(0, 32);
}

export function customDomainTxtRecordValue(
  eventId: string,
  domain: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return `${CUSTOM_DOMAIN_TXT_VALUE_PREFIX}${buildCustomDomainVerificationToken(eventId, domain, env)}`;
}

function safeEqualString(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Check DNS TXT at `_conferenceos-challenge.<domain>` for the expected value.
 * Returns true only when the expected token is present (exact match on a TXT string).
 */
export async function verifyCustomDomainDns(
  eventId: string,
  domain: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const normalized = normalizeCustomDomain(domain);
  if (!normalized) {
    return { ok: false, reason: "Invalid domain" };
  }

  const expected = customDomainTxtRecordValue(eventId, normalized, env);
  const name = customDomainChallengeHostname(normalized);

  let records: string[][];
  try {
    records = await resolveTxt(name);
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err
        ? String((err as { code?: string }).code)
        : "UNKNOWN";
    return {
      ok: false,
      reason:
        code === "ENOTFOUND" || code === "ENODATA"
          ? `No TXT record found at ${name}`
          : `DNS lookup failed for ${name} (${code})`,
    };
  }

  const flattened = records.map((chunks) => chunks.join("").trim());
  const match = flattened.some((value) => safeEqualString(value, expected));
  if (!match) {
    return {
      ok: false,
      reason: `TXT at ${name} does not match the expected verification value`,
    };
  }
  return { ok: true };
}
