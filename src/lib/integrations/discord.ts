/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

/**
 * Optional Discord channel announcements via Incoming Webhooks. Per-event
 * webhook URL is stored on DiscordIntegration (encrypted when
 * SECRETS_ENCRYPTION_KEY is set). No discord.js dependency — posts with
 * fetch, same contract as twilio/slack: when unconfigured, degrades to
 * { success: false, skipped: true } rather than throwing. Only DATABASE_URL
 * is required for the app to boot.
 */

export const DISCORD_TRIGGERS = [
  'ANNOUNCEMENT',
  'NEW_REGISTRATION',
  'CFP_SUBMISSION',
  'TICKET_MILESTONE',
  'PRODUCTION_TASK',
] as const;

export type DiscordTriggerName = (typeof DISCORD_TRIGGERS)[number];

export interface DiscordSettingsDto {
  configured: boolean;
  enabled: boolean;
  triggers: DiscordTriggerName[];
}

export interface DiscordMessageInput {
  eventName: string;
  title: string;
  body: string;
  details?: Array<{ label: string; value: string }>;
}

export interface DiscordWebhookPayload {
  content: string;
  embeds: Array<{
    title: string;
    description: string;
    fields?: Array<{ name: string; value: string; inline: false }>;
  }>;
}

export interface SendDiscordResult {
  success: boolean;
  skipped?: boolean;
  error?: string;
  status?: number;
}

const ALLOWED_DISCORD_HOSTS = new Set([
  'discord.com',
  'discordapp.com',
]);
// Discord webhook path: /api/webhooks/{snowflake id}/{token}
const DISCORD_WEBHOOK_PATH =
  /^\/api\/webhooks\/\d{17,20}\/[A-Za-z0-9_-]{20,200}$/;

function truncate(value: string, maxLength: number): string {
  const normalized = value.trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

/**
 * Incoming webhooks are credentials and an outbound request target. Restrict
 * them to Discord-controlled HTTPS endpoints so a saved value cannot become an
 * SSRF or redirect-pivot primitive.
 */
export function normalizeDiscordWebhookUrl(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;

  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return null;
    if (!ALLOWED_DISCORD_HOSTS.has(url.hostname.toLowerCase())) return null;
    if (url.username || url.password || url.port || url.search || url.hash) {
      return null;
    }
    if (!DISCORD_WEBHOOK_PATH.test(url.pathname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Deliberately accepts only the non-secret projection used by React. Keeping
 * this mapper here makes accidental webhook serialization testable.
 */
export function toDiscordSettingsDto(
  config:
    | {
        enabled: boolean;
        triggers: readonly string[];
      }
    | null
): DiscordSettingsDto {
  return {
    configured: config !== null,
    enabled: config?.enabled === true,
    triggers: DISCORD_TRIGGERS.filter((trigger) =>
      config?.triggers.includes(trigger)
    ),
  };
}

export function formatDiscordMessage(
  message: DiscordMessageInput
): DiscordWebhookPayload {
  const eventName = truncate(message.eventName || 'ConferenceOS event', 80);
  const title = truncate(message.title || 'Event update', 200);
  const body = truncate(message.body || 'An event update is available.', 2_500);
  const fields = (message.details ?? [])
    .map(({ label, value }) => {
      const name = truncate(label, 80);
      const fieldValue = truncate(value, 240);
      return name && fieldValue
        ? { name, value: fieldValue, inline: false as const }
        : null;
    })
    .filter((field): field is { name: string; value: string; inline: false } =>
      Boolean(field)
    )
    .slice(0, 8);
  const content = truncate(`${eventName}: ${title} — ${body}`, 2_000);
  const embedTitle = truncate(`${eventName}: ${title}`, 256);
  const description = truncate(body, 4_000);

  return {
    content,
    embeds: [
      {
        title: embedTitle,
        description,
        ...(fields.length > 0 ? { fields } : {}),
      },
    ],
  };
}

export async function sendDiscordMessage({
  webhookUrl,
  message,
}: {
  webhookUrl: string | null | undefined;
  message: DiscordMessageInput;
}): Promise<SendDiscordResult> {
  if (!webhookUrl?.trim()) {
    return { success: false, skipped: true, error: 'Discord not configured' };
  }

  const normalizedUrl = normalizeDiscordWebhookUrl(webhookUrl);
  if (!normalizedUrl) {
    return { success: false, error: 'Discord webhook URL is invalid' };
  }

  try {
    const response = await fetch(normalizedUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(formatDiscordMessage(message)),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      return {
        success: false,
        status: response.status,
        error: `Discord rejected the message (${response.status})`,
      };
    }

    return { success: true, status: response.status };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error && error.name === 'TimeoutError'
          ? 'Discord request timed out'
          : 'Discord provider request failed',
    };
  }
}
