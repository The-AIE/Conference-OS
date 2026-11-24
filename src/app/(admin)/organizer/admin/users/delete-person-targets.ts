/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { accessEmailKey, type AccessMembership } from "@/lib/access-directory";
import { listActiveAccessMembershipsFor } from "@/lib/access-directory-server";
import { findUserIdsWithVerifiedEmail } from "@/lib/identity/provider";
import { normalizeEmailAddress } from "@/lib/identity/verified-emails";
import { getAccessAccount } from "@/lib/mcp-admin-users";

export type DeleteMemberships = {
  targets: AccessMembership[];
  /** Roles on these emails linked to another account: reported, never removed. */
  linkedElsewhere: AccessMembership[];
  /** Invitations at an email more than one account has verified: reported, never removed. */
  sharedEmail: AccessMembership[];
};

/**
 * The event roles Delete removes, read from the database rather than trusted
 * from the page, so a role granted after the page loaded is removed too.
 *
 * For an account: rows carrying its user id, plus unlinked rows addressed to
 * its verified primary email. The email is read again here, just before the
 * first write, not taken from the read before the guards ran, so a changed
 * address can't select another person's invitation. Invitations are included
 * only when this account is the one account that has verified that address,
 * the rule the page groups by (groupAccess); otherwise they show on their own
 * row and are reported here. Throws when either read fails, so the caller
 * stops before writing.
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
  const sharedKeys = new Set<string>();
  if (userId !== null) {
    emailKeys = new Set<string>();
    const account = await getAccessAccount(userId);
    const ownEmail = normalizeEmailAddress(account?.verifiedPrimaryEmail ?? null);
    if (ownEmail) {
      const owners = await findUserIdsWithVerifiedEmail(ownEmail);
      if (owners.length === 1 && owners[0] === userId) emailKeys.add(ownEmail);
      else sharedKeys.add(ownEmail);
    }
  }

  const found: DeleteMemberships = { targets: [], linkedElsewhere: [], sharedEmail: [] };
  const emails = [...emailKeys, ...sharedKeys];
  for (const membership of await listActiveAccessMembershipsFor({ userId, emails })) {
    const key = accessEmailKey(membership.email);
    if (userId !== null && membership.userId === userId) found.targets.push(membership);
    else if (!emailKeys.has(key) && !sharedKeys.has(key)) continue;
    else if (membership.userId !== null) found.linkedElsewhere.push(membership);
    else if (emailKeys.has(key)) found.targets.push(membership);
    else found.sharedEmail.push(membership);
  }
  return found;
}

/** " Left in place: …" for the roles Delete reported rather than removed, or "". */
export function leftInPlaceNote({ linkedElsewhere, sharedEmail }: DeleteMemberships): string {
  const notes: string[] = [];
  const roles = (list: AccessMembership[]) =>
    list.map((membership) => `the ${membership.eventName} role`).join(", ");
  const one = (list: AccessMembership[], single: string, many: string) => (list.length === 1 ? single : many);
  if (linkedElsewhere.length > 0) {
    notes.push(
      `${roles(linkedElsewhere)} addressed to ${linkedElsewhere[0].email}, which ${one(linkedElsewhere, "is", "are")} linked to another account`
    );
  }
  if (sharedEmail.length > 0) {
    notes.push(
      `${roles(sharedEmail)} addressed to ${sharedEmail[0].email}, which more than one account has verified`
    );
  }
  if (notes.length === 0) return "";
  const all = [...linkedElsewhere, ...sharedEmail];
  return ` Left in place: ${notes.join("; ")}; remove ${one(all, "it", "them")} from the event's Team page if ${one(all, "it", "they")} should go.`;
}
