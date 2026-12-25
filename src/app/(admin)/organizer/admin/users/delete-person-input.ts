/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { z } from "zod";
import { accessEmailKey } from "@/lib/access-directory";
import { requiredTrimmedString } from "@/lib/schemas";

/** A Clerk user id as the Users & roles page sends it. */
export const USER_ID_SHAPE = /^[A-Za-z0-9_-]{1,128}$/;
/** Cap on distinct addresses one delete of an invitation-only row may name. */
const DELETE_EMAIL_LIMIT = 50;
/** Cap on raw entries, before they collapse to keys. */
const DELETE_EMAIL_INPUT_LIMIT = 500;

export type DeletePersonRequest = { userId: string | null; invitationKeys: Set<string>; previewVersion: string };

/**
 * The Delete request, validated at the boundary. An account is named by its
 * user id (its roles are then read from the database, and any emails sent
 * with it are ignored); an invitation-only row by the addresses it was shown
 * with, as the keys the page groups by. Those addresses are bounded twice:
 * raw entries, then distinct keys, so case variants of one address count
 * once.
 */
const invitationEmails = z.array(requiredTrimmedString.max(320)).max(DELETE_EMAIL_INPUT_LIMIT);

const deletePersonSchema = z
  .object({
    confirmed: z.literal(true),
    // The digest the server issued for the access the confirm step showed.
    previewVersion: z.string().regex(/^[0-9a-f]{32}$/),
    userId: z.string().regex(USER_ID_SHAPE).nullish(),
    // Checked only for an invitation-only row, so an odd list sent with an
    // account can't block that account's delete.
    emails: z.unknown().optional(),
  })
  .transform(({ userId, emails, previewVersion }, ctx): DeletePersonRequest => {
    if (userId) return { userId, invitationKeys: new Set<string>(), previewVersion };
    const list = invitationEmails.safeParse(emails);
    const invitationKeys = new Set((list.success ? list.data : []).map((email) => accessEmailKey(email)));
    if (invitationKeys.size === 0 || invitationKeys.size > DELETE_EMAIL_LIMIT) {
      ctx.addIssue({ code: "custom", message: "Choose a person first.", path: ["emails"] });
      return z.NEVER;
    }
    return { userId: null, invitationKeys, previewVersion };
  });

/**
 * The parsed request, or which refusal the action answers with: an
 * unconfirmed request (or no request at all) is refused as unconfirmed before
 * anything about the person is judged, as before this used Zod.
 */
export function parseDeletePersonInput(
  input: unknown
): { ok: true; request: DeletePersonRequest } | { ok: false; error: "unconfirmed" | "no-person" } {
  const result = deletePersonSchema.safeParse(input);
  if (result.success) return { ok: true, request: result.data };
  const unconfirmed = result.error.issues.some((issue) => issue.path.length === 0 || issue.path[0] === "confirmed" || issue.path[0] === "previewVersion");
  return { ok: false, error: unconfirmed ? "unconfirmed" : "no-person" };
}
