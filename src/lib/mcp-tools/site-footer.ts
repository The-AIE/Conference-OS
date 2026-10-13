/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #2283: MCP read and replace-all write for the All Things AI site footer.
 *
 * Authorization is the handler's first step, before the payload is parsed
 * and before any database read. The router also sets `noEventTarget` on a
 * system-tier tool. System tier alone does not refuse an event-scoped key
 * (`authorizeToolCall` returns ok for tier "system"); the flag and this
 * check both refuse it.
 *
 * The write calls `commitSiteFooterReplacement`, the same function the
 * cookie server action calls after `requireAdmin()`.
 */

import type { Prisma } from "@prisma/client";
import {
  isContentOnlyPrincipal,
  mcpAuditActor,
  roleCanReach,
  type McpAuthContext,
  type McpToolTier,
} from "../mcp-acl";
import {
  commitSiteFooterReplacement,
  parseSiteFooterReplacement,
  readEffectiveSiteFooter,
  type SiteFooterView,
} from "../site-footer-write";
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
export function assertSiteFooterPrincipal(ctx: McpAuthContext): void {
  if (ctx.eventId !== null) {
    throw new Error(EVENT_SCOPED_MESSAGE);
  }
  if (isContentOnlyPrincipal(ctx) || !roleCanReach(ctx.role, "system")) {
    throw new Error(ROLE_MESSAGE);
  }
}

export async function getSiteFooterTool(
  _params: Record<string, unknown>,
  ctx: McpAuthContext,
  _eventId: string | null
): Promise<SiteFooterView> {
  assertSiteFooterPrincipal(ctx);
  return readEffectiveSiteFooter();
}

async function auditSiteFooter(
  tx: Prisma.TransactionClient,
  ctx: McpAuthContext,
  before: SiteFooterView,
  after: SiteFooterView
): Promise<void> {
  const actor = mcpAuditActor(ctx);
  const diff: Record<string, unknown> = {
    before,
    after,
    principalType: ctx.principalType ?? "API_KEY",
  };
  await tx.auditLog.create({
    data: {
      actorType: actor.actorType,
      actorId: actor.actorId,
      action: "MCP_UPDATE_SITE_FOOTER",
      entityType: "site_footer",
      entityId: "site",
      diff: diff as Prisma.InputJsonValue,
    },
  });
}

export async function updateSiteFooterTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  _eventId: string | null
): Promise<SiteFooterView> {
  assertSiteFooterPrincipal(ctx);
  const parsed = parseSiteFooterReplacement(params);
  if (!parsed.ok) throw new Error(parsed.error);
  const result = await commitSiteFooterReplacement(parsed.value, {
    audit: (tx, snapshot) => auditSiteFooter(tx, ctx, snapshot.before, snapshot.after),
  });
  if (!result.ok) throw new Error(result.error);
  return result.footer;
}

type ToolHandler = (
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) => Promise<unknown>;

export interface McpSiteFooterTool {
  name: string;
  description: string;
  inputSchema: McpInputSchema;
  behaviorSummary: string;
  tier: McpToolTier;
  write: boolean;
  noEventTarget?: boolean;
  handler: ToolHandler;
}

const COLUMN_DESC =
  "Full column list, in display order. Each item is { label, visible?, links: [{ label, href, external?, visible? }] }. visible defaults to true and external defaults to false. Ids are not accepted; every save creates new rows. A column is a group, not a link.";

export const MCP_SITE_FOOTER_TOOLS: readonly McpSiteFooterTool[] = [
  {
    name: "get_site_footer",
    description:
      "Read the All Things AI site footer: columns and their links, the legal-bar links, the brand blurb, and the region line. source.columns and source.legalLinks are \"db\" when rows are saved and \"default\" when the built-in footer is in effect. Does not include the fixed Powered by ConferenceOS credit. Requires a system-wide Conference OS Administrator API key. Event-scoped keys are refused.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: {
          type: "string",
          description: "Ignored. This footer is site-wide. An event-scoped key is refused.",
        },
      },
    },
    behaviorSummary:
      "Returns columns (id, label, visible, order, links) and legalLinks (id, label, href, external, visible, order), plus Organization.blurb and Organization.location as blurb and regionLine. Null text means unset; the public page still shows its built-in sentence. Default ids start with \"default:\" and are not database ids. Hidden rows are included when source is db. A database error is returned as an error, not as the built-in default. Requires cos_admin with eventId null.",
    tier: "system",
    write: false,
    noEventTarget: true,
    handler: getSiteFooterTool,
  },
  {
    name: "update_site_footer",
    description:
      "Replace the All Things AI site footer columns in one save. Optionally replace the legal-bar links and set or clear the brand blurb and region line. An empty columns array deletes the saved columns, and the next read uses the built-in columns. Requires a system-wide Conference OS Administrator API key. Event-scoped keys are refused. The Powered by ConferenceOS credit cannot be changed.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: {
          type: "string",
          description: "Ignored. This footer is site-wide. An event-scoped key is refused.",
        },
        columns: {
          type: "array",
          items: { type: "object" },
          description: COLUMN_DESC,
        },
        legalLinks: {
          type: "array",
          items: { type: "object" },
          description:
            "Optional full legal-bar list: { label, href, external?, visible? }. Omit to leave the legal links unchanged. An empty array deletes the saved legal links. The All Things AI bar then uses ATAI_FOOTER_LEGAL_LINKS. The product homepage uses its own built-in list (DEFAULT_SITE_FOOTER_LEGAL_LINKS). Saved rows are shared by both.",
        },
        blurb: {
          type: ["string", "null"],
          description: "Organization.blurb. Omit to leave it. null or a blank string clears it.",
        },
        regionLine: {
          type: ["string", "null"],
          description:
            "Organization.location, shown as the footer region line. Omit to leave it. null or a blank string clears it.",
        },
      },
      required: ["columns"],
    },
    behaviorSummary:
      "One serializable transaction deletes and recreates SITE FOOTER rows. FOOTER_LEGAL rows are replaced only when legalLinks is sent. blurb and regionLine update Organization when sent, and that also invalidates the organization-favicon cache tag used by getCachedOrgRootBranding. Href and label checks are validateFooterMaterializeItems (validateNavHref, 60-character labels, one nesting level). A validation error writes nothing. The AuditLog row (MCP_UPDATE_SITE_FOOTER, before and after) is inserted in the same transaction; if it fails, the footer change rolls back. Revalidates /, both public layouts, and /organizer/admin/navigation. Requires cos_admin with eventId null. Does not edit Powered by ConferenceOS.",
    tier: "system",
    write: true,
    noEventTarget: true,
    handler: updateSiteFooterTool,
  },
];
