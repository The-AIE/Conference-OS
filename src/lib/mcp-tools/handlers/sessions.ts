/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma, SessionType } from "@prisma/client";
import { prisma } from "../../db";
import { eventInScope, type McpAuthContext } from "../../mcp-acl";
import {
  assertSessionRoomPlacement,
  ScheduleMutationError,
  validateSessionRelations,
} from "../../schedule-service";
import { writeSessionPrimaryWithLineupSync } from "../../session-speaker-service";
import { updateSessionRowFromProgrammaticWrite } from "../../session-publish-guard";
import { audit, buildPatch, optDate, reqStr, SESSION_TYPES, str } from "../_shared";
import { SPEAKER_FIELDS } from "./speakers";

function rethrowSchedulePlacement(error: unknown): never {
  if (error instanceof ScheduleMutationError) {
    throw new Error(error.message);
  }
  throw error;
}

export async function createSession(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) {
  const evId = eventId ?? reqStr(params, "eventId");
  const title = reqStr(params, "title");
  const startTime = optDate(params.startTime);
  const endTime = optDate(params.endTime);
  if (!startTime || !endTime) throw new Error("startTime and endTime (ISO dates) are required");

  const sessionType = str(params.sessionType);
  if (sessionType && !(SESSION_TYPES as readonly string[]).includes(sessionType)) {
    throw new Error(`Invalid sessionType. One of: ${SESSION_TYPES.join(", ")}`);
  }

  const trackId = str(params.trackId);
  const roomId = str(params.roomId);
  await validateSessionRelations(evId, { trackId, roomId });
  try {
    await assertSessionRoomPlacement({
      eventId: evId,
      candidateId: `new:${evId}:${startTime.toISOString()}`,
      roomId: roomId ?? null,
      startTime,
      endTime,
      speakerName: str(params.speakerName) ?? null,
      sessionType: ((sessionType as (typeof SESSION_TYPES)[number]) ?? "TALK") as SessionType,
      title,
    });
  } catch (error) {
    rethrowSchedulePlacement(error);
  }

  const created = await prisma.session.create({
    data: {
      eventId: evId,
      title,
      startTime,
      endTime,
      description: str(params.description),
      speakerName: str(params.speakerName),
      speakerTitle: str(params.speakerTitle),
      speakerCompany: str(params.speakerCompany),
      speakerBio: str(params.speakerBio),
      sessionType: (sessionType as (typeof SESSION_TYPES)[number]) ?? "TALK",
      trackId,
      roomId,
      isPublished: typeof params.isPublished === "boolean" ? params.isPublished : false,
    },
    select: { id: true, title: true, startTime: true, endTime: true, isPublished: true },
  });
  await audit(ctx, "MCP_CREATE_SESSION", "session", created.id, { eventId: evId, title });
  return created;
}

export async function updateSession(params: Record<string, unknown>, ctx: McpAuthContext) {
  const sessionId = reqStr(params, "sessionId");
  const existing = await prisma.session.findUnique({
    where: { id: sessionId },
    select: {
      eventId: true,
      roomId: true,
      startTime: true,
      endTime: true,
      speakerName: true,
      sessionType: true,
      capacityOverride: true,
      title: true,
    },
  });
  if (!existing) throw new Error("Session not found");
  if (!eventInScope(ctx, existing.eventId)) {
    throw new Error("Session is outside this API key's event scope");
  }
  const patch = buildPatch(params, {
    title: (v) => str(v),
    description: (v) => str(v),
    startTime: (v) => optDate(v),
    endTime: (v) => optDate(v),
    isPublished: (v) => (typeof v === "boolean" ? v : undefined),
    sessionType: (v) => {
      const s = str(v);
      if (s && !(SESSION_TYPES as readonly string[]).includes(s)) {
        throw new Error(`Invalid sessionType. One of: ${SESSION_TYPES.join(", ")}`);
      }
      return s;
    },
    trackId: (v) => str(v),
    roomId: (v) => str(v),
    slidesUrl: (v) => str(v),
    recordingUrl: (v) => str(v),
    ...SPEAKER_FIELDS,
  });
  if (Object.keys(patch).length === 0) throw new Error("No updatable session fields provided");

  const nextRoomId =
    patch.roomId !== undefined ? (patch.roomId as string) : existing.roomId;
  const nextStart =
    patch.startTime !== undefined ? (patch.startTime as Date) : existing.startTime;
  const nextEnd =
    patch.endTime !== undefined ? (patch.endTime as Date) : existing.endTime;
  const nextSpeaker =
    patch.speakerName !== undefined
      ? (patch.speakerName as string)
      : existing.speakerName;
  const nextType =
    patch.sessionType !== undefined
      ? (patch.sessionType as SessionType)
      : existing.sessionType;
  const nextCapacity =
    patch.capacityOverride !== undefined
      ? (patch.capacityOverride as number | null)
      : existing.capacityOverride;
  const nextTitle = patch.title !== undefined ? (patch.title as string) : existing.title;

  await validateSessionRelations(existing.eventId, {
    trackId: patch.trackId !== undefined ? (patch.trackId as string) : undefined,
    roomId: nextRoomId,
  });
  try {
    await assertSessionRoomPlacement({
      eventId: existing.eventId,
      candidateId: sessionId,
      roomId: nextRoomId,
      startTime: nextStart,
      endTime: nextEnd,
      speakerName: nextSpeaker,
      sessionType: nextType,
      capacityOverride: nextCapacity,
      title: nextTitle,
    });
  } catch (error) {
    rethrowSchedulePlacement(error);
  }

  // Clear the account link atomically when the primary speaker changes, and synchronize the primary
  // lineup row when speaker fields change.
  const updated = await writeSessionPrimaryWithLineupSync(
    sessionId,
    patch.speakerName as string | undefined,
    patch,
    (tx, clearLink) =>
      updateSessionRowFromProgrammaticWrite(tx, sessionId,
        { ...(patch as Prisma.SessionUncheckedUpdateManyInput), ...clearLink }, patch.isPublished === true,
        { id: true, title: true, isPublished: true, startTime: true, endTime: true }),
  );
  await audit(ctx, "MCP_UPDATE_SESSION", "session", sessionId, {
    eventId: existing.eventId,
    patch,
  });
  return updated;
}
