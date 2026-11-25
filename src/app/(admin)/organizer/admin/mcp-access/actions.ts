"use server";

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * MCP access page server actions (#24): the site-wide connector sign-in
 * lifetime, revoking one sign-in, and signing a person out everywhere.
 *
 * Every export runs requireSiteAdmin() first, the same recognized gate as
 * Users & roles, then requireAdminApi() inside authorize(), and returns
 * "Forbidden" before touching the database. Lifetime changes
 * apply to sign-ins minted afterwards; revocations apply on the next call.
 */

import { revalidatePath } from "next/cache";
import { getCurrentUser, requireAdminApi } from "@/lib/auth";
import { requireSiteAdmin } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { logError } from "@/lib/logger";
import {
  revokeMcpOAuthConnection,
  revokeMcpOAuthConnectionsForPerson,
} from "@/lib/mcp-oauth-connections";
import {
  MCP_SIGN_IN_LIFETIME_MAX_DAYS,
  MCP_SIGN_IN_LIFETIME_MIN_DAYS,
} from "@/lib/mcp-oauth-ttl";

export type McpAccessActionResult =
  | { success: true; message: string }
  | { success: false; error: string };

const MCP_ACCESS_PATH = "/organizer/admin/mcp-access";
const ID_SHAPE = /^[A-Za-z0-9_-]{1,128}$/;

async function authorize(): Promise<{ actorId: string } | null> {
  const denied = await requireAdminApi();
  if (denied) return null;
  // Every change here is audited, so an unresolved actor is refused rather
  // than recorded as "unknown".
  const actor = await getCurrentUser();
  return actor?.id ? { actorId: actor.id } : null;
}

const forbidden = { success: false, error: "Forbidden" } as const;

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/**
 * Set how long new connector sign-ins last, in days. `days: null` clears the
 * setting, which falls back to the environment variable, then 365 days.
 */
export async function saveMcpSignInLifetimeAction(input: {
  days: number | null;
}): Promise<McpAccessActionResult> {
  // requireAdminApi inside authorize() is not a recognized guard: it returns
  // a response the caller can ignore. requireSiteAdmin is the site-admin gate
  // the other organizer/admin actions use, and it runs before that helper.
  const siteAdminId = await requireSiteAdmin().catch(() => null);
  if (!siteAdminId) return forbidden;
  const actor = await authorize();
  if (!actor) return forbidden;

  if (!input || !("days" in input) || input.days === undefined) {
    return { success: false, error: "Enter a number of days, or clear the setting." };
  }
  const days = input.days;
  if (
    days !== null &&
    (typeof days !== "number" ||
      !Number.isInteger(days) ||
      days < MCP_SIGN_IN_LIFETIME_MIN_DAYS ||
      days > MCP_SIGN_IN_LIFETIME_MAX_DAYS)
  ) {
    return {
      success: false,
      error: `Enter a whole number of days from ${MCP_SIGN_IN_LIFETIME_MIN_DAYS} to ${MCP_SIGN_IN_LIFETIME_MAX_DAYS}.`,
    };
  }

  const org = await prisma.organization.findFirst({
    select: { id: true, mcpOAuthTokenTtlHours: true },
  });
  if (!org) {
    return { success: false, error: "Set up the organization before changing this." };
  }

  const hours = days === null ? null : days * 24;
  let conflict = false;
  try {
    // The setting and its audit row commit together, or not at all. The
    // update only applies if the value is still the one read above, so the
    // audit's "from" is always the value this save replaced.
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.organization.updateMany({
        where: { id: org.id, mcpOAuthTokenTtlHours: org.mcpOAuthTokenTtlHours },
        data: { mcpOAuthTokenTtlHours: hours },
      });
      if (count === 0) {
        conflict = true;
        throw new Error("mcp sign-in lifetime changed concurrently");
      }
      await tx.auditLog.create({
        data: {
          actorType: "HUMAN",
          actorId: actor.actorId,
          action: "MCP_SIGN_IN_LIFETIME_SET",
          entityType: "organization",
          entityId: org.id,
          diff: { from: org.mcpOAuthTokenTtlHours, to: hours },
        },
      });
    });
  } catch (error) {
    if (conflict) {
      return {
        success: false,
        error: "Someone else changed this setting just now. Reload the page and try again.",
      };
    }
    logError("MCP sign-in lifetime save failed", error, {
      scope: "mcp-access",
      actorId: actor.actorId,
    });
    return { success: false, error: "Couldn't save the setting. Nothing changed; try again." };
  }
  revalidatePath(MCP_ACCESS_PATH);
  return {
    success: true,
    message:
      days === null
        ? "Setting cleared. New sign-ins use MCP_OAUTH_ACCESS_TOKEN_TTL_HOURS if it is set, otherwise 365 days. Existing ones keep their expiry."
        : `New sign-ins now last ${plural(days, "day")}. Existing ones keep their expiry.`,
  };
}

/** Revoke one connector sign-in. The client must sign in again. */
export async function revokeMcpConnectionAction(input: {
  id: string;
}): Promise<McpAccessActionResult> {
  const siteAdminId = await requireSiteAdmin().catch(() => null);
  if (!siteAdminId) return forbidden;
  const actor = await authorize();
  if (!actor) return forbidden;
  const id = typeof input?.id === "string" ? input.id : "";
  if (!ID_SHAPE.test(id)) return { success: false, error: "Choose a sign-in first." };

  const revoked = await revokeMcpOAuthConnection(id, actor.actorId);
  revalidatePath(MCP_ACCESS_PATH);
  return revoked
    ? { success: true, message: "Sign-in revoked. That client must sign in again." }
    : { success: false, error: "That sign-in is already revoked or expired." };
}

/** Revoke every active connector sign-in one person holds. */
export async function signOutMcpEverywhereAction(input: {
  userId: string;
}): Promise<McpAccessActionResult> {
  const siteAdminId = await requireSiteAdmin().catch(() => null);
  if (!siteAdminId) return forbidden;
  const actor = await authorize();
  if (!actor) return forbidden;
  const userId = typeof input?.userId === "string" ? input.userId : "";
  if (!ID_SHAPE.test(userId)) return { success: false, error: "Choose a person first." };

  const count = await revokeMcpOAuthConnectionsForPerson(userId, actor.actorId);
  revalidatePath(MCP_ACCESS_PATH);
  return count > 0
    ? { success: true, message: `Signed out of ${plural(count, "MCP client")}.` }
    : { success: false, error: "They have no active MCP sign-ins." };
}
