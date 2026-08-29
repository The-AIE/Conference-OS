/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import { prisma } from "@/lib/db";

/**
 * Support desk cases by queue/status. Degrades gracefully when SupportCase
 * models are not present (Phase 2 / #877 not yet deployed).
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
  if (input?.queue) where.queue = input.queue;
  if (input?.status) where.status = input.status;

  try {
    const cases = await delegate.findMany({
      where,
      take,
      orderBy: { updatedAt: "desc" },
    });
    return { available: true, cases };
  } catch (err) {
    return {
      available: false,
      cases: [],
      reason:
        err instanceof Error
          ? err.message
          : "Support desk query failed — models may be absent",
    };
  }
}
