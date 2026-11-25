/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db";
import { eventInScope, type McpAuthContext } from "../../mcp-acl";
import { buildSegmentRegistrationWhere } from "../../segments";
import { clampSegmentSampleSize, MAX_SEGMENT_SAMPLE, reqStr, str } from "../_shared";

/**
 * List SavedSegments for an event (id, name, updatedAt). Read-only.
 * Event scoping is enforced by authorizeToolCall before this runs; event-scoped
 * keys inherit their event when eventId is omitted.
 */

export async function listSavedSegments(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const eid = eventId ?? reqStr(params, "eventId");

  const event = await prisma.event.findUnique({
    where: { id: eid },
    select: { id: true },
  });
  if (!event) throw new Error("Event not found");

  const segments = await prisma.savedSegment.findMany({
    where: { eventId: eid },
    select: {
      id: true,
      name: true,
      updatedAt: true,
    },
    orderBy: { updatedAt: "desc" },
  });

  return {
    eventId: eid,
    segments: segments.map((s) => ({
      id: s.id,
      name: s.name,
      updatedAt: s.updatedAt.toISOString(),
    })),
  };
}

/**
 * Evaluate a SavedSegment (or inline dry-run definition) via #423's
 * buildSegmentRegistrationWhere / compileSegmentFilter only. Always returns
 * match count; sample is clamped to MAX_SEGMENT_SAMPLE (≤50) so agents cannot
 * dump large PII sets in one call.
 */

export async function evaluateSavedSegment(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) {
  const segmentId =
    typeof params.segmentId === "string" && params.segmentId
      ? params.segmentId
      : undefined;
  const hasInline = params.definition !== undefined && params.definition !== null;
  const sampleSize = clampSegmentSampleSize(params.sampleSize);

  if (!segmentId && !hasInline) {
    throw new Error("Provide segmentId or an inline definition");
  }
  if (segmentId && hasInline) {
    throw new Error("Provide either segmentId or definition, not both");
  }

  let resolvedEventId: string;
  let definition: unknown;
  let resolvedSegmentId: string | null = null;
  let segmentName: string | null = null;

  if (segmentId) {
    const segment = await prisma.savedSegment.findUnique({
      where: { id: segmentId },
      select: {
        id: true,
        name: true,
        eventId: true,
        definition: true,
      },
    });
    if (!segment) throw new Error("Segment not found");
    if (!eventInScope(ctx, segment.eventId)) {
      throw new Error("Segment is outside this API key's event scope");
    }
    // Explicit eventId (from args or key inheritance) must match the segment.
    if (eventId && eventId !== segment.eventId) {
      throw new Error("Segment does not belong to the given eventId");
    }
    const paramEventId = str(params.eventId);
    if (paramEventId && paramEventId !== segment.eventId) {
      throw new Error("Segment does not belong to the given eventId");
    }

    resolvedEventId = segment.eventId;
    definition = segment.definition;
    resolvedSegmentId = segment.id;
    segmentName = segment.name;
  } else {
    const eid = eventId ?? str(params.eventId) ?? null;
    if (!eid) {
      throw new Error("eventId is required when using an inline definition");
    }
    if (!eventInScope(ctx, eid)) {
      throw new Error("Event is outside this API key's event scope");
    }
    resolvedEventId = eid;
    definition = params.definition;
  }

  let where: Prisma.RegistrationWhereInput;
  try {
    where = buildSegmentRegistrationWhere(resolvedEventId, definition);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid segment definition";
    throw new Error(`Invalid segment definition: ${message}`);
  }

  const count = await prisma.registration.count({ where });

  let sample: Array<{ id: string; email: string }> = [];
  if (sampleSize > 0) {
    sample = await prisma.registration.findMany({
      where,
      select: { id: true, email: true },
      take: sampleSize,
      orderBy: { createdAt: "asc" },
    });
  }

  return {
    eventId: resolvedEventId,
    segmentId: resolvedSegmentId,
    segmentName,
    count,
    sampleSize: sample.length,
    sampleMax: MAX_SEGMENT_SAMPLE,
    sample,
  };
}
