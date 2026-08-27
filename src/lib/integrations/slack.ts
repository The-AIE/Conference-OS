/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

export const SLACK_TRIGGERS = [
  'ANNOUNCEMENT',
  'NEW_REGISTRATION',
  'CFP_SUBMISSION',
  'TICKET_MILESTONE',
  'PRODUCTION_TASK',
] as const;

export type SlackTriggerName = (typeof SLACK_TRIGGERS)[number];

export interface SlackSettingsDto {
  configured: boolean;
  enabled: boolean;
  triggers: SlackTriggerName[];
}

export interface SlackMessageInput {
  eventName: string;
  title: string;
  body: string;
  details?: Array<{ label: string; value: string }>;
}

export interface SlackWebhookPayload {
  text: string;
  blocks: Array<
    | {
        type: 'header';
        text: { type: 'plain_text'; text: string; emoji: true };
      }
    | {
        type: 'section';
        text: { type: 'plain_text'; text: string; emoji: true };
      }
  >;
}

export interface SendSlackResult {
  success: boolean;
  skipped?: boolean;
  error?: string;
  status?: number;
}

const ALLOWED_SLACK_HOSTS = new Set([
  'hooks.slack.com',
  'hooks.slack-gov.com',
]);
const SLACK_WEBHOOK_PATH = /^\/services\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/;

function truncate(value: string, maxLength: number): string {
  const normalized = value.trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

/**
 * Incoming webhooks are credentials and an outbound request target. Restrict
 * them to Slack-controlled HTTPS endpoints so a saved value cannot become an
 * SSRF or redirect-pivot primitive.
 */
export function normalizeSlackWebhookUrl(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;

  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return null;
    if (!ALLOWED_SLACK_HOSTS.has(url.hostname.toLowerCase())) return null;
    if (url.username || url.password || url.port || url.search || url.hash) {
      return null;
    }
    if (!SLACK_WEBHOOK_PATH.test(url.pathname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Deliberately accepts only the non-secret projection used by React. Keeping
 * this mapper here makes accidental webhook serialization testable.
 */
export function toSlackSettingsDto(
  config:
    | {
        enabled: boolean;
        triggers: readonly string[];
      }
    | null
): SlackSettingsDto {
  return {
    configured: config !== null,
    enabled: config?.enabled === true,
    triggers: SLACK_TRIGGERS.filter((trigger) =>
      config?.triggers.includes(trigger)
    ),
  };
}

export function formatSlackMessage(
  message: SlackMessageInput
): SlackWebhookPayload {
  const eventName = truncate(message.eventName || 'ConferenceOS event', 80);
  const title = truncate(message.title || 'Event update', 120);
  const body = truncate(message.body || 'An event update is available.', 2_500);
  const details = (message.details ?? [])
    .map(({ label, value }) => {
      const safeLabel = truncate(label, 80);
      const safeValue = truncate(value, 240);
      return safeLabel && safeValue ? `${safeLabel}: ${safeValue}` : '';
    })
    .filter(Boolean)
    .slice(0, 8);
  const section = truncate([body, ...details].join('\n'), 3_000);
  const fallback = truncate(`${eventName}: ${title} — ${body}`, 4_000);

  return {
    text: fallback,
    blocks: [
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: truncate(`${eventName}: ${title}`, 150),
          emoji: true,
        },
      },
      {
        type: 'section',
        text: { type: 'plain_text', text: section, emoji: true },
      },
    ],
  };
}

export async function sendSlackMessage({
  webhookUrl,
  message,
}: {
  webhookUrl: string | null | undefined;
  message: SlackMessageInput;
}): Promise<SendSlackResult> {
  if (!webhookUrl?.trim()) {
    return { success: false, skipped: true, error: 'Slack not configured' };
  }

  const normalizedUrl = normalizeSlackWebhookUrl(webhookUrl);
  if (!normalizedUrl) {
    return { success: false, error: 'Slack webhook URL is invalid' };
  }

  try {
    const response = await fetch(normalizedUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(formatSlackMessage(message)),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      return {
        success: false,
        status: response.status,
        error: `Slack rejected the message (${response.status})`,
      };
    }

    return { success: true, status: response.status };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error && error.name === 'TimeoutError'
          ? 'Slack request timed out'
          : 'Slack provider request failed',
    };
  }
}
