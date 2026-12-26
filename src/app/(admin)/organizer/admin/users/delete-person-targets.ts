/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createHash } from "node:crypto";
import { accessEmailKey, SITE_ADMIN_ROLE, type AccessAccount, type AccessMembership } from "@/lib/access-directory";
import { listActiveAccessMembershipsFor } from "@/lib/access-directory-server";
import { findUserIdsWithVerifiedEmail } from "@/lib/identity/provider";
import { normalizeEmailAddress } from "@/lib/identity/verified-emails";
import { logError } from "@/lib/logger";
import { getAccessAccount } from "@/lib/mcp-admin-users";

export type DeleteMemberships = {
  targets: AccessMembership[];
  /** Roles on these emails linked to another account: reported, never removed. */
  linkedElsewhere: AccessMembership[];
  /** Invitations at an email more than one account has verified: reported, never removed. */
  sharedEmail: AccessMembership[];
  /**
   * Invitations at the account's email when the owner lookup didn't return
   * this account (no owner, or only others): reported, never removed.
   */
  unconfirmedEmail: AccessMembership[];
  /**
   * Roles Delete had already handled that the final read found active and
   * still this person's: another admin added them back during the deletion.
   * Reported, not removed again.
   */
  restored?: AccessMembership[];
};

type EmailOwnership = { email: string | null; owner: "only" | "shared" | "unconfirmed" };

/** The account's verified primary email and whether it is the one account that verified it. */
async function verifiedEmailOwnership(userId: string): Promise<EmailOwnership> {
  const account = await getAccessAccount(userId);
  const email = normalizeEmailAddress(account?.verifiedPrimaryEmail ?? null);
  if (!email) return { email: null, owner: "unconfirmed" };
  const owners = await findUserIdsWithVerifiedEmail(email);
  if (owners.length === 1 && owners[0] === userId) return { email, owner: "only" };
  return { email, owner: owners.length > 1 && owners.includes(userId) ? "shared" : "unconfirmed" };
}

/**
 * The event roles Delete removes, read from the database rather than trusted
 * from the page, so a role granted after the page loaded is removed too.
 *
 * For an account: rows carrying its user id, plus unlinked rows addressed to
 * its verified primary email. The email is read here, after the guards ran,
 * not taken from the page; recheckInvitationOwner reads it again after the
 * account writes, just before the first invitation is removed. Invitations
 * are included only when this account is the one account that has verified
 * that address, the rule the page groups by (groupAccess); otherwise they
 * show on their own row and are reported here. Throws when either read
 * fails, so the caller stops before writing.
 *
 * For an invitation-only row: the unlinked rows addressed to the emails it
 * was shown with.
 *
 * Only this person's candidate rows are read: by user id, and by a literal
 * trimmed, lowercased email match (never Prisma's ILIKE-backed filter).
 */
export async function currentDeleteMemberships(
  userId: string | null,
  invitationKeys: Set<string>
): Promise<DeleteMemberships> {
  let emailKeys = invitationKeys;
  const reported = new Map<string, "shared" | "unconfirmed">();
  if (userId !== null) {
    emailKeys = new Set<string>();
    const { email, owner } = await verifiedEmailOwnership(userId);
    if (email && owner === "only") emailKeys.add(email);
    else if (email) reported.set(email, owner === "shared" ? "shared" : "unconfirmed");
  }

  const found: DeleteMemberships = { targets: [], linkedElsewhere: [], sharedEmail: [], unconfirmedEmail: [] };
  const emails = [...emailKeys, ...reported.keys()];
  for (const membership of await listActiveAccessMembershipsFor({ userId, emails })) {
    const key = accessEmailKey(membership.email);
    if (userId !== null && membership.userId === userId) found.targets.push(membership);
    else if (!emailKeys.has(key) && !reported.has(key)) continue;
    else if (membership.userId !== null) found.linkedElsewhere.push(membership);
    else if (emailKeys.has(key)) found.targets.push(membership);
    else if (reported.get(key) === "shared") found.sharedEmail.push(membership);
    else found.unconfirmedEmail.push(membership);
  }
  return found;
}

/**
 * Just before Delete removes an account's unlinked invitations (after the
 * site-admin and MCP writes), confirm their address still belongs only to
 * that account. An invitation whose address changed hands meanwhile moves
 * from targets to the reported lists and is left in place; so does every
 * unlinked one when the check itself can't be read. Rows linked by user id
 * stay targets either way.
 *
 * Before an invitation is dropped for its address, its current link is read
 * again: one that this account has linked since (it signed in) is this
 * account's role whatever its address now says, so it stays a target, and
 * the write then requires that link. If that read
 * fails, the invitation is left in place and reported like the rest.
 *
 * An invitation selection set aside for its address (shared, or not
 * confirmed as this account's) is read again the same way: if this account
 * has linked it since, it becomes a target and its write requires that link. Still unlinked, or linked to someone else, it
 * stays in place and reported.
 *
 * `only` limits the check to those invitations: once a removal has run,
 * Delete checks the invitations still to go again before removing the next
 * one, since another account can verify the address meanwhile.
 */
export async function recheckInvitationOwner(
  userId: string,
  found: DeleteMemberships,
  only?: readonly AccessMembership[]
): Promise<void> {
  const unlinked = found.targets.filter(
    (membership) => membership.userId === null && (!only || only.includes(membership))
  );
  // Invitations selection set aside (an address shared or not confirmed as
  // this account's): one this account has linked since is its role now, so
  // it becomes a target whose write requires that link. Checked once, after the account writes.
  const setAside = only
    ? []
    : [...found.sharedEmail, ...found.unconfirmedEmail].filter((membership) => membership.userId === null);
  if (unlinked.length === 0 && setAside.length === 0) return;
  let dropping: AccessMembership[] = [];
  let ownership: EmailOwnership = { email: null, owner: "unconfirmed" };
  if (unlinked.length > 0) {
    try {
      ownership = await verifiedEmailOwnership(userId);
    } catch {
      // Unread: no address counts as this account's, so every one is left.
    }
    dropping = unlinked.filter(
      (membership) => !(ownership.owner === "only" && accessEmailKey(membership.email) === ownership.email)
    );
  }
  if (dropping.length === 0 && setAside.length === 0) return;

  let linkedNow = new Set<string>();
  try {
    const rows = await listActiveAccessMembershipsFor({ userId, emails: [] });
    linkedNow = new Set(rows.filter((row) => row.userId === userId).map((row) => row.memberId));
  } catch {
    // Can't tell whether any of them linked to this account: leave them all.
  }
  for (const membership of dropping) {
    const index = found.targets.indexOf(membership);
    if (linkedNow.has(membership.memberId)) {
      found.targets[index] = { ...membership, userId };
      continue;
    }
    found.targets.splice(index, 1);
    const shared = ownership.owner === "shared" && accessEmailKey(membership.email) === ownership.email;
    (shared ? found.sharedEmail : found.unconfirmedEmail).push(membership);
  }
  for (const membership of setAside) {
    if (!linkedNow.has(membership.memberId)) continue;
    const list = found.sharedEmail.includes(membership) ? found.sharedEmail : found.unconfirmedEmail;
    list.splice(list.indexOf(membership), 1);
    found.targets.push({ ...membership, userId });
  }
}

/**
 * Whether the acting admin has verified any of these invitation addresses:
 * they may have since the page loaded, which makes an invitation-only row
 * their own, so Delete refuses it. An address nobody has verified stays
 * removable. "unread" when an owner lookup fails, which Delete also refuses.
 */
export async function addressesVerifiedBy(
  actorId: string,
  emailKeys: Iterable<string>
): Promise<boolean | "unread"> {
  try {
    for (const key of emailKeys) {
      if ((await findUserIdsWithVerifiedEmail(key)).includes(actorId)) return true;
    }
    return false;
  } catch {
    return "unread";
  }
}

/**
 * For an invitation-only Delete, just before an unlinked row is removed: why
 * it must not be, if the acting admin has verified its address by now (or
 * that can't be read), else null.
 */
export async function ownInvitationError(actorId: string, membership: AccessMembership): Promise<string | null> {
  const own = await addressesVerifiedBy(actorId, [accessEmailKey(membership.email)]);
  if (own === "unread") return "Delete couldn't confirm whose invitation it is";
  return own ? "that address is now verified on your account, and you can't delete your own access" : null;
}

/**
 * After Delete has gone through every selected role: the account's roles it
 * hasn't handled that are still active and still this person's, read once
 * more. That is a row now linked to the account (an invitation set aside for
 * its address that they have linked since, or a role granted during the
 * request), and an unlinked invitation at the primary address the account
 * has verified by now when it is the one account that verified it, including
 * an address that changed during the request. Each joins `found.targets` (and leaves the reported lists) and
 * is returned for Delete to remove under the same guards. An invitation at
 * that address that isn't this account's alone is reported instead. Null
 * when a read fails: nothing changes, and Delete stops with a message saying
 * it couldn't check (r4697201329).
 */
export async function lateDeleteTargets(
  userId: string,
  found: DeleteMemberships,
  handled: readonly AccessMembership[]
): Promise<AccessMembership[] | null> {
  let email: string | null;
  let owner: EmailOwnership["owner"];
  let rows: AccessMembership[];
  try {
    ({ email, owner } = await verifiedEmailOwnership(userId));
    // The current primary address, and the addresses of the roles reported
    // so far, so a reported role's new link is seen.
    const reportedEmails = [...found.sharedEmail, ...found.unconfirmedEmail, ...found.linkedElsewhere].map(
      (membership) => accessEmailKey(membership.email)
    );
    const emails = [...new Set([...(email ? [email] : []), ...reportedEmails])];
    rows = await listActiveAccessMembershipsFor({ userId, emails });
  } catch (error) {
    logError("Users & roles delete final read failed", error, { scope: "users-and-roles" });
    return null;
  }
  // A role a check set aside, or found linked to someone else, was never
  // removed, so it is looked at again like any other. One handled earlier and active again was
  // added back by another admin: reported, not removed again. Reported roles the read no longer finds are gone, and the
  // rest are reported for what the read shows now (r4697201345).
  const lists = [found.sharedEmail, found.unconfirmedEmail, found.linkedElsewhere];
  const revisit = new Set(lists.flat().map((membership) => membership.memberId));
  const handledIds = new Set(handled.map((membership) => membership.memberId).filter((id) => !revisit.has(id)));
  const active = new Set(rows.map((row) => row.memberId));
  const unreport = (memberId: string) => {
    for (const list of lists) {
      const index = list.findIndex((membership) => membership.memberId === memberId);
      if (index >= 0) list.splice(index, 1);
    }
  };
  for (const id of revisit) if (!active.has(id)) unreport(id);
  const isAtAddress = (row: AccessMembership) => email !== null && accessEmailKey(row.email) === email;
  const report = (row: AccessMembership) => {
    unreport(row.memberId);
    if (row.userId !== null) found.linkedElsewhere.push(row);
    else (isAtAddress(row) && owner === "shared" ? found.sharedEmail : found.unconfirmedEmail).push(row);
  };
  const late: AccessMembership[] = [];
  for (const row of rows) {
    const theirs = row.userId === userId || (row.userId === null && isAtAddress(row) && owner === "only");
    if (handledIds.has(row.memberId)) {
      // Added back: still theirs is reported as added back; linked to
      // another account, or an invitation at their address that isn't theirs
      // alone, is reported for what it is (r4697201361, r4697776117).
      if (theirs) (found.restored ??= []).push(row);
      else if (row.userId !== null || isAtAddress(row)) report(row);
      continue;
    }
    if (theirs) {
      unreport(row.memberId);
      late.push(row);
    } else if (revisit.has(row.memberId) || isAtAddress(row)) {
      report(row);
    }
  }
  // The read's row replaces any entry Delete already had for the same role,
  // so its removal goes by the link the read found (r4697201371).
  const lateIds = new Set(late.map((membership) => membership.memberId));
  found.targets = found.targets.filter((membership) => !lateIds.has(membership.memberId));
  found.targets.push(...late);
  return late;
}

/**
 * Invitation-only Delete has no account to sweep by. Read its invitations
 * once more after the removals: one this request removed that is active
 * again was added back by another admin, and is reported, not removed.
 * Returns true when that read fails, so Delete reports the check as failed.
 */
export async function reportRestoredInvitations(
  invitationKeys: ReadonlySet<string>,
  removedMemberIds: ReadonlySet<string>,
  found: DeleteMemberships
): Promise<boolean> {
  try {
    const after = await currentDeleteMemberships(null, new Set(invitationKeys));
    const active = [...after.targets, ...after.linkedElsewhere, ...after.sharedEmail, ...after.unconfirmedEmail];
    const restored = active.filter((m) => removedMemberIds.has(m.memberId));
    if (restored.length > 0) found.restored = [...(found.restored ?? []), ...restored];
    return false;
  } catch (error) {
    logError("Users & roles delete invitation recheck failed", error, { scope: "users-and-roles" });
    return true;
  }
}

/** " Left in place: …" for the roles Delete reported rather than removed, or "". */
export function leftInPlaceNote(
  { linkedElsewhere, sharedEmail, unconfirmedEmail, restored = [] }: DeleteMemberships,
  who = "this person"
): string {
  const notes: string[] = [];
  const one = (list: AccessMembership[], single: string, many: string) => (list.length === 1 ? single : many);
  // One clause per address, so each role is listed beside its own address.
  const byAddress = (list: AccessMembership[], why: (group: AccessMembership[]) => string) => {
    const groups = new Map<string, AccessMembership[]>();
    for (const membership of list) {
      const key = accessEmailKey(membership.email);
      groups.set(key, [...(groups.get(key) ?? []), membership]);
    }
    for (const group of groups.values()) {
      const roles = group.map((membership) => `the ${membership.eventName} role`).join(", ");
      notes.push(`${roles} addressed to ${group[0].email}, which ${why(group)}`);
    }
  };
  byAddress(linkedElsewhere, (group) => `${one(group, "is", "are")} linked to another account`);
  byAddress(sharedEmail, () => "more than one account has verified");
  byAddress(unconfirmedEmail, () => `Delete couldn't confirm still belongs to ${who}`);
  for (const membership of restored) {
    notes.push(`the ${membership.eventName} role, which another admin added back during this deletion`);
  }
  if (notes.length === 0) return "";
  const all = [...linkedElsewhere, ...sharedEmail, ...unconfirmedEmail, ...restored];
  return ` Left in place: ${notes.join("; ")}; remove ${one(all, "it", "them")} from the event's Team page if ${one(all, "it", "they")} should go.`;
}

/**
 * A digest of the access Delete would remove, issued by the preview and sent
 * back on confirm. Delete recomputes it from fresh reads before any write and
 * refuses when it differs, so a grant added or removed after the confirm step
 * is shown is never removed without a new confirmation.
 */
export function deletePreviewVersion(
  userId: string | null,
  invitationKeys: ReadonlySet<string>,
  account: Pick<AccessAccount, "role" | "mcpAdmin"> | null,
  found: DeleteMemberships
): string {
  // The role is part of the inventory: a listed row whose role changed since
  // the preview is changed access, so it needs a new confirmation.
  const ids = (rows: readonly AccessMembership[]) => rows.map((row) => `${row.memberId}:${row.role}`).sort();
  const inventory = {
    userId,
    invitationKeys: [...invitationKeys].sort(),
    siteAdmin: account?.role === SITE_ADMIN_ROLE,
    mcpAdmin: account?.mcpAdmin === true,
    targets: ids(found.targets),
    linkedElsewhere: ids(found.linkedElsewhere),
    sharedEmail: ids(found.sharedEmail),
    unconfirmedEmail: ids(found.unconfirmedEmail),
  };
  return createHash("sha256").update(JSON.stringify(inventory)).digest("hex").slice(0, 32);
}

/** Event names of the roles Delete reports rather than removes, for the confirm step. */
export function keptEventNames({ linkedElsewhere, sharedEmail, unconfirmedEmail }: DeleteMemberships): string[] {
  return [...linkedElsewhere, ...sharedEmail, ...unconfirmedEmail].map(({ eventName }) => eventName);
}

/** The left-in-place note, plus events whose removal committed without its activity entry. */
export function deleteNotes(found: DeleteMemberships, who: string, unlogged: string[]): string {
  const note = leftInPlaceNote(found, who);
  return unlogged.length > 0 ? note + " The activity entry was not written for: " + unlogged.join(", ") + "." : note;
}
