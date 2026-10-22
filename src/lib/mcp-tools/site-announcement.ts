/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * MCP read and partial write for the site-wide announcement strip.
 *
 * Authorization is the handler's first step, before the payload is parsed
 * and before any database read. The router also sets `noEventTarget` on a
 * system-tier tool. System tier alone does not refuse an event-scoped key
 * (`authorizeToolCall` returns ok for tier "system"); the flag and this
 * check both refuse it.
 *
 * The write calls `updateSiteAnnouncement`, the same function the admin
 * server action calls after `requireAdmin()`.
 */

import type { Prisma } from "@prisma/client";
import {
  isContentOnlyPrincipal,
  mcpAuditActor,
  roleCanReach,
  type McpAuthContext,
  type McpToolTier,
} from "../mcp-acl";
import { readSiteAnnouncement, updateSiteAnnouncement } from "../site-announcement-write";
import type { SiteAnnouncementView } from "../site-announcement";
import type { McpInputSchema } from "./_shared";

const EVENT_SCOPED_MESSAGE =
  "This tool is organization-wide and refuses event-scoped principals. Use a system-wide key (eventId null).";

const ROLE_MESSAGE =
  "This tool requires a system-wide Conference OS Administrator API key.";

/**
 * Event scope first, then role. An event-scoped key is refused even when
 * its role is Conference OS Administrator. A system-wide Event Administrator
 * key is refused for the role. No database access happens here.
 */
export function assertSiteAnnouncementPrincipal(ctx: McpAuthContext): void {
  if (ctx.eventId !== null) {
    throw new Error(EVENT_SCOPED_MESSAGE);
  }
  if (isContentOnlyPrincipal(ctx) || !roleCanReach(ctx.role, "system")) {
    throw new Error(ROLE_MESSAGE);
  }
}

export async function getSiteAnnouncementTool(
  _params: Record<string, unknown>,
  ctx: McpAuthContext,
  _eventId: string | null
): Promise<SiteAnnouncementView> {
  assertSiteAnnouncementPrincipal(ctx);
  return readSiteAnnouncement();
}

export async function updateSiteAnnouncementTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  _eventId: string | null
): Promise<SiteAnnouncementView> {
  assertSiteAnnouncementPrincipal(ctx);
  const { eventId: _ignored, ...fields } = params;
  const actor = mcpAuditActor(ctx);
  const result = await updateSiteAnnouncement(fields, {
    audit: async (tx: Prisma.TransactionClient, snapshot) => {
      await tx.auditLog.create({
        data: {
          actorType: actor.actorType,
          actorId: actor.actorId,
          action: "MCP_UPDATE_SITE_ANNOUNCEMENT",
          entityType: "site_announcement",
          entityId: "site",
          diff: {
            before: snapshot.before,
            after: snapshot.after,
            principalType: ctx.principalType ?? "API_KEY",
          } as unknown as Prisma.InputJsonValue,
        },
      });
    },
  });
  if (!result.ok) throw new Error(result.error);
  return result.announcement;
}

type ToolHandler = (
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) => Promise<unknown>;

export interface McpSiteAnnouncementTool {
  name: string;
  description: string;
  inputSchema: McpInputSchema;
  behaviorSummary: string;
  tier: McpToolTier;
  write: boolean;
  noEventTarget?: boolean;
  handler: ToolHandler;
}

const SITE_WIDE_EVENT_ID = {
  type: "string",
  description: "Ignored. The announcement is site-wide. An event-scoped key is refused.",
} as const;

export const MCP_SITE_ANNOUNCEMENT_TOOLS: readonly McpSiteAnnouncementTool[] = [
  {
    name: "get_site_announcement",
    description:
      "Read the optional site-wide announcement strip shown above the header on every public page: enabled, headline, message, detail, link, preset, custom colors, and alignment. Requires a system-wide Conference OS Administrator API key. Event-scoped keys are refused.",
    inputSchema: { type: "object", properties: { eventId: SITE_WIDE_EVENT_ID } },
    behaviorSummary:
      "Returns the stored SiteAnnouncement singleton, or the disabled defaults when none is saved. Hidden (enabled false) content is included. Requires cos_admin with eventId null.",
    tier: "system",
    write: false,
    noEventTarget: true,
    handler: getSiteAnnouncementTool,
  },
  {
    name: "update_site_announcement",
    description:
      "Turn the site-wide announcement strip on or off and edit its text and styling. Send only the fields to change; omitted fields keep their value, and null or a blank string clears a text field. enabled true needs a headline, message, or detail. linkLabel and linkHref go together. preset is ORANGE, BLUE, NAVY, LIGHT, GREEN, or CUSTOM; CUSTOM needs backgroundColor and textColor as #RRGGBB with at least 4.5:1 contrast. align is CENTER or LEFT. Requires a system-wide Conference OS Administrator API key. Event-scoped keys are refused.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: SITE_WIDE_EVENT_ID,
        enabled: { type: "boolean", description: "Show the strip. Defaults to off until set." },
        headline: { type: ["string", "null"], description: "Bold lead-in, up to 80 characters, e.g. \"All Things AI 2027\"." },
        message: { type: ["string", "null"], description: "Main sentence, up to 200 characters." },
        detail: { type: ["string", "null"], description: "Trailing fact that stays together, up to 80 characters, e.g. a date and place." },
        linkLabel: { type: ["string", "null"], description: "Call-to-action text, up to 40 characters. Needs linkHref." },
        linkHref: { type: ["string", "null"], description: "Local path starting with / or an absolute https URL. The whole strip links there." },
        preset: { type: "string", description: "One of ORANGE, BLUE, NAVY, LIGHT, GREEN, CUSTOM." },
        backgroundColor: { type: ["string", "null"], description: "#RRGGBB, used when preset is CUSTOM." },
        textColor: { type: ["string", "null"], description: "#RRGGBB, used when preset is CUSTOM." },
        align: { type: "string", description: "CENTER or LEFT." },
      },
    },
    behaviorSummary:
      "Validates the patch (lengths, link, hex colors), merges it onto the stored singleton, re-checks the merged result (link pair, text when enabled, CUSTOM contrast of at least 4.5:1), and upserts in one serializable transaction. A validation error writes nothing. The AuditLog row (MCP_UPDATE_SITE_ANNOUNCEMENT, before and after) is inserted in the same transaction; if it fails, the change rolls back. Invalidates the site-announcement cache tag and revalidates the public layout and /organizer/admin/announcement. Returns the saved announcement. Requires cos_admin with eventId null.",
    tier: "system",
    write: true,
    noEventTarget: true,
    handler: updateSiteAnnouncementTool,
  },
];
