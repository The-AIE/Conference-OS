/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { SpeakerField } from "../../session-speakers";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db";
import { eventInScope, type McpAuthContext } from "../../mcp-acl";
import { writeSessionPrimaryWithLineupSync } from "../../session-speaker-service";
import { audit, buildPatch, reqStr, str } from "../_shared";

// ═════════════════════════════════════════════════════════
//  SPEAKER-ADMIN TOOLS  (tier: speaker)
// ═════════════════════════════════════════════════════════

const SPEAKER_FIELDS = {
  speakerName: (v: unknown) => str(v),
  speakerTitle: (v: unknown) => str(v),
  speakerCompany: (v: unknown) => str(v),
  speakerBio: (v: unknown) => str(v),
  speakerPhoto: (v: unknown) => str(v),
  speakerXHandle: (v: unknown) => str(v),
  speakerLinkedin: (v: unknown) => str(v),
} as const satisfies Record<SpeakerField, (value: unknown) => string | undefined>;
export { SPEAKER_FIELDS };


export async function updateSpeaker(params: Record<string, unknown>, ctx: McpAuthContext) {
  const sessionId = reqStr(params, "sessionId");
  const existing = await prisma.session.findUnique({
    where: { id: sessionId },
    select: {
      eventId: true,
      speakerName: true,
      speakerTitle: true,
      speakerCompany: true,
      speakerBio: true,
      speakerPhoto: true,
      speakerXHandle: true,
      speakerLinkedin: true,
    },
  });
  if (!existing) throw new Error("Session not found");
  if (!eventInScope(ctx, existing.eventId)) {
    throw new Error("Session is outside this API key's event scope");
  }
  const patch = buildPatch(params, SPEAKER_FIELDS);
  if (Object.keys(patch).length === 0) throw new Error("No speaker fields provided to update");

  // Clear the account link when the primary speaker changes and synchronize the primary lineup row in
  // the same locked transaction.
  const updated = await writeSessionPrimaryWithLineupSync(
    sessionId,
    patch.speakerName as string | undefined,
    patch,
    (tx, clearLink) =>
      tx.session.update({
        where: { id: sessionId },
        data: { ...(patch as Prisma.SessionUpdateInput), ...clearLink },
        select: {
          id: true,
          speakerName: true,
          speakerTitle: true,
          speakerCompany: true,
          speakerBio: true,
          speakerPhoto: true,
          speakerXHandle: true,
          speakerLinkedin: true,
        },
      }),
  );
  await audit(ctx, "MCP_UPDATE_SPEAKER", "session", sessionId, {
    eventId: existing.eventId,
    before: {
      speakerName: existing.speakerName,
      speakerTitle: existing.speakerTitle,
      speakerCompany: existing.speakerCompany,
      speakerBio: existing.speakerBio,
      speakerPhoto: existing.speakerPhoto,
      speakerXHandle: existing.speakerXHandle,
      speakerLinkedin: existing.speakerLinkedin,
    },
    after: updated,
  });
  return updated;
}
