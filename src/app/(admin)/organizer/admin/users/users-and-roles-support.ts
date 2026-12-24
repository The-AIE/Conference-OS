/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Shared helpers for the Users & roles server actions: authorization,
 * audit writes, cache invalidation, and site-admin grant/revoke steps.
 * Not a "use server" module, so it can export types and plain helpers.
 */

import type { EventMemberRole, Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { forgetMcpConnectorAccess } from "@/lib/mcp-connector-access";
import { getCurrentUser, requireAdminApi } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { logError } from "@/lib/logger";
import {
  getAccessAccount,
  scanSiteAccessAccounts,
  setUserSiteAdmin,
} from "@/lib/mcp-admin-users";
import {
  SITE_ADMIN_ROLE,
  lastSiteAdminRevocationError,
  selfSiteAdminRevocationError,
  type AccessAccount,
} from "@/lib/access-directory";
import { SITE_ACCESS_SNAPSHOT_MAX_AGE_MS } from "@/lib/access-directory-snapshot";
import { revokeSiteAdminSerialized } from "./site-admin-revocation";
import { invalidateSiteAccessCache } from "@/lib/access-directory-server";
import {
  removeEventTeamMember,
} from "@/lib/event-team";
import type { UsersAndRolesResult } from "./actions";
export type SiteAdminActor = { actorId: string | null };

/** requireAdminApi() plus the signed-in actor. Null means deny. */
export async function authorizeSiteAdmin(): Promise<SiteAdminActor | null> {
  const denied = await requireAdminApi();
  if (denied) return null;
  const actor = await getCurrentUser();
  return { actorId: actor?.id ?? null };
}

/**
 * Delete writes MCP access and event memberships after its entry check, and
 * after the leased site-admin stage. Re-read the operator from Clerk before
 * each of those writes, so an operator another admin revoked meanwhile stops
 * there. Null means the operator still holds site admin.
 */
export async function operatorAuthorityError(actorId: string): Promise<string | null> {
  try {
    if ((await getAccessAccount(actorId))?.role === SITE_ADMIN_ROLE) return null;
    return "your own site admin access was removed while this ran.";
  } catch (error) {
    logError("Users & roles delete operator re-read failed", error, { scope: "users-and-roles" });
    return "your own site admin access couldn't be confirmed.";
  }
}

/** The account's site-admin and MCP state after Delete's writes, or null if it couldn't be read. */
export async function readAccountAccessAfterDelete(
  userId: string
): Promise<{ siteAdmin: boolean; mcpAdmin: boolean } | null> {
  try {
    const account = await getAccessAccount(userId);
    if (!account) return null;
    return { siteAdmin: account.role === SITE_ADMIN_ROLE, mcpAdmin: account.mcpAdmin === true };
  } catch (error) {
    logError("Users & roles delete final account read failed", error, { scope: "users-and-roles" });
    return null;
  }
}

export function forbidden(): { success: false; error: string } {
  return { success: false, error: "Forbidden" };
}

export function failure(error: string): { success: false; error: string } {
  return { success: false, error };
}

export function accountLabel(account: AccessAccount | null, fallback: string): string {
  if (!account) return fallback;
  const name = [account.firstName, account.lastName].filter(Boolean).join(" ");
  return name || account.email || fallback;
}

export async function writeAudit(
  actor: SiteAdminActor,
  action: string,
  entityType: string,
  entityId: string,
  diff: Prisma.InputJsonObject
): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        actorType: "HUMAN",
        actorId: actor.actorId ?? "unknown",
        action,
        entityType,
        entityId,
        diff,
      },
    });
  } catch (error) {
    logError("Users & roles audit-log write failed", error, {
      scope: "users-and-roles",
      action,
      entityId,
      actorId: actor.actorId ?? "unknown",
    });
  }
}

export function afterWrite(extraPaths: readonly string[] = []): void {
  invalidateSiteAccessCache();
  // Invalidate connector access locally so role changes take effect immediately on this instance.
  // Other instances observe them within the cache window.
  forgetMcpConnectorAccess();
  revalidatePath(USERS_AND_ROLES_PATH);
  for (const path of extraPaths) revalidatePath(path);
}

export async function grantSiteAdmin(
  actor: SiteAdminActor,
  userId: string,
  source: string
): Promise<UsersAndRolesResult> {
  const result = await setUserSiteAdmin(userId, true);
  if (!result.ok) return failure(result.error);
  await writeAudit(actor, "SITE_ADMIN_GRANTED", "clerk_user", userId, {
    role: SITE_ADMIN_ROLE,
    previousRole: result.previousRole,
    targetEmail: result.account.email,
    source,
  });
  afterWrite();
  return {
    success: true,
    message: `${accountLabel(result.account, userId)} is now a site admin.`,
  };
}

/**
 * Every check that must pass before site admin is revoked from `userId`:
 * not your own account, and not the last remaining site admin, counted from
 * a fresh, complete scan (never the display cache). Null means go ahead.
 */
export async function siteAdminRevocationGuardError(
  actor: SiteAdminActor,
  userId: string
): Promise<string | null> {
  const selfError = selfSiteAdminRevocationError(actor.actorId, userId);
  if (selfError) return selfError;

  let adminIds: string[];
  try {
    const scanStartedAt = Date.now();
    const scan = await scanSiteAccessAccounts();
    if (scan.status !== "complete") {
      return "The account scan couldn't confirm it read every account, so the remaining site admins can't be counted. Nothing was changed.";
    }
    // Same bound as the display snapshot: admins read early in a slow scan
    // may have changed before it finished, so the count can't be trusted.
    if (Date.now() - scanStartedAt > SITE_ACCESS_SNAPSHOT_MAX_AGE_MS) {
      return "The account scan took longer than 5 minutes, so site admin access may have changed while it ran and the remaining site admins can't be counted. Nothing was changed. Try again.";
    }
    adminIds = scan.accounts
      .filter((account) => account.role === SITE_ADMIN_ROLE)
      .map((account) => account.id);
  } catch (error) {
    logError("Users & roles admin count failed", error, {
      scope: "users-and-roles",
    });
    return "Couldn't count the remaining site admins, so nothing was changed. Try again.";
  }

  return lastSiteAdminRevocationError(userId, adminIds);
}

export async function revokeSiteAdminWithAudit(
  actor: SiteAdminActor,
  userId: string,
  extraDiff: Prisma.InputJsonObject = {}
): Promise<{ ok: true; account: AccessAccount; revoked: boolean } | { ok: false; error: string; unknown: boolean }> {
  const result = await revokeSiteAdminSerialized({ actorId: actor.actorId, userId });
  if (!result.ok) {
    if (result.outcome === "unknown") {
      await writeAudit(actor, "SITE_ADMIN_REVOKE_UNCONFIRMED", "clerk_user", userId, {
        outcome: "unknown", ...extraDiff,
      });
      afterWrite(); // the write may have landed
    }
    return { ok: false, error: result.error, unknown: result.outcome === "unknown" };
  }
  const revoked = result.previousRole === SITE_ADMIN_ROLE;
  if (revoked) {
    await writeAudit(actor, "SITE_ADMIN_REVOKED", "clerk_user", userId, {
      role: null, previousRole: result.previousRole, targetEmail: result.account.email, ...extraDiff,
    });
  }
  return { ok: true, account: result.account, revoked };
}

export const memberIdInput = z.string().min(1).optional();
export function parseMemberId(value: unknown): { ok: true; memberId: string | undefined } | { ok: false } {
  const parsed = memberIdInput.safeParse(value ?? undefined);
  return parsed.success ? { ok: true, memberId: parsed.data } : { ok: false };
}
export const INVALID_MEMBER_ID = "That team row reference is not valid. Reload the page and try again.";

export function teamPath(eventSlug: string): string {
  return `/organizer/events/${eventSlug}/projects/team`;
}

/** Soft-remove one event membership; audit it when a row actually changed. */
export async function removeMembershipWithAudit(
  actor: SiteAdminActor,
  input: { eventId: string; email: string; memberId?: string; expectedUserId?: string | null; orUserId?: string; expectedRole?: EventMemberRole },
  extraDiff: Prisma.InputJsonObject = {}
): Promise<Awaited<ReturnType<typeof removeEventTeamMember>>> {
  const result = await removeEventTeamMember({
    eventId: input.eventId,
    email: input.email,
    memberId: input.memberId,
    expectedUserId: input.expectedUserId,
    orUserId: input.orUserId,
    expectedRole: input.expectedRole,
    actorId: actor.actorId ?? "unknown",
  });
  if (!result.ok || !result.removed) return result;
  await writeAudit(
    actor,
    "EVENT_MEMBER_REMOVED",
    "event_member",
    result.memberId ?? `${result.event.id}:${result.email}`,
    {
      eventId: result.event.id,
      eventName: result.event.name,
      email: result.email,
      previousRole: result.previousRole,
      removed: true,
      ...extraDiff,
    }
  );
  return result;
}

export function pluralize(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export const USERS_AND_ROLES_PATH = "/organizer/admin/users";
