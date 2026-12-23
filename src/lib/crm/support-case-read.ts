/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "server-only";

import { prisma } from "@/lib/db";
import { logError } from "@/lib/logger";

/**
 * List support cases by queue and status, returning an unavailable result when the SupportCase
 * models are absent.
 */
export async function listSupportCases(input?: {
  /** Required for event-scoped MCP/API callers — never omit in multi-tenant paths. */
  eventId?: string | null;
  queue?: string | null;
  status?: string | null;
  limit?: number | null;
}): Promise<{
  available: boolean;
  cases: Array<Record<string, unknown>>;
  reason?: string;
}> {
  const delegate = (
    prisma as unknown as Record<
      string,
      | {
          findMany: (args: unknown) => Promise<Record<string, unknown>[]>;
        }
      | undefined
    >
  ).supportCase;

  if (!delegate || typeof delegate.findMany !== "function") {
    return {
      available: false,
      cases: [],
      reason:
        "SupportCase models are not available in this deployment (await Phase 2 / #877).",
    };
  }

  const take = Math.min(Math.max(input?.limit ?? 50, 1), 100);
  const where: Record<string, unknown> = {};
  // Fail closed: eventId is required for multi-tenant isolation.
  if (input?.eventId) {
    where.eventId = input.eventId;
  } else {
    return {
      available: false,
      cases: [],
      reason: "eventId is required to list support cases",
    };
  }
  const queue = input.queue?.trim();
  if (queue) {
    where.OR = [
      { queueId: queue },
      { queue: { slug: queue, eventId: input.eventId } },
    ];
  }
  if (input?.status) where.status = input.status;

  try {
    const cases = await delegate.findMany({
      where,
      take,
      orderBy: { updatedAt: "desc" },
    });
    return { available: true, cases };
  } catch (err) {
    logError("Support desk query failed", err, { scope: "support-case-read" });
    return {
      available: false,
      cases: [],
      reason: "Support desk query failed",
    };
  }
}
