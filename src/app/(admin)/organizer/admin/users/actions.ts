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

import {
  authorizeSiteAdmin,
  forbidden,
  failure,
  accountLabel,
  writeAudit,
  afterWrite,
  grantSiteAdmin,
  siteAdminRevocationGuardError,
  revokeSiteAdminWithAudit,
  parseMemberId,
  INVALID_MEMBER_ID,
  teamPath,
  removeMembershipWithAudit,
  operatorAuthorityError,
  readAccountAccessAfterDelete,
  pluralize,
  USERS_AND_ROLES_PATH,
} from "./users-and-roles-support";
import { revalidatePath } from "next/cache";
import { requireSiteAdmin } from "@/lib/event-permission";
import { logError } from "@/lib/logger";
import { findUserIdsWithVerifiedEmail } from "@/lib/identity/provider";
import {
  getAccessAccount,
  setUserMcpAdmin,
} from "@/lib/mcp-admin-users";
import {
  ACCESS_EVENT_ROLE_LABELS,
  SITE_ADMIN_ROLE,
  isAccessEventRole,
  normalizeOrganizerEmail,
  normalizeSearchQuery,
  parseAccessChoice,
  type AccessAccount,
  type AccessEventRole,
  type AccessMembership,
  type AccessPersonRow,
} from "@/lib/access-directory";
import {
  addressesVerifiedBy,
  currentDeleteMemberships,
  deletePreviewVersion,
  lateDeleteTargets,
  reportRestoredInvitations,
  deleteNotes,
  keptEventNames,
  ownInvitationError,
  recheckInvitationOwner,
  type DeleteMemberships,
} from "./delete-person-targets";
import { parseDeletePersonInput, USER_ID_SHAPE } from "./delete-person-input";
import { invalidateSiteAccessCache, searchAccessDirectory } from "@/lib/access-directory-server";
import type {
  removeEventTeamMember,
} from "@/lib/event-team";
import {
  addEventTeamMember,
  changeEventTeamMemberRole,
} from "@/lib/event-team";

export type UsersAndRolesResult =
  | { success: true; message: string }
  | { success: false; error: string };

export type SearchAccessResult =
  | { success: true; rows: AccessPersonRow[] }
  | { success: false; error: string };

const NEEDS_ACCOUNT_FOR_SITE_ADMIN =
  "They need to sign in once with this email before they can be a site admin.";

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

/** The row id a client names, validated at the boundary. Absent means "find the row by email". */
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
  const roleMemberId = parseMemberId(input?.memberId);
  if (!roleMemberId.ok) return failure(INVALID_MEMBER_ID);

  try {
    const result = await changeEventTeamMemberRole({
      eventId: input?.eventId,
      email: input?.email,
      role: input?.role,
      memberId: roleMemberId.memberId,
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
  const removeMemberId = parseMemberId(input?.memberId);
  if (!removeMemberId.ok) return failure(INVALID_MEMBER_ID);
  if (input?.confirmed !== true) return failure("Confirm this change first.");

  try {
    const result = await removeMembershipWithAudit(actor, {
      eventId: input.eventId,
      email: input.email,
      memberId: removeMemberId.memberId,
    });
    if (!result.ok) return failure(result.error);
    afterWrite([teamPath(result.event.slug)]);
    if (result.removed && result.activityRecorded === false) {
      return failure(`Removed ${result.email} from ${result.event.name}, but the removal couldn't be recorded in the event activity log.`);
    }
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

export type DeletePreviewResult =
  | {
      success: true;
      previewVersion: string;
      /** The access the preview read, which the confirm step lists. */
      access: { siteAdmin: boolean; mcpAdmin: boolean; memberships: { memberId: string; eventName: string; role: AccessEventRole }[]; kept: string[] };
    }
  | { success: false; error: string };

/**
 * Issue the server-side version of the access Delete would remove, for the
 * confirm step. Delete refuses to write unless the same version is sent back
 * and the access still matches it.
 */
export async function previewDeletePersonAction(input: {
  userId?: string | null;
  emails?: string[];
}): Promise<DeletePreviewResult> {
  const siteAdminId = await requireSiteAdmin().catch(() => null);
  if (!siteAdminId) return forbidden();
  const actor = await authorizeSiteAdmin();
  if (!actor?.actorId) return forbidden();
  const parsed = parseDeletePersonInput({ ...(typeof input === "object" && input ? input : {}), confirmed: true, previewVersion: "0".repeat(32) });
  if (!parsed.ok) return failure("Choose a person first.");
  const { userId, invitationKeys } = parsed.request;
  try {
    const account = userId ? await getAccessAccount(userId) : null;
    const found = await currentDeleteMemberships(userId, invitationKeys);
    const memberships = found.targets.map(({ memberId, eventName, role }) => ({ memberId, eventName, role }));
    return {
      success: true,
      previewVersion: deletePreviewVersion(userId, invitationKeys, account, found),
      access: { siteAdmin: account?.role === SITE_ADMIN_ROLE, mcpAdmin: account?.mcpAdmin === true, memberships, kept: keptEventNames(found) },
    };
  } catch (error) {
    logError("Users & roles delete preview failed", error, { scope: "users-and-roles" });
    return failure("Couldn't read their current access. Try again.");
  }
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
  /** The version previewDeletePersonAction issued for the access the confirm step showed. */
  previewVersion?: string;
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
  const { userId, invitationKeys, previewVersion } = parsed.request;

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
  // Bind the confirmation to the preview the operator saw: if the access
  // changed since, nothing is written and they confirm again.
  if (deletePreviewVersion(userId, invitationKeys, account, found) !== previewVersion) {
    return failure("Their access changed since you confirmed. Review it and confirm again. Nothing was changed.");
  }

  const who = accountLabel(account, targets[0]?.email ?? [...invitationKeys][0] ?? userId ?? "this person");
  const done: string[] = [];
  // Events whose removal committed but whose activity entry was not written.
  const unlogged: string[] = [];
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
    return failure(`Couldn't remove ${what} for ${who}: ${reason}${note}${already}${mcpOffNote(completed)}${deleteNotes(found, who, unlogged)} Try again.`);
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
    const operatorError = await operatorAuthorityError(actor.actorId);
    if (operatorError) return stopped("MCP access", operatorError);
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
  const removedMemberIds = new Set<string>();
  // Events whose removal committed but whose activity entry was not written.
  // Whether the address check is stale: a removal ran, or the final read added
  // rows, since it was last read. Before an unlinked invitation then, every
  // invitation still to go is checked again; one set aside is never removed
  // later.
  let ownerCheckStale = false;
  const selected = [...targets];
  // The rows on the confirmed list (removed or left in place). A late row that
  // was one of them only became removable (for example, they linked it while
  // Delete ran); a late row that wasn't is access added after the confirmation.
  const previewedRoles = new Map([...found.targets, ...found.linkedElsewhere, ...found.sharedEmail, ...found.unconfirmedEmail].map((m) => [m.memberId, m.role] as const));
  const currentTarget = (membership: AccessMembership) =>
    found.targets.find((target) => target.memberId === membership.memberId);
  // Then one more read: roles still this person's join the list (r4696390820).
  let swept = !userId;
  // Set when a late row queued by the final read was removed; one more read then checks for restored roles.
  let removedAfterSweep = false;
  let removingLate = false;
  let lateAlreadyGone = false;
  for (let index = 0; index < selected.length || !swept; index += 1) {
    if (index === selected.length) {
      swept = true;
      const late = await lateDeleteTargets(userId as string, found, selected);
      if (!late) return stopped("every role", "the final check for roles still theirs failed", done, " Check the event Team pages.");
      // A role that became theirs after the confirmation was not in the
      // preview: stop before removing it and ask for a new confirmation.
      if (late.some((m) => previewedRoles.get(m.memberId) !== m.role)) {
        return stopped("every role", "their access changed since you confirmed; review it and confirm again", done);
      }
      selected.push(...late);
      removingLate = late.length > 0;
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
    const operatorError = await operatorAuthorityError(actor.actorId);
    if (operatorError) return stopped(`the ${membership.eventName} role`, operatorError);
    const ownError = userId ? null : await ownInvitationError(actor.actorId, membership);
    if (ownError) return stopped(`the ${membership.eventName} role`, ownError);
    // The operator and ownership checks above are Clerk calls that take time:
    // read an unlinked invitation's address owner again right before its write.
    if (userId && membership.userId === null) {
      await recheckInvitationOwner(userId, found, [membership]);
      membership = currentTarget(chosen);
      if (!membership) continue;
    }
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
          expectedRole: membership.role,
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
    // Its role changed since it was selected: not the confirmed grant.
    if (result.roleChanged) return stopped(`the ${membership.eventName} role`, "its role changed since you confirmed; review it and confirm again", done);
    touchedPaths.push(teamPath(result.event.slug));
    // Removing by id, `removed: false` means the row is no longer ACTIVE:
    // another admin removed it since the read. That role is already gone.
    if (!result.removed) { if (removingLate) lateAlreadyGone = true; continue; }
    removedRoles += 1;
    removedMemberIds.add(membership.memberId);
    if (result.activityRecorded === false) unlogged.push(result.event.name);
    if (removingLate) removedAfterSweep = true;
    done.push(`${result.event.name} role`);
  }

  afterWrite(touchedPaths);
  // One more read after late removals, or when a late row was already gone: restored roles and roles still theirs.
  const recheck = userId && (removedAfterSweep || lateAlreadyGone) ? await lateDeleteTargets(userId, found, selected) : [];
  const invitationRecheckFailed = !userId && removedMemberIds.size > 0 ? await reportRestoredInvitations(invitationKeys, removedMemberIds, found) : false;
  const leftNote = deleteNotes(found, who, unlogged);
  const parts: string[] = [];
  if (siteAdminRevoked) parts.push("site admin");
  if (mcpRevoked) parts.push("MCP access");
  if (removedRoles > 0) parts.push(pluralize(removedRoles, "event role", "event roles"));
  // Roles the extra read still finds as theirs were not removed: incomplete.
  if (!recheck || recheck.length > 0 || invitationRecheckFailed) {
    const why = !recheck || invitationRecheckFailed ? "the final check for roles still theirs failed. Check the event Team pages." : `${pluralize(recheck.length, "event role is", "event roles are")} still theirs. Review their access and confirm again if it should go.`;
    return failure(`${done.length === 0 ? `${who}:` : `Removed ${parts.join(", ")} for ${who}, but`} ${why}${leftNote}`);
  }
  // A role this deletion removed that is active again is still theirs, so the
  // deletion is incomplete: report it for review instead of a completion.
  if (found.restored?.length) {
    return failure(`${done.length === 0 ? `${who}:` : `Removed ${parts.join(", ")} for ${who}, but`} the deletion is incomplete.${leftNote} Review their access and confirm again if it should go.`);
  }
  // Terminal check: site admin or MCP access granted while the memberships
  // were being removed means the person still has management access.
  if (account) {
    const after = await readAccountAccessAfterDelete(account.id);
    if (!after) {
      return failure(`${done.length === 0 ? `${who}:` : `Removed ${parts.join(", ")} for ${who}, but`} their site admin and MCP access couldn't be checked afterwards. Check their access.${leftNote}`);
    }
    const back = [after.siteAdmin ? "site admin" : "", after.mcpAdmin ? "MCP access" : ""].filter(Boolean);
    if (back.length > 0) {
      return failure(`${done.length === 0 ? `${who}:` : `Removed ${parts.join(", ")} for ${who}, but`} they still have ${back.join(" and ")}. Review their access and confirm again if it should go.${leftNote}`);
    }
  }
  if (done.length === 0) {
    // An account's MCP clear always writes, and may have removed a grant
    // made after the read, so it never says there was no access to remove.
    const message = mcpCleared
      ? `MCP access is off for ${who}, and no other access was left to remove.`
      : `${who} had no access left to remove.`;
    return { success: true, message: `${message}${leftNote}` };
  }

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
