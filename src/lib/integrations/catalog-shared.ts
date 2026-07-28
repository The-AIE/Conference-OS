/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Client-safe integration catalog descriptors (no env evaluation).
 * The server-only builder lives in `catalog.ts`.
 */

export const INTEGRATION_CATEGORIES = [
  "Authentication",
  "Payments",
  "Communications",
  "ESP & Community",
  "CRM",
  "Media & AI",
  "Marketing & Ads",
] as const;

export type IntegrationCategory = (typeof INTEGRATION_CATEGORIES)[number];
export type IntegrationStatus = "not_configured" | "connected" | "error";
export type IntegrationCapabilityMode = "deployment" | "in_app" | "unavailable";

/**
 * Categories expanded by default on the Integrations inventory (progressive
 * disclosure). ESP & Community leads because F-18 prioritizes Beehiiv /
 * Monday.com / Mailchimp for organizers.
 */
export const DEFAULT_OPEN_INTEGRATION_CATEGORIES: readonly IntegrationCategory[] =
  ["ESP & Community"];

/**
 * Display priority for F-18 (lower = earlier). Unknown ids sort after these.
 * Monday.com ships as the CRM adapter (#47) between Beehiiv and Mailchimp.
 */
export const INTEGRATION_DISPLAY_PRIORITY: Readonly<Record<string, number>> = {
  beehiiv: 10,
  monday: 20,
  twenty: 22,
  mailchimp: 30,
  kit: 40,
  "local-crm": 15,
};

export interface IntegrationCapabilityDto {
  mode: IntegrationCapabilityMode;
  label: string;
  href?: string;
}

export interface IntegrationCardDto {
  id: string;
  name: string;
  category: IntegrationCategory;
  description: string;
  status: IntegrationStatus;
  statusLabel: "Not configured" | "Connected" | "Error";
  statusDetail: string;
  requiredEnv: string[];
  missingEnv: string[];
  enabledForEvent: boolean | null;
  capabilities: {
    configure: IntegrationCapabilityDto;
    test: IntegrationCapabilityDto;
    toggle: IntegrationCapabilityDto;
  };
}

export interface IntegrationEventSnapshot {
  espEnabled: boolean;
  espProvider: string | null;
  espListId: string | null;
  agentEnabled: boolean;
  slackConfigured: boolean;
  slackEnabled: boolean;
  discordConfigured: boolean;
  discordEnabled: boolean;
}
