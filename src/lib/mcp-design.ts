/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * MCP design-contract read tool (#1152).
 *
 * Exposes the resolved tenant visual identity as an agent-readable
 * DESIGN.md-format contract (see `design-contract.ts`), so an agent
 * styling a tenant surface reads the tenant's brand — never the
 * ConferenceOS product brand — without knowing DB columns or cascade
 * internals.
 *
 * Read-only by construction: tier `read`, no write variant exists, and
 * the underlying generator is a pure projection of
 * `resolveEventIdentity()`. Event scoping is enforced by the MCP router
 * (`authorizeToolCall`) before the handler runs; event-scoped keys
 * inherit their event when `eventId` is omitted.
 */

import { prisma } from "./db";
import type { McpAuthContext, McpToolTier } from "./mcp-acl";
import {
  identityInputFromRecord,
  resolveEventIdentity,
} from "./event-identity";
import {
  DESIGN_CONTRACT_VERSION,
  buildDesignContract,
  sanitizeIdentityForContract,
  type DesignContractScope,
} from "./design-contract";

type ToolHandler = (
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) => Promise<unknown>;

export interface McpDesignToolFragment {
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

const THEME_SELECT = {
  themePrimaryColor: true,
  themeAccentColor: true,
  themeDarkBg: true,
  themeFont: true,
  themeButtonStyle: true,
} as const;

function requestedScope(params: Record<string, unknown>): DesignContractScope {
  const raw = typeof params.scope === "string" ? params.scope.trim() : "";
  if (raw === "" || raw === "event") return "event";
  if (raw === "organization") return "organization";
  throw new Error('scope must be "event" or "organization"');
}

/**
 * Build the contract for the requested scope. Values come from the
 * resolver at call time — nothing is stored, so the contract can never
 * drift from what the product renders.
 */
async function getDesignContract(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
): Promise<unknown> {
  const scope = requestedScope(params);

  // The Organization row is the install's site singleton (same convention
  // as CRM enrichment / karma): one org, many events.
  const organization = await prisma.organization.findFirst({
    select: { name: true, ...THEME_SELECT },
  });
  const orgInput = identityInputFromRecord(organization);

  if (scope === "organization") {
    const identity = resolveEventIdentity(orgInput, null);
    const { identity: sanitized, degradedTokens } =
      sanitizeIdentityForContract(identity);
    return {
      contractVersion: DESIGN_CONTRACT_VERSION,
      scope,
      organization: organization?.name ?? null,
      tokens: tokensPayload(sanitized),
      degradedTokens,
      markdown: buildDesignContract(
        { scope, organizationName: organization?.name ?? null },
        identity
      ),
    };
  }

  const eid = eventId ?? requiredEventIdParam(params);
  const event = await prisma.event.findUnique({
    where: { id: eid },
    select: { id: true, name: true, slug: true, ...THEME_SELECT },
  });
  if (!event) {
    throw new Error("Event not found");
  }

  const identity = resolveEventIdentity(
    orgInput,
    identityInputFromRecord(event)
  );
  const { identity: sanitized, degradedTokens } =
    sanitizeIdentityForContract(identity);
  return {
    contractVersion: DESIGN_CONTRACT_VERSION,
    scope,
    organization: organization?.name ?? null,
    event: { id: event.id, name: event.name, slug: event.slug },
    tokens: tokensPayload(sanitized),
    degradedTokens,
    markdown: buildDesignContract(
      {
        scope,
        organizationName: organization?.name ?? null,
        eventName: event.name,
        eventSlug: event.slug,
      },
      identity
    ),
  };
}

function requiredEventIdParam(params: Record<string, unknown>): string {
  const v = params.eventId;
  if (typeof v !== "string" || !v.trim()) {
    throw new Error(
      "eventId is required for the event scope — use an event-scoped key or pass eventId (system-wide keys only)"
    );
  }
  return v.trim();
}

function tokensPayload(identity: ReturnType<typeof resolveEventIdentity>) {
  return {
    primaryColor: { value: identity.primaryColor, source: identity.sources.primaryColor },
    accentColor: { value: identity.accentColor, source: identity.sources.accentColor },
    darkBg: { value: identity.darkBg, source: identity.sources.darkBg },
    font: { value: identity.font, source: identity.sources.font },
    buttonStyle: { value: identity.buttonStyle, source: identity.sources.buttonStyle },
  };
}

export const MCP_DESIGN_TOOLS: readonly McpDesignToolFragment[] = [
  {
    name: "get_design_contract",
    description:
      "Read the resolved tenant visual identity (colors, font, button style) as an agent-readable DESIGN.md contract with per-token cascade provenance.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: {
          type: "string",
          description:
            "Event ID (inherited from event-scoped keys). Required for scope=event on system-wide keys.",
        },
        scope: {
          type: "string",
          description:
            'Contract scope: "event" (default — the event\'s resolved identity) or "organization" (the org defaults only).',
        },
      },
    },
    behaviorSummary:
      "Returns { contractVersion, scope, tokens (value + source per token), degradedTokens, markdown }. Deterministic read-only projection of the identity cascade — same identity, same bytes. Read tier.",
    tier: "read",
    write: false,
    handler: getDesignContract,
  },
];
