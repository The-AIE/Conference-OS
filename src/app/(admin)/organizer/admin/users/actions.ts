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
  type AccessMembership,
  type AccessPersonRow,
} from "@/lib/access-directory";
import { SITE_ACCESS_SNAPSHOT_MAX_AGE_MS } from "@/lib/access-directory-snapshot";
import { revokeSiteAdminSerialized } from "./site-admin-revocation";
import {
  addressesVerifiedBy,
  currentDeleteMemberships,
  lateDeleteTargets,
  leftInPlaceNote,
  ownInvitationError,
  recheckInvitationOwner,
  type DeleteMemberships,
} from "./delete-person-targets";
import { parseDeletePersonInput, USER_ID_SHAPE } from "./delete-person-input";
import { invalidateSiteAccessCache, searchAccessDirectory } from "@/lib/access-directory-server";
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
 * Clear site admin, one revocation at a time so two admins revoking each other
 * can't leave none. A real revocation is audited as SITE_ADMIN_REVOKED; a
 * write whose outcome is unknown as SITE_ADMIN_REVOKE_UNCONFIRMED, which
 * records who attempted it without claiming the role changed.
 */
async function revokeSiteAdminWithAudit(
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
  if (!result.ok) {
    // A write that failed in transit may still have landed: drop the cached
    // access state so the page re-reads it rather than showing a stale value.
    if (result.reason === "write-failed") afterWrite();
    return failure(result.error);
  }
  const who = accountLabel(result.account, userId);
  // Every turn-off writes the clear (revoking any grant after the read), so
  // every one is audited with what the read showed; the message reports that.
  await writeAudit(
    actor,
    input.enabled ? "MCP_ADMIN_ENABLED" : "MCP_ADMIN_DISABLED",
    "clerk_user",
    userId,
    {
      mcpAdmin: input.enabled,
      targetEmail: result.account.email,
      ...(input.enabled ? {} : { previousMcpAdmin: result.previousMcpAdmin === true }),
    }
  );
  afterWrite();
  if (!input.enabled && result.previousMcpAdmin === false) {
    // The state now: a grant landing before the clear is cleared too (r4696390795).
    return { success: true, message: `MCP access is off for ${who}.` };
  }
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
  const siteAdminId = await requireSiteAdmin().catch(() => null);
  if (!siteAdminId) return forbidden();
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
  const siteAdminId = await requireSiteAdmin().catch(() => null);
  if (!siteAdminId) return forbidden();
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
  input: { eventId: string; email: string; memberId?: string; expectedUserId?: string | null; orUserId?: string },
  extraDiff: Prisma.InputJsonObject = {}
): Promise<Awaited<ReturnType<typeof removeEventTeamMember>>> {
  const result = await removeEventTeamMember({
    eventId: input.eventId,
    email: input.email,
    memberId: input.memberId,
    expectedUserId: input.expectedUserId,
    orUserId: input.orUserId,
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
  // The listed gate first, as main's other Users & roles actions
  // take it: a non-admin gets Forbidden before anything is read.
  const siteAdminId = await requireSiteAdmin().catch(() => null);
  if (!siteAdminId) return forbidden();
  const actor = await authorizeSiteAdmin();
  if (!actor) return forbidden();
  // Zod at the boundary (delete-person-input.ts). An account's roles are
  // found from its user id and verified email; the emails identify only an
  // invitation-only row.
  const parsed = parseDeletePersonInput(input);
  if (!parsed.ok) {
    return failure(parsed.error === "unconfirmed" ? "Confirm this change first." : "Choose a person first.");
  }
  const { userId, invitationKeys } = parsed.request;

  // Without a known actor the self check can't run, so refuse rather than
  // delete on behalf of nobody.
  if (!actor.actorId) {
    return failure("Couldn't confirm who you are, so nothing was changed. Sign in again and retry.");
  }
  if (userId && actor.actorId === userId) {
    return failure("You can't delete your own access. Ask another site admin to do it.");
  }
  // An invitation-only row can be the actor's own.
  const own = userId ? false : await addressesVerifiedBy(actor.actorId, invitationKeys);
  if (own === "unread") return failure("Couldn't confirm whose invitations these are, so nothing was changed. Try again.");
  if (own) return failure("You can't delete your own access. Ask another site admin to do it.");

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
    found = await currentDeleteMemberships(userId, invitationKeys);
  } catch (error) {
    logError("Users & roles delete membership read failed", error, {
      scope: "users-and-roles",
    });
    return failure("Couldn't read their current access, so nothing was changed. Try again.");
  }
  const { targets } = found;

  const who = accountLabel(account, targets[0]?.email ?? [...invitationKeys][0] ?? userId ?? "this person");
  const done: string[] = [];
  const touchedPaths: string[] = [];
  // Whether this request wrote, or may have written, anything: caches are
  // dropped then, and "Nothing was changed" is said only when it didn't.
  let wrote = false;
  // The MCP clear wrote, but MCP read as off before it. A grant landing in
  // between was cleared too, so the clear is reported as the state now
  // rather than as nothing removed.
  let mcpCleared = false;
  const mcpOffNote = (completed: string[]) =>
    mcpCleared && !completed.includes("MCP access") ? " MCP access is off." : "";
  const stopped = (what: string, error: string, completed: string[] = done, note = ""): UsersAndRolesResult => {
    if (wrote || done.length > 0) afterWrite(touchedPaths);
    const reason = /[.!?]$/.test(error.trim()) ? error.trim() : `${error.trim()}.`;
    const already = completed.length > 0
      ? ` Already removed: ${completed.join(", ")}.`
      : note || wrote || done.length > 0 ? "" : " Nothing was changed.";
    // Roles already set aside (another account's, or an address Delete
    // couldn't confirm) are listed too, apart from the failed one, so the
    // operator knows they are still there.
    return failure(
      `Couldn't remove ${what} for ${who}: ${reason}${note}${already}${mcpOffNote(completed)}${leftInPlaceNote(found, who)} Try again.`
    );
  };
  const unknownNote = (what: string) => ` Whether ${what} was removed is unknown; check their access.`;

  let siteAdminRevoked = false;
  if (account && revokeSiteAdmin) {
    const result = await revokeSiteAdminWithAudit(actor, account.id, {
      source: "delete-person",
    });
    if (!result.ok) {
      wrote ||= result.unknown;
      return stopped("site admin", result.error, done, result.unknown ? unknownNote("site admin") : "");
    }
    siteAdminRevoked = result.revoked;
    if (result.revoked) {
      wrote = true;
      done.push("site admin");
    }
  }

  let mcpRevoked = false;
  if (account) {
    const result = await setUserMcpAdmin(account.id, false);
    if (!result.ok) {
      const unknown = result.reason === "write-failed"; // the write may have landed
      wrote ||= unknown;
      return stopped("MCP access", result.error, done, unknown ? unknownNote("MCP access") : "");
    }
    wrote = true;
    // Always written, so always audited; listed as removed if it read as on,
    // and reported as off otherwise.
    await writeAudit(actor, "MCP_ADMIN_DISABLED", "clerk_user", account.id, {
      mcpAdmin: false,
      previousMcpAdmin: result.previousMcpAdmin === true,
      targetEmail: result.account.email,
      source: "delete-person",
    });
    if (result.previousMcpAdmin) {
      mcpRevoked = true;
      done.push("MCP access");
    } else {
      mcpCleared = true;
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

  // The account writes above took time: confirm the address still selects
  // only this account's invitations before removing any of them.
  if (userId) await recheckInvitationOwner(userId, found);

  let removedRoles = 0;
  // Whether the address check is stale: a removal ran, or the final read added
  // rows, since it was last read. Before an unlinked invitation then, every
  // invitation still to go is checked again; one set aside is never removed
  // later.
  let ownerCheckStale = false;
  const selected = [...targets];
  const currentTarget = (membership: AccessMembership) =>
    found.targets.find((target) => target.memberId === membership.memberId);
  // Then one more read: roles still this person's join the list (r4696390820).
  let swept = !userId;
  for (let index = 0; index < selected.length || !swept; index += 1) {
    if (index === selected.length) {
      swept = true;
      const late = await lateDeleteTargets(userId as string, found, selected);
      if (!late) return stopped("every role", "the final check for roles still theirs failed", done, " Check the event Team pages.");
      selected.push(...late);
      ownerCheckStale = true;
      if (index === selected.length) break;
    }
    const chosen = selected[index];
    let membership = currentTarget(chosen);
    // Set aside by an earlier check: left in place, reported.
    if (!membership) continue;
    if (userId && membership.userId === null && ownerCheckStale) {
      const remaining = selected
        .slice(index)
        .map(currentTarget)
        .filter((target): target is AccessMembership => target?.userId === null);
      await recheckInvitationOwner(userId, found, remaining);
      ownerCheckStale = false;
      membership = currentTarget(chosen);
      // Its address changed hands or couldn't be read: left in place, reported.
      if (!membership) continue;
    }
    ownerCheckStale = true;
    const ownError = userId ? null : await ownInvitationError(actor.actorId, membership);
    if (ownError) return stopped(`the ${membership.eventName} role`, ownError);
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
          ...(userId ? { orUserId: userId } : {}),
        },
        { source: "delete-person" }
      );
    } catch (error) {
      logError("Users & roles delete membership failed", error, {
        scope: "users-and-roles",
      });
      // removeEventTeamMember returns once its removal commits, so a throw
      // leaves this unknown: count and audit nothing, but refresh the views.
      wrote = true;
      touchedPaths.push(teamPath(membership.eventSlug));
      return stopped(
        `the ${membership.eventName} role`,
        "the database write failed",
        done,
        " Whether that role was removed is unknown; check the event's Team page."
      );
    }
    if (!result.ok) {
      // The event was deleted since the read; its roles went with it.
      if (result.code === "event-not-found") continue;
      return stopped(`the ${membership.eventName} role`, result.error);
    }
    if (result.ownerChanged) {
      found.linkedElsewhere.push(membership);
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
  const leftNote = leftInPlaceNote(found, who);
  if (done.length === 0) {
    // An account's MCP clear always writes, and may have removed a grant
    // made after the read, so it never says there was no access to remove.
    const message = mcpCleared
      ? `MCP access is off for ${who}, and no other access was left to remove.`
      : `${who} had no access left to remove.`;
    return { success: true, message: `${message}${leftNote}` };
  }

  const parts: string[] = [];
  if (siteAdminRevoked) parts.push("site admin");
  if (mcpRevoked) parts.push("MCP access");
  if (removedRoles > 0) parts.push(pluralize(removedRoles, "event role", "event roles"));
  return {
    success: true,
    message: `Deleted ${who} from Users & roles (removed ${parts.join(", ")}).${mcpOffNote(done)} Their sign-in account was not deleted.${leftNote}`,
  };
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
