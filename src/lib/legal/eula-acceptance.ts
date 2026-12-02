/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { trustedClientAddress } from '@/lib/client-address';

import { headers } from "next/headers";
import { prisma } from "@/lib/db";
import { EULA_VERSION } from "@/lib/legal/eula";

export type RecordEulaAcceptanceInput = {
  acceptedByClerkId: string;
  acceptedByEmail?: string | null;
  /** When omitted, derived from request headers if available. */
  ipAddress?: string | null;
  version?: string;
};

/**
 * True when at least one EulaAcceptance row exists for the given (or current)
 * EULA version. Used to skip re-blocking after first acceptance.
 */
export async function hasAcceptedEulaVersion(
  version: string = EULA_VERSION
): Promise<boolean> {
  const existing = await prisma.eulaAcceptance.findFirst({
    where: { version },
    select: { id: true },
  });
  return Boolean(existing);
}

/**
 * Client address from the shared trusted-proxy resolver. Empty string is treated as unknown.
 */
async function resolveClientIpAddress(): Promise<string | undefined> {
  try {
    const requestHeaders = await headers();
    return trustedClientAddress({ headers: requestHeaders }) ?? undefined;
  } catch {
    // headers() unavailable outside a request context (e.g. some tests).
  }
  return undefined;
}

/**
 * Persist a versioned EULA acceptance for first-run setup.
 * Call only after the request has explicitly accepted (or when re-recording
 * is intentional). Idempotent callers should check hasAcceptedEulaVersion
 * first to avoid duplicate rows.
 */
export async function recordEulaAcceptance(
  input: RecordEulaAcceptanceInput
): Promise<{ id: string; version: string }> {
  const version = input.version ?? EULA_VERSION;
  const ipAddress =
    input.ipAddress === undefined
      ? await resolveClientIpAddress()
      : input.ipAddress || undefined;

  const row = await prisma.eulaAcceptance.create({
    data: {
      version,
      acceptedByClerkId: input.acceptedByClerkId,
      acceptedByEmail: input.acceptedByEmail ?? undefined,
      ipAddress: ipAddress ?? undefined,
    },
    select: { id: true, version: true },
  });

  return row;
}
