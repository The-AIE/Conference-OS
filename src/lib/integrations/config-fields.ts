/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Client-safe registry of non-secret per-event integration config fields.
 *
 * Secrets (API keys, tokens, SIDs used as credentials) stay in deployment env
 * and are never rendered as inputs or persisted to EventIntegration.config.
 *
 * Adding a future integration's fields is a one-place change here; unknown
 * integration ids automatically fall back to GENERIC_CONFIG_FIELDS.
 */

export type IntegrationConfigFieldType = "text" | "email" | "tel";

export interface IntegrationConfigField {
  key: string;
  label: string;
  type?: IntegrationConfigFieldType;
  placeholder?: string;
  helpText?: string;
  autoComplete?: string;
}

/** Catalog keys that have a dedicated config form. Unknown ids use generic. */
export const INTEGRATION_CONFIG_FIELDS: Readonly<
  Record<string, readonly IntegrationConfigField[]>
> = {
  resend: [
    {
      key: "fromEmail",
      label: "From email",
      type: "email",
      placeholder: "events@example.com",
      helpText: "Default From address for transactional and organizer email.",
      autoComplete: "email",
    },
    {
      key: "fromName",
      label: "From name",
      type: "text",
      placeholder: "All Things AI",
      helpText: "Display name shown beside the From address.",
    },
    {
      key: "replyTo",
      label: "Reply-to (default / attendee)",
      type: "email",
      placeholder: "hello@example.com",
      helpText:
        "Default reply-to for attendees and any role without a specific mapping.",
      autoComplete: "email",
    },
    {
      key: "replyToVendor",
      label: "Reply-to (vendor)",
      type: "email",
      placeholder: "vendors@example.com",
      helpText: "Optional reply-to for vendor / exhibitor ticket holders.",
      autoComplete: "email",
    },
    {
      key: "replyToVolunteer",
      label: "Reply-to (volunteer)",
      type: "email",
      placeholder: "volunteers@example.com",
      helpText: "Optional reply-to for volunteer ticket holders.",
      autoComplete: "email",
    },
    {
      key: "replyToSpeakerGuest",
      label: "Reply-to (speaker guest)",
      type: "email",
      placeholder: "speakers@example.com",
      helpText: "Optional reply-to for speaker-guest ticket holders.",
      autoComplete: "email",
    },
  ],
  twilio: [
    {
      key: "fromNumberOrService",
      label: "From number / messaging service label",
      type: "text",
      placeholder: "+15551234567 or Messaging Service",
      helpText:
        "Human-readable label for the sender used on this event. Credentials stay in environment variables.",
    },
    {
      key: "defaultSenderName",
      label: "Default sender name",
      type: "text",
      placeholder: "Conference team",
      helpText: "Optional friendly name shown in organizer UI for this sender.",
    },
  ],
  // Beehiiv Community (#21): non-secret per-event community settings.
  // BEEHIIV_API_KEY stays in deployment env; never store secrets here.
  beehiiv_community: [
    {
      key: "publicationId",
      label: "Publication ID",
      type: "text",
      placeholder: "pub_…",
      helpText:
        "Beehiiv publication that hosts the community. Falls back to BEEHIIV_PUBLICATION_ID when blank.",
    },
    {
      key: "communityUrl",
      label: "Community URL",
      type: "text",
      placeholder: "https://news.example.com/community",
      helpText:
        "Public community surface (usually your publication domain + /community).",
    },
    {
      key: "inviteOnRegistration",
      label: "Invite on registration",
      type: "text",
      placeholder: "true or false",
      helpText:
        "When true, confirmed registrants are invited to the community (idempotent Inngest job). Use true/false.",
    },
    {
      key: "segmentId",
      label: "Invite segment ID",
      type: "text",
      placeholder: "seg_…",
      helpText:
        "Optional Beehiiv segment used as invite source (create_community_invite source=segment).",
    },
    {
      key: "channelId",
      label: "Default channel ID",
      type: "text",
      placeholder: "Channel id for announcements / broadcast posts",
      helpText:
        "Channel used when posting broadcasts to the community (save_community_post).",
    },
    {
      key: "sessionDiscussBaseUrl",
      label: "Session discuss base URL",
      type: "text",
      placeholder: "https://news.example.com/community?channel=sessions",
      helpText:
        "Base URL for “Discuss in the community” links on session pages. Session id is appended as a query param.",
    },
    {
      key: "eventsTabMode",
      label: "Events tab mode",
      type: "text",
      placeholder: "deep_link or luma",
      helpText:
        "deep_link (default): community Events tab points at this site (canonical). luma: use lumaCalendarUrl for the Beehiiv Events embed.",
    },
    {
      key: "lumaCalendarUrl",
      label: "Luma calendar URL",
      type: "text",
      placeholder: "https://lu.ma/…",
      helpText:
        "Only used when eventsTabMode is luma. Our event pages remain the registration source of truth.",
    },
    {
      key: "codeOfConductUrl",
      label: "Code of Conduct URL",
      type: "text",
      placeholder: "https://…/policies#code-of-conduct",
      helpText:
        "Linked from community onboarding / invite messaging. Floor incidents stay on ConferenceOS moderation rails.",
    },
  ],
  // Monday.com CRM (#47): board mapping only. MONDAY_API_TOKEN stays in env.
  monday: [
    {
      key: "boardId",
      label: "Default board ID",
      type: "text",
      placeholder: "1234567890",
      helpText:
        "Monday.com board used when a record-type-specific board is not set. Find it in the board URL.",
    },
    {
      key: "registrationsBoardId",
      label: "Registrations board ID",
      type: "text",
      placeholder: "1234567890",
      helpText:
        "Optional board for registration / contact pushes. Falls back to the default board.",
    },
    {
      key: "sponsorsBoardId",
      label: "Sponsors board ID",
      type: "text",
      placeholder: "1234567890",
      helpText:
        "Optional board for sponsor / deal pushes. Falls back to the default board.",
    },
  ],
};

/** Fallback fields for integrations without a dedicated form. */
export const GENERIC_CONFIG_FIELDS: readonly IntegrationConfigField[] = [
  {
    key: "notes",
    label: "Notes / label",
    type: "text",
    placeholder: "Optional organizer note for this integration",
    helpText:
      "Non-secret label or note for this event. Credentials are configured via environment variables.",
  },
];

/**
 * Resolve editable fields for an integration. Unknown ids get the generic
 * notes field so every future catalog entry always has a way to engage.
 */
export function getConfigFieldsForIntegration(
  integrationId: string,
): readonly IntegrationConfigField[] {
  return INTEGRATION_CONFIG_FIELDS[integrationId] ?? GENERIC_CONFIG_FIELDS;
}

/** Allowlisted config keys for a given integration id (from the field registry). */
export function getAllowlistedConfigKeys(integrationId: string): ReadonlySet<string> {
  return new Set(
    getConfigFieldsForIntegration(integrationId).map((field) => field.key),
  );
}

/**
 * Keys that look like secrets and must never be persisted, even if somehow
 * present on a smuggled payload. Checked case-insensitively against the
 * full key and common substrings.
 */
const SECRET_KEY_PATTERN =
  /(?:api[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|secret|password|passwd|private[_-]?key|webhook[_-]?url|account[_-]?sid|client[_-]?secret|bearer|credential)/i;

export function isSecretLookingConfigKey(key: string): boolean {
  return SECRET_KEY_PATTERN.test(key);
}

export interface SanitizeIntegrationConfigResult {
  /** Only allowlisted non-secret string values, trimmed. Empty strings omitted. */
  config: Record<string, string>;
  /** Keys that were present but rejected (secret-looking or not allowlisted). */
  rejectedKeys: string[];
}

/**
 * Strip secret-looking and non-allowlisted keys; coerce values to trimmed
 * strings. This is the single choke point before EventIntegration.config writes.
 */
export function sanitizeIntegrationConfig(
  integrationId: string,
  raw: Record<string, unknown> | null | undefined,
): SanitizeIntegrationConfigResult {
  const allowlist = getAllowlistedConfigKeys(integrationId);
  const config: Record<string, string> = {};
  const rejectedKeys: string[] = [];

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { config, rejectedKeys };
  }

  for (const [key, value] of Object.entries(raw)) {
    if (isSecretLookingConfigKey(key) || !allowlist.has(key)) {
      rejectedKeys.push(key);
      continue;
    }
    if (value === null || value === undefined) continue;
    if (typeof value !== "string" && typeof value !== "number") {
      rejectedKeys.push(key);
      continue;
    }
    const trimmed = String(value).trim();
    if (!trimmed) continue;
    config[key] = trimmed;
  }

  rejectedKeys.sort();
  return { config, rejectedKeys };
}

/**
 * Read-only env status copy for the configure modal. Never includes secret
 * values — only variable names / high-level credential labels.
 */
export function getIntegrationEnvStatusMessage(
  integrationId: string,
  requiredEnv: readonly string[] = [],
): string {
  if (integrationId === "resend") {
    return "API key: provided via environment (RESEND_API_KEY)";
  }
  if (integrationId === "twilio") {
    return "Account SID / Auth Token: provided via environment";
  }
  if (integrationId === "monday") {
    return "API token: provided via environment (MONDAY_API_TOKEN). Never store the token here.";
  }
  if (integrationId === "beehiiv_community") {
    return "API key: provided via environment (BEEHIIV_API_KEY). Community settings above are non-secret only.";
  }
  if (requiredEnv.length === 0) {
    return "Credentials: configured via environment or provider settings (no secret fields on this form)";
  }
  return `Configured via environment: ${requiredEnv.join(", ")}`;
}

/** Coerce Prisma Json config into a plain string map for form defaults. */
export function parseStoredIntegrationConfig(
  value: unknown,
): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "string" && entry.trim()) {
      out[key] = entry.trim();
    } else if (typeof entry === "number" && Number.isFinite(entry)) {
      out[key] = String(entry);
    }
  }
  return out;
}
