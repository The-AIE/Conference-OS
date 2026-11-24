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
  accessEmailKey,
  SITE_ADMIN_ROLE,
  isAccessEventRole,
  lastSiteAdminRevocationError,
  normalizeOrganizerEmail,
  normalizeSearchQuery,
  parseAccessChoice,
  selfSiteAdminRevocationError,
  type AccessAccount,
  type AccessMembership,
  type AccessPersonRow,
} from "@/lib/access-directory";
import { SITE_ACCESS_SNAPSHOT_MAX_AGE_MS } from "@/lib/access-directory-snapshot";
import {
  invalidateSiteAccessCache,
  listActiveAccessMembershipsFor,
  searchAccessDirectory,
} from "@/lib/access-directory-server";
import { normalizeEmailAddress } from "@/lib/identity/verified-emails";
import {
  EVENT_NOT_FOUND,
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

  const result = await revokeSiteAdminWithAudit(actor, userId);
  if (!result.ok) return failure(result.error);
  afterWrite();
  const label = accountLabel(result.account, userId);
  return {
    success: true,
    message: result.revoked
      ? `Removed site admin from ${label}.`
      : `${label} was already not a site admin.`,
  };
}

/**
 * Clear site admin and audit the change. Only an actual revocation is
 * audited: when the role was already gone (another admin got there first),
 * `setUserSiteAdmin` writes nothing and neither do we.
 *
 * #345: nothing serializes the last-admin count with the Clerk write, so two
 * admins revoking each other at once can both pass the guard. After a real
 * revocation, re-read the actor: if they lost site admin (or the read fails),
 * restore the target and fail. The last revocation to land is followed by its
 * actor's re-read, which sees the earlier one, so a site admin always remains.
 */
async function revokeSiteAdminWithAudit(
  actor: SiteAdminActor,
  userId: string,
  extraDiff: Prisma.InputJsonObject = {}
): Promise<
  { ok: true; account: AccessAccount; revoked: boolean } | { ok: false; error: string }
> {
  const result = await setUserSiteAdmin(userId, false);
  if (!result.ok) return result;
  const revoked = result.previousRole === SITE_ADMIN_ROLE;
  if (!revoked) return { ok: true, account: result.account, revoked };
  const targetEmail = result.account.email;
  await writeAudit(actor, "SITE_ADMIN_REVOKED", "clerk_user", userId, {
    role: null, previousRole: result.previousRole, targetEmail, ...extraDiff,
  });

  let actorIsAdmin: boolean | null = null;
  try {
    actorIsAdmin = !!actor.actorId && (await getAccessAccount(actor.actorId))?.role === SITE_ADMIN_ROLE;
  } catch (error) {
    logError("Users & roles actor re-read failed", error, { scope: "users-and-roles" });
  }
  if (actorIsAdmin) return { ok: true, account: result.account, revoked };

  const restored = await setUserSiteAdmin(userId, true);
  if (!restored.ok) {
    logError("Users & roles site admin restore failed", new Error(restored.error), { scope: "users-and-roles" });
    return { ok: false, error: "Another site admin's access changed at the same moment, and restoring this account's site admin role failed. Check that at least one account still has site admin, and restore it in Clerk if not." };
  }
  const reason = actorIsAdmin === false ? "concurrent_revocation" : "actor_check_failed";
  await writeAudit(actor, "SITE_ADMIN_RESTORED", "clerk_user", userId, {
    role: SITE_ADMIN_ROLE, previousRole: restored.previousRole, targetEmail, reason, ...extraDiff,
  });
  return {
    ok: false,
    error: reason === "concurrent_revocation"
      ? "Your own site admin access was removed while this ran, so this change was undone to keep at least one site admin."
      : "Couldn't confirm your own site admin access after the change, so it was undone to keep at least one site admin.",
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
  const who = accountLabel(result.account, userId);
  // Turning off a flag that was already off: don't audit or report a change
  // (stale row, double click, another admin got there first). The flag was
  // still cleared, so drop cached connector access as for any change.
  if (!input.enabled && result.previousMcpAdmin === false) {
    afterWrite();
    return { success: true, message: `MCP access was already off for ${who}.` };
  }
  await writeAudit(
    actor,
    input.enabled ? "MCP_ADMIN_ENABLED" : "MCP_ADMIN_DISABLED",
    "clerk_user",
    userId,
    { mcpAdmin: input.enabled, targetEmail: result.account.email }
  );
  afterWrite();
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
  /** The row shown on the page; changes exactly it (see changeEventTeamMemberRole). */
  memberId?: string;
}): Promise<UsersAndRolesResult> {
  const actor = await authorizeSiteAdmin();
  if (!actor) return forbidden();

  try {
    const result = await changeEventTeamMemberRole({
      eventId: input?.eventId,
      email: input?.email,
      role: input?.role,
      memberId: typeof input?.memberId === "string" && input.memberId ? input.memberId : undefined,
    });
    if (!result.ok) return failure(result.error);

    await writeAudit(actor, "EVENT_MEMBER_ROLE_CHANGED", "event_member", result.id, {
      eventId: result.event.id,
      eventName: result.event.name,
      email: result.email,
      previousRole: result.previousRole,
      role: result.role,
    });
    afterWrite([`/organizer/events/${result.event.slug}/projects/team`]);
    const roleLabel = isAccessEventRole(result.role)
      ? ACCESS_EVENT_ROLE_LABELS[result.role]
      : result.role;
    return {
      success: true,
      message: `${result.email} is now ${roleLabel} on ${result.event.name}.`,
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
  /** The row shown on the page; removes exactly it (see removeEventTeamMember). */
  memberId?: string;
  confirmed?: boolean;
}): Promise<UsersAndRolesResult> {
  const actor = await authorizeSiteAdmin();
  if (!actor) return forbidden();
  if (input?.confirmed !== true) return failure("Confirm this change first.");

  try {
    const result = await removeMembershipWithAudit(actor, {
      eventId: input.eventId,
      email: input.email,
      memberId: typeof input.memberId === "string" && input.memberId ? input.memberId : undefined,
    });
    if (!result.ok) return failure(result.error);
    afterWrite([teamPath(result.event.slug)]);
    return {
      success: true,
      message: result.removed
        ? `Removed ${result.email} from ${result.event.name}.`
        : `${result.email} was already off the ${result.event.name} team.`,
    };
  } catch (error) {
    logError("Users & roles remove membership failed", error, {
      scope: "users-and-roles",
    });
    return failure("Couldn't remove them. Try again.");
  }
}

function teamPath(eventSlug: string): string {
  return `/organizer/events/${eventSlug}/projects/team`;
}

/** Soft-remove one event membership; audit it when a row actually changed. */
async function removeMembershipWithAudit(
  actor: SiteAdminActor,
  input: { eventId: string; email: string; memberId?: string; expectedUserId?: string | null },
  extraDiff: Prisma.InputJsonObject = {}
): Promise<Awaited<ReturnType<typeof removeEventTeamMember>>> {
  const result = await removeEventTeamMember({
    eventId: input.eventId,
    email: input.email,
    memberId: input.memberId,
    expectedUserId: input.expectedUserId,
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

/** Cap on distinct addresses one delete of an invitation-only row may name. */
const DELETE_EMAIL_LIMIT = 50;
/** Cap on raw entries, before they collapse to keys. */
const DELETE_EMAIL_INPUT_LIMIT = 500;

/**
 * The addresses an invitation-only row (no account) was shown with, as the
 * keys the page groups by (the page sends those keys). Which roles to remove
 * is read from the database. Bounded twice: raw entries, then distinct keys,
 * so case variants of one address count once.
 */
function parseInvitationEmails(value: unknown): Set<string> | null {
  if (!Array.isArray(value) || value.length > DELETE_EMAIL_INPUT_LIMIT) return null;
  const keys = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string" || item.trim().length === 0) return null;
    keys.add(accessEmailKey(item));
  }
  return keys.size > DELETE_EMAIL_LIMIT ? null : keys;
}

type DeleteMemberships = { targets: AccessMembership[]; linkedElsewhere: AccessMembership[] };

/**
 * The event roles to remove, read from the database rather than trusted from
 * the page, so a role granted after the page loaded is removed too.
 *
 * For an account: rows carrying its user id, plus unlinked rows addressed to
 * its verified primary email. That is the rule the page groups by
 * (groupAccess) and the rule getEventMemberAccess grants on.
 *
 * For an invitation-only row: the unlinked rows addressed to the emails it
 * was shown with.
 *
 * Either way, a row on those emails that is linked to another account
 * (including an invitee who signed in after the page loaded) is shown on that
 * account's row, so it is reported, never removed.
 *
 * Only this person's candidate rows are read: by user id, and by a literal
 * trimmed, lowercased email match (never Prisma's ILIKE-backed filter).
 */
async function currentDeleteMemberships(
  userId: string | null,
  account: AccessAccount | null,
  invitationKeys: Set<string>
): Promise<DeleteMemberships> {
  const ownEmail = userId !== null ? normalizeEmailAddress(account?.verifiedPrimaryEmail ?? null) : null;
  const emailKeys = userId !== null ? (ownEmail ? new Set([ownEmail]) : new Set<string>()) : invitationKeys;
  const targets: AccessMembership[] = [];
  const linkedElsewhere: AccessMembership[] = [];
  for (const membership of await listActiveAccessMembershipsFor({ userId, emails: [...emailKeys] })) {
    if (userId !== null && membership.userId === userId) {
      targets.push(membership);
    } else if (emailKeys.has(accessEmailKey(membership.email))) {
      if (membership.userId === null) targets.push(membership);
      else linkedElsewhere.push(membership);
    }
  }
  return { targets, linkedElsewhere };
}

function pluralize(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * Delete a person from Users & roles: revoke site admin, turn off MCP access,
 * and soft-remove every event membership that gives them access, in that
 * order.
 *
 * Their sign-in account, registrations, and history are untouched; this only
 * takes away management access, and each piece can be added back later.
 * Site admin, MCP state, and event roles are re-read on the server, never
 * taken from the client. Every guard (your own account, the last site admin)
 * runs before the first write, so a refusal changes nothing. A failure part
 * way through stops there and reports exactly what was already removed.
 */
export async function deletePersonAccessAction(input: {
  userId?: string | null;
  /** Only for an invitation-only row: the addresses it was shown with. */
  emails?: string[];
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
  // An account's roles are found from its user id and verified email; the
  // emails identify only an invitation-only row.
  let invitationKeys = new Set<string>();
  if (!userId) {
    const parsed = parseInvitationEmails(input.emails);
    if (!parsed || parsed.size === 0) return failure("Choose a person first.");
    invitationKeys = parsed;
  }

  // Without a known actor the self check can't run, so refuse rather than
  // delete on behalf of nobody.
  if (!actor.actorId) {
    return failure("Couldn't confirm who you are, so nothing was changed. Sign in again and retry.");
  }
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

  let found: DeleteMemberships;
  try {
    found = await currentDeleteMemberships(userId, account, invitationKeys);
  } catch (error) {
    logError("Users & roles delete membership read failed", error, {
      scope: "users-and-roles",
    });
    return failure("Couldn't read their event roles, so nothing was changed. Try again.");
  }
  const { targets, linkedElsewhere } = found;

  const who = accountLabel(account, targets[0]?.email ?? [...invitationKeys][0] ?? userId ?? "this person");
  const done: string[] = [];
  const touchedPaths: string[] = [];
  const stopped = (
    what: string,
    error: string,
    completed: string[] = done,
    note = ""
  ): UsersAndRolesResult => {
    if (done.length > 0) afterWrite(touchedPaths);
    const reason = /[.!?]$/.test(error.trim()) ? error.trim() : `${error.trim()}.`;
    // "Nothing was changed" only when no write happened at all.
    const already =
      completed.length > 0
        ? ` Already removed: ${completed.join(", ")}.`
        : note || done.length > 0
          ? ""
          : " Nothing was changed.";
    return failure(`Couldn't remove ${what} for ${who}: ${reason}${note}${already} Try again.`);
  };

  let siteAdminRevoked = false;
  if (account && revokeSiteAdmin) {
    const result = await revokeSiteAdminWithAudit(actor, account.id, {
      source: "delete-person",
    });
    if (!result.ok) return stopped("site admin", result.error);
    siteAdminRevoked = result.revoked;
    if (result.revoked) done.push("site admin");
  }

  let mcpRevoked = false;
  if (account) {
    // setUserMcpAdmin reports whether the flag was on before its write, so
    // the audit and the report cover real changes only.
    const result = await setUserMcpAdmin(account.id, false);
    if (!result.ok) return stopped("MCP access", result.error);
    if (result.previousMcpAdmin) {
      mcpRevoked = true;
      done.push("MCP access");
      await writeAudit(actor, "MCP_ADMIN_DISABLED", "clerk_user", account.id, {
        mcpAdmin: false,
        targetEmail: result.account.email,
        source: "delete-person",
      });
    }
    // The MCP call returns the account's current metadata. A site-admin grant
    // that landed after our read shows here; stop rather than report a
    // deletion that left them a site admin, and don't list site admin as
    // removed when it is back.
    if (result.account.role === SITE_ADMIN_ROLE) {
      return stopped(
        "site admin",
        "another admin made them a site admin during this deletion.",
        done.filter((item) => item !== "site admin"),
        siteAdminRevoked ? " Site admin was removed, then another admin restored it." : ""
      );
    }
  }

  let removedRoles = 0;
  for (const membership of targets) {
    let result: Awaited<ReturnType<typeof removeEventTeamMember>>;
    try {
      // By row id: the role this delete selected, never another person's row
      // whose email differs only in letter case. And only while the row is
      // still linked as it was read: an invitation that has since been linked
      // to an account is left in place and reported.
      result = await removeMembershipWithAudit(
        actor,
        {
          eventId: membership.eventId,
          email: membership.email,
          memberId: membership.memberId,
          expectedUserId: membership.userId,
        },
        { source: "delete-person" }
      );
    } catch (error) {
      logError("Users & roles delete membership failed", error, {
        scope: "users-and-roles",
      });
      // removeEventTeamMember returns normally once its removal commits, so a
      // throw means this request can't confirm one. Count and audit nothing.
      return stopped(
        `the ${membership.eventName} role`,
        "the database write failed or couldn't be confirmed. Check the event's Team page."
      );
    }
    if (!result.ok) {
      // The event was deleted since the read; its roles went with it.
      if (result.error === EVENT_NOT_FOUND) continue;
      return stopped(`the ${membership.eventName} role`, result.error);
    }
    if (result.ownerChanged) {
      linkedElsewhere.push(membership);
      continue;
    }
    touchedPaths.push(teamPath(result.event.slug));
    // Removing by id, `removed: false` means the row is no longer ACTIVE:
    // another admin removed it since the read. That role is already gone.
    if (!result.removed) continue;
    removedRoles += 1;
    done.push(`${result.event.name} role`);
  }

  afterWrite(touchedPaths);
  const leftNote =
    linkedElsewhere.length > 0
      ? ` Left in place: ${linkedElsewhere
          .map((membership) => `the ${membership.eventName} role`)
          .join(", ")} addressed to ${linkedElsewhere[0].email}, which ${
          linkedElsewhere.length === 1 ? "is" : "are"
        } linked to another account; remove ${
          linkedElsewhere.length === 1 ? "it" : "them"
        } from the event's Team page if ${linkedElsewhere.length === 1 ? "it" : "they"} should go.`
      : "";
  if (done.length === 0) {
    return { success: true, message: `${who} had no access left to remove.${leftNote}` };
  }

  const parts: string[] = [];
  if (siteAdminRevoked) parts.push("site admin");
  if (mcpRevoked) parts.push("MCP access");
  if (removedRoles > 0) parts.push(pluralize(removedRoles, "event role", "event roles"));
  return {
    success: true,
    message: `Deleted ${who} from Users & roles (removed ${parts.join(", ")}). Their sign-in account was not deleted.${leftNote}`,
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
