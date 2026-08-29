/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * MCP parity for the admin Updates panel (#1096).
 *
 *   install_status   — read-only; safe to call by mistake (no pin write).
 *   promote_install  — the same gates as the UI Update button (this
 *                      Production install, blessed forward ancestor, any
 *                      migration delta refused, customer pin only, freeze
 *                      with no MCP override). confirm defaults false
 *                      (dry-run, state=planned).
 *
 * System tier / cos_admin API keys only. Clerk mcpAdmin humans stay
 * content-only; they use the organizer UI.
 */

import {
  isContentOnlyPrincipal,
  mcpAuditActor,
  type McpAuthContext,
  type McpToolTier,
} from "./mcp-acl";
import {
  getInstallUpdateStatus,
  promoteInstall,
} from "./install-updates";

type ToolHandler = (
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null,
) => Promise<unknown>;

export interface McpInstallToolFragment {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, { type: string; description?: string }>;
    required?: string[];
  };
  behaviorSummary: string;
  tier: McpToolTier;
  write: boolean;
  handler: ToolHandler;
}

function refuseClerk(): never {
  throw new Error(
    "Pinned-install updates are not available on the Clerk/OAuth MCP path (content administration only). Use a cos_admin API key or the organizer Updates panel.",
  );
}

async function installStatusHandler(
  _params: Record<string, unknown>,
  ctx: McpAuthContext,
  _eventId: string | null,
): Promise<unknown> {
  if (isContentOnlyPrincipal(ctx)) refuseClerk();
  return getInstallUpdateStatus();
}

async function promoteInstallHandler(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  _eventId: string | null,
): Promise<unknown> {
  if (isContentOnlyPrincipal(ctx)) refuseClerk();

  const target =
    typeof params.target === "string" && params.target.trim()
      ? params.target.trim()
      : null;
  const confirm = params.confirm === true || params.confirm === "true";
  // Freeze override is intentionally not accepted on the MCP path. A
  // caller-supplied `authorizer` string is attribution, not authorization.
  const actor = mcpAuditActor(ctx);
  const result = await promoteInstall({
    target,
    confirm,
    actor: {
      actorType: actor.actorType,
      actorId: actor.actorId,
    },
  });
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result;
}

export const MCP_INSTALL_TOOLS: readonly McpInstallToolFragment[] = [
  {
    name: "install_status",
    description:
      "Read this pinned install's running version, blessed release version, skew, changelog, and update state. Read-only — never advances a pin branch.",
    inputSchema: {
      type: "object",
      properties: {},
    },
    behaviorSummary:
      "Returns running SHA/date, available blessed release SHA/date, skew age, changelog subjects, deploy progress (building/live/failed), and whether an update can be applied. System tier, read-only. Safe to call by mistake.",
    tier: "system",
    write: false,
    handler: installStatusHandler,
  },
  {
    name: "promote_install",
    description:
      "Promote this customer install's pin branch to a blessed release ancestor (same gates as the organizer Updates button). confirm=false is a dry-run.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description:
            "Exact SHA or vX.Y.Z tag that is already an ancestor of origin/release. Omit to use the current release tip. Floating refs (latest, main) are refused.",
        },
        confirm: {
          type: "boolean",
          description:
            "Must be true to write the pin. Omit or false returns a dry-run plan (state=planned) and does not deploy.",
        },
      },
    },
    behaviorSummary:
      "Same fail-safe as the UI: this-Production-install identity (VERCEL_ENV + project + pin ref), customer pin branches named {slug}/release only, blessed-ancestor target that is a strict forward of current, any prisma/migrations delta refused, freeze window (no MCP override). confirm=true advances the pin with a DCO-signed bot marker commit; Vercel swaps the alias only on READY. Failure leaves the previous version serving. System tier write; cos_admin API keys only.",
    tier: "system",
    write: true,
    handler: promoteInstallHandler,
  },
];
