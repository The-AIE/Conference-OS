"use server";

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Site Admin → Users & roles server actions.
 *
 * Every export runs requireSiteAdmin() first — the recognized site-admin
 * gate — then requireAdminApi() inside authorizeSiteAdmin(), and returns
 * "Forbidden" before touching Clerk or Prisma.
 * Every write records an AuditLog row (a failed audit write is logged and
 * does not undo the change, matching mcp-access) and invalidates the cached
 * account scan.
 */

import type { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { forgetMcpConnectorAccess } from "@/lib/mcp-connector-access";
import { getCurrentUser, requireAdminApi } from "@/lib/auth";
import { requireSiteAdmin } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { logError } from "@/lib/logger";
import { findUserIdsWithVerifiedEmail } from "@/lib/identity/provider";
import {
  getAccessAccount,
  scanSiteAccessAccounts,
  setUserMcpAdmin,
  setUserSiteAdmin,
} from "@/lib/mcp-admin-users";
import {
  ACCESS_EVENT_ROLE_LABELS,
  SITE_ADMIN_ROLE,
  isAccessEventRole,
  lastSiteAdminRevocationError,
  normalizeOrganizerEmail,
  normalizeSearchQuery,
  parseAccessChoice,
  selfSiteAdminRevocationError,
  type AccessAccount,
  type AccessPersonRow,
} from "@/lib/access-directory";
import { SITE_ACCESS_SNAPSHOT_MAX_AGE_MS } from "@/lib/access-directory-snapshot";
import {
  invalidateSiteAccessCache,
  searchAccessDirectory,
} from "@/lib/access-directory-server";
import {
  addEventTeamMember,
  changeEventTeamMemberRole,
  removeEventTeamMember,
} from "@/lib/event-team";

export type UsersAndRolesResult =
  | { success: true; message: string }
  | { success: false; error: string };

export type SearchAccessResult =
  | { success: true; rows: AccessPersonRow[] }
  | { success: false; error: string };

const USERS_AND_ROLES_PATH = "/organizer/admin/users";
const USER_ID_SHAPE = /^[A-Za-z0-9_-]{1,128}$/;
const NEEDS_ACCOUNT_FOR_SITE_ADMIN =
  "They need to sign in once with this email before they can be a site admin.";

type SiteAdminActor = { actorId: string | null };

/** requireAdminApi() plus the signed-in actor. Null means deny. */
async function authorizeSiteAdmin(): Promise<SiteAdminActor | null> {
  const denied = await requireAdminApi();
  if (denied) return null;
  const actor = await getCurrentUser();
  return { actorId: actor?.id ?? null };
}

function forbidden(): { success: false; error: string } {
  return { success: false, error: "Forbidden" };
}

function failure(error: string): { success: false; error: string } {
  return { success: false, error };
}

function accountLabel(account: AccessAccount | null, fallback: string): string {
  if (!account) return fallback;
  const name = [account.firstName, account.lastName].filter(Boolean).join(" ");
  return name || account.email || fallback;
}

async function writeAudit(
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

function afterWrite(extraPaths: readonly string[] = []): void {
  invalidateSiteAccessCache();
  // Invalidate connector access locally so role changes take effect immediately on this instance.
  // Other instances observe them within the cache window.
  forgetMcpConnectorAccess();
  revalidatePath(USERS_AND_ROLES_PATH);
  for (const path of extraPaths) revalidatePath(path);
}

async function grantSiteAdmin(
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

/** Look up any account by email or name (read-only). */
export async function searchAccessAction(query: string): Promise<SearchAccessResult> {
  // authorizeSiteAdmin calls requireAdminApi, which the guard checker does
  // not treat as a gate. requireSiteAdmin is the organizer/admin sibling.
  const siteAdminId = await requireSiteAdmin().catch(() => null);
  if (!siteAdminId) return forbidden();
  const actor = await authorizeSiteAdmin();
  if (!actor) return forbidden();
  const normalized = normalizeSearchQuery(query);
  if (!normalized) {
    return failure("Enter 2 to 100 characters of an email or name.");
  }
  try {
    return { success: true, rows: await searchAccessDirectory(normalized) };
  } catch (error) {
    logError("Users & roles search failed", error, { scope: "users-and-roles" });
    return failure("Search failed. Try again.");
  }
}

/**
 * Add organizer: an event role (works before the person has an account) or
 * site admin (needs exactly one account with this verified email, plus an
 * explicit confirmation).
 */
export async function addOrganizerAction(input: {
  email: string;
  access: string;
  confirmSiteAdmin?: boolean;
}): Promise<UsersAndRolesResult> {
  const siteAdminId = await requireSiteAdmin().catch(() => null);
  if (!siteAdminId) return forbidden();
  const actor = await authorizeSiteAdmin();
  if (!actor) return forbidden();

  const email = normalizeOrganizerEmail(input?.email);
  if (!email) return failure("Enter a valid email address");
  const choice = parseAccessChoice(input?.access);
  if (!choice) return failure("Choose what access to give them.");

  if (choice.kind === "site-admin") {
    if (input.confirmSiteAdmin !== true) {
      return failure("Confirm site admin access before adding it.");
    }
    let userIds: string[];
    try {
      userIds = await findUserIdsWithVerifiedEmail(email);
    } catch (error) {
      logError("Users & roles site-admin account lookup failed", error, {
        scope: "users-and-roles",
      });
      return failure(
        "Couldn't check for an account with that email, so nothing was changed. Try again."
      );
    }
    if (userIds.length === 0) return failure(NEEDS_ACCOUNT_FOR_SITE_ADMIN);
    if (userIds.length > 1) {
      return failure(
        "More than one account has verified this email. Search for the person and use Make admin on the right account."
      );
    }
    return grantSiteAdmin(actor, userIds[0], "add-organizer");
  }

  try {
    const result = await addEventTeamMember({
      eventId: choice.eventId,
      email,
      role: choice.role,
      actorId: actor.actorId ?? "unknown",
    });
    if (!result.ok) return failure(result.error);

    await writeAudit(actor, "EVENT_MEMBER_ADDED", "event_member", result.id, {
      eventId: result.event.id,
      eventName: result.event.name,
      email,
      role: result.role,
      changed: result.changed,
      source: "users-and-roles",
    });
    afterWrite([`/organizer/events/${result.event.slug}/projects/team`]);

    const roleLabel = isAccessEventRole(result.role)
      ? ACCESS_EVENT_ROLE_LABELS[result.role]
      : result.role;
    return {
      success: true,
      message: result.changed
        ? `Added ${email} to ${result.event.name} as ${roleLabel}.`
        : `${email} already has ${roleLabel} access to ${result.event.name}.`,
    };
  } catch (error) {
    logError("Users & roles add organizer failed", error, {
      scope: "users-and-roles",
    });
    return failure("Couldn't add them. Try again.");
  }
}

/**
 * Grant or revoke site admin for one account. Revoking refuses your own
 * account and the last remaining site admin, counted from a fresh, complete
 * scan (never the display cache).
 */
export async function setSiteAdminAction(input: {
  userId: string;
  enabled: boolean;
  confirmed?: boolean;
}): Promise<UsersAndRolesResult> {
  const siteAdminId = await requireSiteAdmin().catch(() => null);
  if (!siteAdminId) return forbidden();
  const actor = await authorizeSiteAdmin();
  if (!actor) return forbidden();

  const userId = typeof input?.userId === "string" ? input.userId : "";
  if (!USER_ID_SHAPE.test(userId) || typeof input.enabled !== "boolean") {
    return failure("Choose an account first.");
  }
  if (input.confirmed !== true) return failure("Confirm this change first.");

  if (input.enabled) {
    let account: AccessAccount | null;
    try {
      account = await getAccessAccount(userId);
    } catch (error) {
      logError("Users & roles account read failed", error, {
        scope: "users-and-roles",
      });
      return failure("Couldn't read that account, so nothing was changed. Try again.");
    }
    if (!account) return failure("That account no longer exists.");
    return grantSiteAdmin(actor, userId, "row");
  }

  const selfError = selfSiteAdminRevocationError(actor.actorId, userId);
  if (selfError) return failure(selfError);

  let adminIds: string[];
  try {
    const scanStartedAt = Date.now();
    const scan = await scanSiteAccessAccounts();
    if (scan.status !== "complete") {
      return failure(
        "The account scan couldn't confirm it read every account, so the remaining site admins can't be counted. Nothing was changed."
      );
    }
    // Same bound as the display snapshot: admins read early in a slow scan
    // may have changed before it finished, so the count can't be trusted.
    if (Date.now() - scanStartedAt > SITE_ACCESS_SNAPSHOT_MAX_AGE_MS) {
      return failure(
        "The account scan took longer than 5 minutes, so site admin access may have changed while it ran and the remaining site admins can't be counted. Nothing was changed. Try again."
      );
    }
    adminIds = scan.accounts
      .filter((account) => account.role === SITE_ADMIN_ROLE)
      .map((account) => account.id);
  } catch (error) {
    logError("Users & roles admin count failed", error, {
      scope: "users-and-roles",
    });
    return failure(
      "Couldn't count the remaining site admins, so nothing was changed. Try again."
    );
  }

  const lastAdminError = lastSiteAdminRevocationError(userId, adminIds);
  if (lastAdminError) return failure(lastAdminError);

  const result = await setUserSiteAdmin(userId, false);
  if (!result.ok) return failure(result.error);
  await writeAudit(actor, "SITE_ADMIN_REVOKED", "clerk_user", userId, {
    role: null,
    previousRole: result.previousRole,
    targetEmail: result.account.email,
  });
  afterWrite();
  return {
    success: true,
    message: `Removed site admin from ${accountLabel(result.account, userId)}.`,
  };
}

/** Turn MCP access (publicMetadata.mcpAdmin) on or off. */
export async function setMcpAccessAction(input: {
  userId: string;
  enabled: boolean;
}): Promise<UsersAndRolesResult> {
  const siteAdminId = await requireSiteAdmin().catch(() => null);
  if (!siteAdminId) return forbidden();
  const actor = await authorizeSiteAdmin();
  if (!actor) return forbidden();

  const userId = typeof input?.userId === "string" ? input.userId : "";
  if (!USER_ID_SHAPE.test(userId) || typeof input.enabled !== "boolean") {
    return failure("Choose an account first.");
  }

  const result = await setUserMcpAdmin(userId, input.enabled);
  if (!result.ok) return failure(result.error);
  await writeAudit(
    actor,
    input.enabled ? "MCP_ADMIN_ENABLED" : "MCP_ADMIN_DISABLED",
    "clerk_user",
    userId,
    { mcpAdmin: input.enabled, targetEmail: result.account.email }
  );
  afterWrite();
  const who = accountLabel(result.account, userId);
  return {
    success: true,
    message: input.enabled
      ? `Turned on MCP access for ${who}.`
      : `Turned off MCP access for ${who}.`,
  };
}

/** Change the role on one ACTIVE event membership. */
export async function changeEventRoleAction(input: {
  eventId: string;
  email: string;
  role: string;
}): Promise<UsersAndRolesResult> {
  const siteAdminId = await requireSiteAdmin().catch(() => null);
  if (!siteAdminId) return forbidden();
  const actor = await authorizeSiteAdmin();
  if (!actor) return forbidden();

  try {
    const result = await changeEventTeamMemberRole({
      eventId: input?.eventId,
      email: input?.email,
      role: input?.role,
    });
    if (!result.ok) return failure(result.error);

    await writeAudit(actor, "EVENT_MEMBER_ROLE_CHANGED", "event_member", result.id, {
      eventId: result.event.id,
      eventName: result.event.name,
      email: input.email,
      previousRole: result.previousRole,
      role: result.role,
    });
    afterWrite([`/organizer/events/${result.event.slug}/projects/team`]);
    const roleLabel = isAccessEventRole(result.role)
      ? ACCESS_EVENT_ROLE_LABELS[result.role]
      : result.role;
    return {
      success: true,
      message: `${input.email} is now ${roleLabel} on ${result.event.name}.`,
    };
  } catch (error) {
    logError("Users & roles role change failed", error, {
      scope: "users-and-roles",
    });
    return failure("Couldn't change that role. Try again.");
  }
}

/** Soft-remove one event membership (status REMOVED). */
export async function removeEventMembershipAction(input: {
  eventId: string;
  email: string;
  confirmed?: boolean;
}): Promise<UsersAndRolesResult> {
  const siteAdminId = await requireSiteAdmin().catch(() => null);
  if (!siteAdminId) return forbidden();
  const actor = await authorizeSiteAdmin();
  if (!actor) return forbidden();
  if (input?.confirmed !== true) return failure("Confirm this change first.");

  try {
    const result = await removeEventTeamMember({
      eventId: input.eventId,
      email: input.email,
      actorId: actor.actorId ?? "unknown",
    });
    if (!result.ok) return failure(result.error);

    await writeAudit(
      actor,
      "EVENT_MEMBER_REMOVED",
      "event_member",
      result.memberId ?? `${result.event.id}:${input.email}`,
      {
        eventId: result.event.id,
        eventName: result.event.name,
        email: input.email,
        previousRole: result.previousRole,
        removed: result.removed,
      }
    );
    afterWrite([`/organizer/events/${result.event.slug}/projects/team`]);
    return {
      success: true,
      message: result.removed
        ? `Removed ${input.email} from ${result.event.name}.`
        : `${input.email} was already off the ${result.event.name} team.`,
    };
  } catch (error) {
    logError("Users & roles remove membership failed", error, {
      scope: "users-and-roles",
    });
    return failure("Couldn't remove them. Try again.");
  }
}

/** Drop the cached account scan so the next render reads Clerk again. */
export async function refreshAccessDirectoryAction(): Promise<UsersAndRolesResult> {
  const siteAdminId = await requireSiteAdmin().catch(() => null);
  if (!siteAdminId) return forbidden();
  const actor = await authorizeSiteAdmin();
  if (!actor) return forbidden();
  invalidateSiteAccessCache();
  revalidatePath(USERS_AND_ROLES_PATH);
  return { success: true, message: "Rescanning accounts." };
}
