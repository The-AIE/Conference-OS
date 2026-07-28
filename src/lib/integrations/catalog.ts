/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

export {
  DEFAULT_OPEN_INTEGRATION_CATEGORIES,
  INTEGRATION_CATEGORIES,
  INTEGRATION_DISPLAY_PRIORITY,
  type IntegrationCapabilityDto,
  type IntegrationCapabilityMode,
  type IntegrationCardDto,
  type IntegrationCategory,
  type IntegrationEventSnapshot,
  type IntegrationStatus,
} from "./catalog-shared";

import type {
  IntegrationCapabilityDto,
  IntegrationCardDto,
  IntegrationCategory,
  IntegrationEventSnapshot,
  IntegrationStatus,
} from "./catalog-shared";
import { getLinkedInAppConfig } from "@/lib/promotions/channels/linkedin/config";
import { getMetaAppConfig } from "@/lib/promotions/channels/meta/config";
import { getGoogleAdsAppConfig } from "@/lib/promotions/channels/google/config";

type Environment = Readonly<Record<string, string | undefined>>;
type RequirementGroup = readonly string[];

interface ConfigurationState {
  status: IntegrationStatus;
  requiredEnv: string[];
  missingEnv: string[];
}

const PLACEHOLDER_PATTERN =
  /(?:placeholder|replace[-_ ]?me|change[-_ ]?me|xxx|your[-_ ])/i;

function hasRawValue(env: Environment, name: string): boolean {
  return Boolean(env[name]?.trim());
}

function hasUsableValue(env: Environment, name: string): boolean {
  const value = env[name]?.trim();
  return Boolean(value && !PLACEHOLDER_PATTERN.test(value));
}

function requirementLabel(group: RequirementGroup): string {
  return group.join(" or ");
}

function evaluateConfiguration(
  env: Environment,
  groups: readonly RequirementGroup[],
): ConfigurationState {
  const requiredEnv = groups.map(requirementLabel);
  const anyValue = groups.some((group) =>
    group.some((name) => hasRawValue(env, name)),
  );
  if (!anyValue) {
    return { status: "not_configured", requiredEnv, missingEnv: requiredEnv };
  }

  const missingEnv = groups
    .filter((group) => !group.some((name) => hasUsableValue(env, name)))
    .map(requirementLabel);

  return {
    status: missingEnv.length === 0 ? "connected" : "error",
    requiredEnv,
    missingEnv,
  };
}

function statusLabel(
  status: IntegrationStatus,
): IntegrationCardDto["statusLabel"] {
  if (status === "connected") return "Connected";
  if (status === "error") return "Error";
  return "Not configured";
}

function deploymentCapability(
  label = "Manage in deployment",
): IntegrationCapabilityDto {
  return { mode: "deployment", label };
}

function unavailableCapability(label: string): IntegrationCapabilityDto {
  return { mode: "unavailable", label };
}

function inAppCapability(
  label: string,
  href: string,
): IntegrationCapabilityDto {
  return { mode: "in_app", label, href };
}

function envCard({
  id,
  name,
  category,
  description,
  groups,
  env,
  enabledForEvent = null,
  configure,
  test = unavailableCapability("No in-app test"),
  toggle = unavailableCapability("Deployment managed"),
}: {
  id: string;
  name: string;
  category: IntegrationCategory;
  description: string;
  groups: readonly RequirementGroup[];
  env: Environment;
  enabledForEvent?: boolean | null;
  configure?: IntegrationCapabilityDto;
  test?: IntegrationCapabilityDto;
  toggle?: IntegrationCapabilityDto;
}): IntegrationCardDto {
  const state = evaluateConfiguration(env, groups);
  const statusDetail =
    state.status === "connected"
      ? "Required configuration is detected. Remote connectivity has not been tested."
      : state.status === "error"
        ? "Configuration is incomplete or contains a placeholder value."
        : "No configuration is detected.";

  return {
    id,
    name,
    category,
    description,
    status: state.status,
    statusLabel: statusLabel(state.status),
    statusDetail,
    requiredEnv: state.requiredEnv,
    missingEnv: state.missingEnv,
    enabledForEvent,
    capabilities: {
      configure: configure ?? deploymentCapability(),
      test,
      toggle,
    },
  };
}

function withEventEspState(
  card: IntegrationCardDto,
  provider: string,
  event: IntegrationEventSnapshot,
): IntegrationCardDto {
  const selected = event.espProvider === provider;
  const enabledForEvent = selected && event.espEnabled;
  const eventIncomplete = enabledForEvent && !event.espListId?.trim();
  const status = eventIncomplete ? "error" : card.status;
  const eventDetail = selected
    ? enabledForEvent
      ? " This provider is enabled for the event."
      : " This provider is selected but paused for the event."
    : " This provider is not selected for the event.";

  return {
    ...card,
    status,
    statusLabel: statusLabel(status),
    statusDetail: eventIncomplete
      ? "The event is enabled for this provider but its list ID is missing."
      : `${card.statusDetail}${eventDetail}`,
    enabledForEvent,
  };
}

export function buildIntegrationCatalog({
  eventSlug,
  event,
  env = process.env,
}: {
  eventSlug: string;
  event: IntegrationEventSnapshot;
  env?: Environment;
}): IntegrationCardDto[] {
  const settingsHref = `/organizer/events/${eventSlug}/settings`;
  const slackSettingsHref = `${settingsHref}?tab=slack`;
  const discordSettingsHref = `${settingsHref}?tab=discord`;
  const agentSettingsHref = `${settingsHref}?tab=agent`;
  const espHref = `/organizer/events/${eventSlug}/esp`;

  const beehiiv = withEventEspState(
    envCard({
      id: "beehiiv",
      name: "Beehiiv",
      category: "ESP & Community",
      description: "Synchronize event contacts with a Beehiiv publication.",
      groups: [["BEEHIIV_API_KEY"], ["BEEHIIV_PUBLICATION_ID"]],
      env,
      configure: inAppCapability("Configure event ESP", espHref),
      toggle: inAppCapability("Manage event toggle", espHref),
    }),
    "BEEHIIV",
    event,
  );
  const kit = withEventEspState(
    envCard({
      id: "kit",
      name: "Kit",
      category: "ESP & Community",
      description: "Synchronize event contacts with Kit.",
      groups: [["KIT_API_KEY"]],
      env,
      configure: inAppCapability("Configure event ESP", espHref),
      toggle: inAppCapability("Manage event toggle", espHref),
    }),
    "KIT",
    event,
  );
  const mailchimp = withEventEspState(
    envCard({
      id: "mailchimp",
      name: "Mailchimp",
      category: "ESP & Community",
      description: "Synchronize event contacts with a Mailchimp audience.",
      groups: [
        ["MAILCHIMP_API_KEY"],
        ["MAILCHIMP_SERVER_PREFIX"],
        ["MAILCHIMP_LIST_ID"],
      ],
      env,
      configure: inAppCapability("Configure event ESP", espHref),
      toggle: inAppCapability("Manage event toggle", espHref),
    }),
    "MAILCHIMP",
    event,
  );

  const slackStatus: IntegrationStatus = event.slackConfigured
    ? "connected"
    : "not_configured";
  const slack: IntegrationCardDto = {
    id: "slack",
    name: "Slack",
    category: "Communications",
    description:
      "Send selected event notifications through a saved Slack incoming webhook.",
    status: slackStatus,
    statusLabel: statusLabel(slackStatus),
    statusDetail: event.slackConfigured
      ? `A saved webhook is configured. Event delivery is ${event.slackEnabled ? "enabled" : "paused"}.`
      : "No event webhook is configured.",
    requiredEnv: [],
    missingEnv: [],
    enabledForEvent: event.slackConfigured && event.slackEnabled,
    capabilities: {
      configure: inAppCapability("Configure Slack", slackSettingsHref),
      test: inAppCapability("Test in settings", slackSettingsHref),
      toggle: inAppCapability("Manage event toggle", slackSettingsHref),
    },
  };

  const discordStatus: IntegrationStatus = event.discordConfigured
    ? "connected"
    : "not_configured";
  const discord: IntegrationCardDto = {
    id: "discord",
    name: "Discord",
    category: "Communications",
    description:
      "Send selected event notifications through a saved Discord incoming webhook.",
    status: discordStatus,
    statusLabel: statusLabel(discordStatus),
    statusDetail: event.discordConfigured
      ? `A saved webhook is configured. Event delivery is ${event.discordEnabled ? "enabled" : "paused"}.`
      : "No event webhook is configured.",
    requiredEnv: [],
    missingEnv: [],
    enabledForEvent: event.discordConfigured && event.discordEnabled,
    capabilities: {
      configure: inAppCapability("Configure Discord", discordSettingsHref),
      test: inAppCapability("Test in settings", discordSettingsHref),
      toggle: inAppCapability("Manage event toggle", discordSettingsHref),
    },
  };

  // F-18 display priority within ESP & Community:
  // Beehiiv → Monday.com → Mailchimp → Kit.
  const monday = envCard({
    id: "monday",
    name: "Monday.com",
    category: "ESP & Community",
    description:
      "Push event registrations and sponsors to Monday.com boards via CRM sync. Token stays in MONDAY_API_TOKEN; board ids are non-secret event config.",
    groups: [["MONDAY_API_TOKEN"]],
    env,
    // Configure uses the inventory config popout (board ids). Toggle is the
    // EventIntegration.enabled switch on this page.
    configure: deploymentCapability("Configure board mapping"),
    test: unavailableCapability("Use sync actions to verify"),
    toggle: deploymentCapability("Event toggle on this page"),
  });

  // #881: Twenty CRM export valve (REST + Bearer). AGPL — API only, never bundle.
  const twenty = envCard({
    id: "twenty",
    name: "Twenty CRM",
    category: "CRM",
    description:
      "One-way export of registrations and sponsors to Twenty (self-hosted or cloud) via REST. ConferenceOS stays system of record. Key stays in TWENTY_API_KEY; object names are non-secret event config. 100 req/min, batch max 60.",
    groups: [["TWENTY_API_KEY"]],
    env,
    configure: deploymentCapability("Configure object mapping"),
    test: unavailableCapability("Use sync actions to verify"),
    toggle: deploymentCapability("Event toggle on this page"),
  });

  // #83 B42: built-in local CRM is always available (only DATABASE_URL).
  // Graceful default when no external CRM adapter is configured.
  const crmHref = `/organizer/events/${eventSlug}/crm`;
  const localCrm: IntegrationCardDto = {
    id: "local-crm",
    name: "Local CRM",
    category: "CRM",
    description:
      "Built-in contact and relationship management over people and orgs already in ConferenceOS. Always on — no external CRM required.",
    status: "connected",
    statusLabel: "Connected",
    statusDetail:
      "Uses your ConferenceOS database only. Notes, tasks, tags, activity timeline, and sponsor pipeline are available without any API keys.",
    requiredEnv: [],
    missingEnv: [],
    enabledForEvent: true,
    capabilities: {
      configure: inAppCapability("Open local CRM", crmHref),
      test: unavailableCapability("Always available"),
      toggle: unavailableCapability("Always on"),
    },
  };

  return [
    envCard({
      id: "clerk",
      name: "Clerk",
      category: "Authentication",
      description:
        "Protect organizer and account routes with Clerk authentication.",
      groups: [["CLERK_SECRET_KEY"], ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY"]],
      env,
      configure: deploymentCapability(),
    }),
    envCard({
      id: "stripe",
      name: "Stripe",
      category: "Payments",
      description: "Process ticket payments and verify Stripe webhook events.",
      groups: [["STRIPE_SECRET_KEY"], ["STRIPE_WEBHOOK_SECRET"]],
      env,
    }),
    // #781: Luma calendar API key is deployment-managed; per-event Luma event
    // / calendar ids are non-secret EventIntegration.config (see config-fields).
    envCard({
      id: "luma",
      name: "Luma",
      category: "Payments",
      description:
        "Read guests, ticket types, and calendar events from Luma for paid registration. Calendar API key stays in LUMA_API_KEY (200 req/min); link this event’s Luma ids in Configure.",
      groups: [["LUMA_API_KEY"]],
      env,
      // Configure uses the inventory config popout (event/calendar ids). Toggle
      // is the EventIntegration.enabled switch on this page.
      configure: deploymentCapability("Configure Luma event ids"),
      test: unavailableCapability("No in-app test"),
      toggle: deploymentCapability("Event toggle on this page"),
    }),
    envCard({
      id: "resend",
      name: "Resend",
      category: "Communications",
      description: "Deliver transactional and organizer-authored email.",
      groups: [["RESEND_API_KEY"]],
      env,
    }),
    envCard({
      id: "twilio",
      name: "Twilio",
      category: "Communications",
      description: "Deliver optional SMS messages with a configured sender.",
      groups: [
        ["TWILIO_ACCOUNT_SID"],
        ["TWILIO_AUTH_TOKEN"],
        [
          "TWILIO_MESSAGING_SERVICE_SID",
          "TWILIO_PHONE_NUMBER",
          "TWILIO_FROM_NUMBER",
        ],
      ],
      env,
    }),
    envCard({
      id: "web-push",
      name: "Web Push (VAPID)",
      category: "Communications",
      description:
        "Browser push notifications for the installable attendee PWA (session reminders, schedule alerts). Fallback to email/SMS when push is unavailable.",
      groups: [["VAPID_PUBLIC_KEY"], ["VAPID_PRIVATE_KEY"]],
      env,
    }),
    slack,
    discord,
    beehiiv,
    monday,
    mailchimp,
    kit,
    localCrm,
    twenty,
    envCard({
      id: "anthropic",
      name: "Anthropic",
      category: "Media & AI",
      description:
        "Power the optional event help agent when an API key is configured.",
      groups: [["ANTHROPIC_API_KEY"]],
      env,
      enabledForEvent: event.agentEnabled,
      toggle: inAppCapability("Manage event agent", agentSettingsHref),
    }),
    linkedInAdsCard({ eventSlug, env }),
    metaAdsCard({ eventSlug, env }),
    googleAdsCard({ eventSlug, env }),
  ];
}

/**
 * #440 LinkedIn Ads (Campaign Manager / Marketing API).
 * Env-gated OAuth app; connect/disconnect from promotions module.
 */
function linkedInAdsCard({
  eventSlug,
  env,
}: {
  eventSlug: string;
  env: Environment;
}): IntegrationCardDto {
  const config = getLinkedInAppConfig(env);
  const promotionsHref = `/organizer/events/${eventSlug}/promotions`;
  const connectHref = `/api/integrations/linkedin/connect?eventSlug=${encodeURIComponent(eventSlug)}`;

  if (!config.configured) {
    return {
      id: "linkedin-ads",
      name: "LinkedIn Ads",
      category: "Marketing & Ads",
      description:
        "Create and manage Campaign Manager ads from promotions assets via the LinkedIn Marketing API (OAuth).",
      status: "not_configured",
      statusLabel: "Not configured",
      statusDetail:
        config.missingEnv.length > 0
          ? `Missing deployment env: ${config.missingEnv.join(", ")}.`
          : "LinkedIn Marketing credentials are not configured.",
      requiredEnv: [
        "LINKEDIN_CLIENT_ID",
        "LINKEDIN_CLIENT_SECRET",
        "LINKEDIN_AD_ACCOUNT_ID (or set after OAuth)",
      ],
      missingEnv: config.missingEnv,
      enabledForEvent: null,
      capabilities: {
        configure: deploymentCapability("Set LinkedIn app env vars"),
        test: unavailableCapability("Configure credentials first"),
        toggle: unavailableCapability("Connect after env is set"),
      },
    };
  }

  // Env present — treat as connected when service token is set; OAuth connect
  // state is refined on the promotions page (DB tokens not read here to keep
  // catalog sync and free of DB).
  const serviceConnected = config.envAccessToken && Boolean(config.adAccountId);
  const status: IntegrationStatus = serviceConnected
    ? "connected"
    : config.clientId && config.hasClientSecret
      ? "connected"
      : "error";

  return {
    id: "linkedin-ads",
    name: "LinkedIn Ads",
    category: "Marketing & Ads",
    description:
      "Create and manage Campaign Manager ads from promotions assets via the LinkedIn Marketing API (OAuth).",
    status,
    statusLabel: statusLabel(status),
    statusDetail: serviceConnected
      ? `Service token + ad account ${config.adAccountId} detected. Manage campaigns on Promotions.`
      : "OAuth app credentials detected. Connect on Promotions to authorize Campaign Manager, or set LINKEDIN_ACCESS_TOKEN.",
    requiredEnv: [
      "LINKEDIN_CLIENT_ID",
      "LINKEDIN_CLIENT_SECRET",
      "LINKEDIN_AD_ACCOUNT_ID (or set after OAuth)",
    ],
    missingEnv: config.adAccountId ? [] : ["LINKEDIN_AD_ACCOUNT_ID (optional until connect)"],
    enabledForEvent: null,
    capabilities: {
      configure: inAppCapability("Open promotions / LinkedIn", promotionsHref),
      test: inAppCapability("Connect OAuth", connectHref),
      toggle: inAppCapability("Manage on Promotions", promotionsHref),
    },
  };
}

/**
 * #438 Meta Ads (Marketing API / Graph).
 * Env-gated OAuth app; connect/disconnect from promotions module.
 */
function metaAdsCard({
  eventSlug,
  env,
}: {
  eventSlug: string;
  env: Environment;
}): IntegrationCardDto {
  const config = getMetaAppConfig(env);
  const promotionsHref = `/organizer/events/${eventSlug}/promotions`;
  const connectHref = `/api/integrations/meta/connect?eventSlug=${encodeURIComponent(eventSlug)}`;

  if (!config.configured) {
    return {
      id: "meta-ads",
      name: "Meta Ads",
      category: "Marketing & Ads",
      description:
        "Create and manage Facebook/Instagram campaigns from promotions assets via the Meta Marketing API (OAuth).",
      status: "not_configured",
      statusLabel: "Not configured",
      statusDetail:
        config.missingEnv.length > 0
          ? `Missing deployment env: ${config.missingEnv.join(", ")}.`
          : "Meta Ads credentials are not configured.",
      requiredEnv: [
        "META_APP_ID",
        "META_APP_SECRET",
        "META_ADS_AD_ACCOUNT_ID (or set after OAuth)",
        "META_ADS_PAGE_ID (for link-ad creatives)",
      ],
      missingEnv: config.missingEnv,
      enabledForEvent: null,
      capabilities: {
        configure: deploymentCapability("Set Meta app env vars"),
        test: unavailableCapability("Configure credentials first"),
        toggle: unavailableCapability("Connect after env is set"),
      },
    };
  }

  const serviceConnected = config.envAccessToken && Boolean(config.adAccountId);
  const status: IntegrationStatus = serviceConnected
    ? "connected"
    : config.appId && config.hasAppSecret
      ? "connected"
      : "error";

  return {
    id: "meta-ads",
    name: "Meta Ads",
    category: "Marketing & Ads",
    description:
      "Create and manage Facebook/Instagram campaigns from promotions assets via the Meta Marketing API (OAuth).",
    status,
    statusLabel: statusLabel(status),
    statusDetail: serviceConnected
      ? `Service token + ad account ${config.adAccountId} detected. Manage campaigns on Promotions.`
      : "OAuth app credentials detected. Connect on Promotions to authorize Marketing API, or set META_ADS_ACCESS_TOKEN.",
    requiredEnv: [
      "META_APP_ID",
      "META_APP_SECRET",
      "META_ADS_AD_ACCOUNT_ID (or set after OAuth)",
      "META_ADS_PAGE_ID (for link-ad creatives)",
    ],
    missingEnv: [
      ...(config.adAccountId
        ? []
        : ["META_ADS_AD_ACCOUNT_ID (optional until connect)"]),
      ...(config.pageId
        ? []
        : ["META_ADS_PAGE_ID (required for creatives)"]),
    ],
    enabledForEvent: null,
    capabilities: {
      configure: inAppCapability("Open promotions / Meta", promotionsHref),
      test: inAppCapability("Connect OAuth", connectHref),
      toggle: inAppCapability("Manage on Promotions", promotionsHref),
    },
  };
}

/**
 * #439 Google Ads (Google Ads API + OAuth).
 * Env-gated OAuth app + developer token; connect/disconnect from promotions.
 */
function googleAdsCard({
  eventSlug,
  env,
}: {
  eventSlug: string;
  env: Environment;
}): IntegrationCardDto {
  const config = getGoogleAdsAppConfig(env);
  const promotionsHref = `/organizer/events/${eventSlug}/promotions`;
  const connectHref = `/api/integrations/google-ads/connect?eventSlug=${encodeURIComponent(eventSlug)}`;

  if (!config.configured) {
    return {
      id: "google-ads",
      name: "Google Ads",
      category: "Marketing & Ads",
      description:
        "Create and manage Search campaigns, ad groups, and responsive search ads from promotions assets via the Google Ads API (OAuth).",
      status: "not_configured",
      statusLabel: "Not configured",
      statusDetail:
        config.missingEnv.length > 0
          ? `Missing deployment env: ${config.missingEnv.join(", ")}.`
          : "Google Ads credentials are not configured.",
      requiredEnv: [
        "GOOGLE_ADS_CLIENT_ID",
        "GOOGLE_ADS_CLIENT_SECRET",
        "GOOGLE_ADS_DEVELOPER_TOKEN",
        "GOOGLE_ADS_CUSTOMER_ID (or set after OAuth)",
      ],
      missingEnv: config.missingEnv,
      enabledForEvent: null,
      capabilities: {
        configure: deploymentCapability("Set Google Ads app env vars"),
        test: unavailableCapability("Configure credentials first"),
        toggle: unavailableCapability("Connect after env is set"),
      },
    };
  }

  const serviceConnected =
    (config.envAccessToken || config.envRefreshToken) &&
    Boolean(config.customerId);
  const status: IntegrationStatus = serviceConnected
    ? "connected"
    : config.clientId && config.hasClientSecret && config.hasDeveloperToken
      ? "connected"
      : "error";

  return {
    id: "google-ads",
    name: "Google Ads",
    category: "Marketing & Ads",
    description:
      "Create and manage Search campaigns, ad groups, and responsive search ads from promotions assets via the Google Ads API (OAuth).",
    status,
    statusLabel: statusLabel(status),
    statusDetail: serviceConnected
      ? `Service token + customer ${config.customerId} detected. Manage campaigns on Promotions.`
      : "OAuth app credentials detected. Connect on Promotions to authorize Google Ads, or set GOOGLE_ADS_REFRESH_TOKEN.",
    requiredEnv: [
      "GOOGLE_ADS_CLIENT_ID",
      "GOOGLE_ADS_CLIENT_SECRET",
      "GOOGLE_ADS_DEVELOPER_TOKEN",
      "GOOGLE_ADS_CUSTOMER_ID (or set after OAuth)",
    ],
    missingEnv: config.customerId
      ? []
      : ["GOOGLE_ADS_CUSTOMER_ID (optional until connect)"],
    enabledForEvent: null,
    capabilities: {
      configure: inAppCapability("Open promotions / Google Ads", promotionsHref),
      test: inAppCapability("Connect OAuth", connectHref),
      toggle: inAppCapability("Manage on Promotions", promotionsHref),
    },
  };
}
