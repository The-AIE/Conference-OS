/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "../../db";
import { parseExpectedUpdatedAt, writeEventTravelContent } from "../../event-page-config-write";
import { sanitizeTravelContent } from "../../event-travel-content";
import { type McpAuthContext } from "../../mcp-acl";
import { audit, reqStr } from "../_shared";
import { revalidateEventPage } from "./page-config";

export async function updateEventTravelContentTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) {
  const evId = eventId ?? reqStr(params, "eventId");
  const event = await prisma.event.findUnique({
    where: { id: evId },
    select: {
      id: true,
      slug: true,
      pageConfig: { select: { travelContent: true, updatedAt: true } },
    },
  });
  if (!event) throw new Error("Event not found");

  const hotelsProvided = params.hotels !== undefined;
  const transitProvided = params.transitInfo !== undefined;
  if (!hotelsProvided && !transitProvided) {
    throw new Error("No updatable travel fields provided");
  }
  if (hotelsProvided && !Array.isArray(params.hotels)) {
    throw new Error("hotels must be an array of hotel blocks");
  }
  if (
    transitProvided &&
    params.transitInfo !== null &&
    typeof params.transitInfo !== "string"
  ) {
    throw new Error("transitInfo must be a string or null");
  }

  // PATCH: a transit-only edit keeps the existing hotel blocks and vice versa.
  // Because this is a read-merge-write, the write is pinned to the snapshot we
  // merged from (or to an explicit expectedUpdatedAt, like the admin UI): a
  // concurrent partial edit surfaces as a conflict instead of being undone.
  const existing = event.pageConfig;
  const current = sanitizeTravelContent(existing?.travelContent ?? null);
  const expectedRaw = params.expectedUpdatedAt;
  let expectedUpdatedAt: Date | null;
  if (expectedRaw === undefined) {
    expectedUpdatedAt = existing?.updatedAt ?? null;
  } else if (expectedRaw === null || typeof expectedRaw === "string") {
    expectedUpdatedAt = parseExpectedUpdatedAt(expectedRaw);
  } else {
    throw new Error("expectedUpdatedAt must be an ISO timestamp or null.");
  }
  const { travelContent, updatedAt } = await writeEventTravelContent(
    evId,
    {
      hotels: hotelsProvided ? params.hotels : current.hotels,
      transitInfo: transitProvided ? params.transitInfo : current.transitInfo,
    },
    { expectedUpdatedAt }
  );

  await revalidateEventPage(event.slug);
  await audit(ctx, "MCP_UPDATE_EVENT_TRAVEL_CONTENT", "event_page_config", evId, {
    eventId: evId,
    fields: [
      ...(hotelsProvided ? ["hotels"] : []),
      ...(transitProvided ? ["transitInfo"] : []),
    ],
  });

  return { eventId: evId, travelContent, updatedAt };
}
