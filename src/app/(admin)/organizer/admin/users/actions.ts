"use server";

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Site Admin → Users & roles server actions.
 *
 * Every export runs requireAdminApi() first — the same guard as the MCP
 * access actions — and returns "Forbidden" before touching Clerk or Prisma.
 * Every write records an AuditLog row (a failed audit write is logged and
 * does not undo the change, matching mcp-access) and invalidates the cached
 * account scan.
 */

import type { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { forgetMcpConnectorAccess } from "@/lib/mcp-connector-access";
import { getCurrentUser, requireAdminApi } from "@/lib/auth";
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
  listActiveAccessMemberships,
  searchAccessDirectory,
} from "@/lib/access-directory-server";
import { normalizeEmailAddress } from "@/lib/identity/verified-emails";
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
  // #24: role and MCP access changes reach connector sign-ins on this
  // instance immediately; other instances within the cache window.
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

/**
 * Every check that must pass before site admin is revoked from `userId`:
 * not your own account, and not the last remaining site admin, counted from
 * a fresh, complete scan (never the display cache). Null means go ahead.
 */
async function siteAdminRevocationGuardError(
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

/** Look up any account by email or name (read-only). */
export async function searchAccessAction(query: string): Promise<SearchAccessResult> {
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

  const guardError = await siteAdminRevocationGuardError(actor, userId);
  if (guardError) return failure(guardError);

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

/** Cap on memberships one delete may touch; far above any real person's count. */
const DELETE_MEMBERSHIP_LIMIT = 200;

type DeleteMembershipInput = { eventId: string; email: string };

function parseDeleteMemberships(value: unknown): DeleteMembershipInput[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > DELETE_MEMBERSHIP_LIMIT) return null;
  const seen = new Set<string>();
  const parsed: DeleteMembershipInput[] = [];
  for (const item of value) {
    const eventId = (item as { eventId?: unknown } | null)?.eventId;
    const email = (item as { email?: unknown } | null)?.email;
    if (typeof eventId !== "string" || eventId.length === 0 || eventId.length > 128) {
      return null;
    }
    if (typeof email !== "string" || email.trim().length === 0 || email.length > 320) {
      return null;
    }
    const key = deleteMembershipKey({ eventId, email });
    if (seen.has(key)) continue;
    seen.add(key);
    parsed.push({ eventId, email });
  }
  return parsed;
}

function deleteMembershipKey(membership: DeleteMembershipInput): string {
  return `${membership.eventId}\u0000${membership.email.trim().toLowerCase()}`;
}

/**
 * The event roles to remove, read from the database rather than trusted from
 * the page. Only ACTIVE memberships that belong to this person now are
 * removed, matching how Users & roles groups rows:
 * - an account: memberships carrying its user id, plus invitations (no user id
 *   yet) addressed to its verified primary email. Older addresses on its
 *   memberships don't count, since another account may own them now.
 * - an invitation-only row (no account): invitations to the submitted emails.
 * A role granted after the page loaded is removed too, and a row since linked
 * to another account is left alone.
 */
async function currentDeleteMemberships(
  userId: string | null,
  account: AccessAccount | null,
  submitted: DeleteMembershipInput[]
): Promise<DeleteMembershipInput[]> {
  const emails = new Set<string>();
  if (userId !== null) {
    const verified = normalizeEmailAddress(account?.verifiedPrimaryEmail ?? null);
    if (verified) emails.add(verified);
  } else {
    for (const membership of submitted) {
      const email = normalizeEmailAddress(membership.email);
      if (email) emails.add(email);
    }
  }

  const targets: DeleteMembershipInput[] = [];
  const seen = new Set<string>();
  for (const membership of await listActiveAccessMemberships()) {
    const email = normalizeEmailAddress(membership.email);
    const theirs =
      (userId !== null && membership.userId === userId) ||
      (membership.userId === null && email !== null && emails.has(email));
    if (!theirs) continue;
    const target = { eventId: membership.eventId, email: membership.email };
    const key = deleteMembershipKey(target);
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push(target);
  }
  return targets;
}

function pluralize(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * Delete a person from Users & roles: revoke site admin, turn off MCP access,
 * and soft-remove every event membership on their row, in that order.
 *
 * Their sign-in account, registrations, and history are untouched; this only
 * takes away management access, and each piece can be added back later.
 * Site admin and MCP state are re-read from the identity provider, never
 * taken from the client. Every guard (your own account, the last site admin)
 * runs before the first write, so a refusal changes nothing. A failure part
 * way through stops there and reports exactly what was already removed.
 */
export async function deletePersonAccessAction(input: {
  userId?: string | null;
  memberships?: DeleteMembershipInput[];
  confirmed?: boolean;
}): Promise<UsersAndRolesResult> {
  const actor = await authorizeSiteAdmin();
  if (!actor) return forbidden();
  if (input?.confirmed !== true) return failure("Confirm this change first.");

  const rawUserId = input.userId ?? null;
  if (rawUserId !== null && (typeof rawUserId !== "string" || !USER_ID_SHAPE.test(rawUserId))) {
    return failure("Choose a person first.");
  }
  const userId = rawUserId;
  const memberships = parseDeleteMemberships(input.memberships);
  if (!memberships) return failure("Choose a person first.");
  if (!userId && memberships.length === 0) return failure("Choose a person first.");

  if (userId && actor.actorId === userId) {
    return failure("You can't delete your own access. Ask another site admin to do it.");
  }

  let account: AccessAccount | null = null;
  if (userId) {
    try {
      account = await getAccessAccount(userId);
    } catch (error) {
      logError("Users & roles delete account read failed", error, {
        scope: "users-and-roles",
      });
      return failure("Couldn't read that account, so nothing was changed. Try again.");
    }
  }

  const revokeSiteAdmin = account?.role === SITE_ADMIN_ROLE;
  if (account && revokeSiteAdmin) {
    const guardError = await siteAdminRevocationGuardError(actor, account.id);
    if (guardError) return failure(guardError);
  }

  let targets: DeleteMembershipInput[];
  try {
    targets = await currentDeleteMemberships(userId, account, memberships);
  } catch (error) {
    logError("Users & roles delete membership read failed", error, {
      scope: "users-and-roles",
    });
    return failure("Couldn't read their event roles, so nothing was changed. Try again.");
  }

  const who = accountLabel(account, memberships[0]?.email ?? userId ?? "this person");
  const done: string[] = [];
  const touchedPaths: string[] = [];
  // True once MCP has been cleared, even when no read showed it on: that
  // write can still have removed a grant, so it counts as a change.
  let mcpCleared = false;
  const stopped = (what: string, error: string): UsersAndRolesResult => {
    if (done.length > 0 || mcpCleared) afterWrite(touchedPaths);
    // A precautionary MCP clear (no read showed it on) still belongs in the
    // list: it may have removed a late grant. Don't call it a revocation.
    const completed =
      mcpCleared && !mcpWasOn ? [...done, "MCP access (cleared)"] : done;
    const already =
      completed.length > 0
        ? ` Already removed: ${completed.join(", ")}.`
        : " Nothing was changed.";
    return failure(`Couldn't remove ${what} for ${who}: ${error}${already} Try again.`);
  };

  // MCP state can change while the admin-count scan runs, so the newest
  // account state we hold wins, and MCP is turned off unconditionally below.
  let mcpWasOn = account?.mcpAdmin === true;

  if (account && revokeSiteAdmin) {
    const result = await setUserSiteAdmin(account.id, false);
    if (!result.ok) return stopped("site admin", result.error);
    await writeAudit(actor, "SITE_ADMIN_REVOKED", "clerk_user", account.id, {
      role: null,
      previousRole: result.previousRole,
      targetEmail: result.account.email,
      source: "delete-person",
    });
    done.push("site admin");
    mcpWasOn = mcpWasOn || result.account.mcpAdmin;
  }

  if (account) {
    // Idempotent: clearing an absent flag is a no-op, so a grant that landed
    // after our last read is still removed rather than silently left on.
    const result = await setUserMcpAdmin(account.id, false);
    if (!result.ok) return stopped("MCP access", result.error);
    mcpCleared = true;
    // Every write is audited (docs/MCP-RBAC.md). previouslyKnownOn says
    // whether any read showed MCP on, so an already-off account's entry
    // reads as a precautionary clear rather than a revocation.
    await writeAudit(actor, "MCP_ADMIN_DISABLED", "clerk_user", account.id, {
      mcpAdmin: false,
      previouslyKnownOn: mcpWasOn,
      targetEmail: result.account.email,
      source: "delete-person",
    });
    if (mcpWasOn) done.push("MCP access");
    // The MCP write returns the account's current metadata. A site-admin
    // grant that landed after our read shows here; stop rather than report
    // a deletion that left them a site admin.
    if (result.account.role === SITE_ADMIN_ROLE) {
      return stopped("site admin", "another admin made them a site admin during this deletion.");
    }
  }

  let removedRoles = 0;
  for (const membership of targets) {
    let result: Awaited<ReturnType<typeof removeEventTeamMember>>;
    try {
      result = await removeEventTeamMember({
        eventId: membership.eventId,
        email: membership.email,
        actorId: actor.actorId ?? "unknown",
      });
    } catch (error) {
      logError("Users & roles delete membership failed", error, {
        scope: "users-and-roles",
      });
      return stopped("an event role", "the database write failed.");
    }
    if (!result.ok) return stopped("an event role", result.error);
    touchedPaths.push(`/organizer/events/${result.event.slug}/projects/team`);
    if (!result.removed) continue;
    await writeAudit(
      actor,
      "EVENT_MEMBER_REMOVED",
      "event_member",
      result.memberId ?? `${result.event.id}:${membership.email}`,
      {
        eventId: result.event.id,
        eventName: result.event.name,
        email: membership.email,
        previousRole: result.previousRole,
        removed: true,
        source: "delete-person",
      }
    );
    removedRoles += 1;
    done.push(`${result.event.name} role`);
  }

  if (done.length === 0) {
    afterWrite(touchedPaths);
    return { success: true, message: `${who} had no access left to remove.` };
  }

  afterWrite(touchedPaths);
  const parts: string[] = [];
  if (revokeSiteAdmin) parts.push("site admin");
  if (mcpWasOn) parts.push("MCP access");
  if (removedRoles > 0) parts.push(pluralize(removedRoles, "event role", "event roles"));
  return {
    success: true,
    message: `Deleted ${who} from Users & roles (removed ${parts.join(", ")}). Their sign-in account was not deleted.`,
  };
}

/** Drop the cached account scan so the next render reads Clerk again. */
export async function refreshAccessDirectoryAction(): Promise<UsersAndRolesResult> {
  const actor = await authorizeSiteAdmin();
  if (!actor) return forbidden();
  invalidateSiteAccessCache();
  revalidatePath(USERS_AND_ROLES_PATH);
  return { success: true, message: "Rescanning accounts." };
}
