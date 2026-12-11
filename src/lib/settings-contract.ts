/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const MAX_VALUE_BULLETS = 5;
export const DELETE_REFUSAL =
  "This event cannot be deleted because volunteer program records are preserved. A saved program, profile, waiver version, acceptance, or benefit grant stays with the event. Disabling applications does not remove those records.";
export const TRACKING_FAILURE =
  "Custom snippets must be <script src> tags from an approved host. Contact support to add a new provider.";
export const NOTIFICATION_TRIGGERS = ['ANNOUNCEMENT', 'NEW_REGISTRATION', 'CFP_SUBMISSION', 'TICKET_MILESTONE', 'PRODUCTION_TASK'] as const;
export const SETTINGS_REFUSALS = {
  not_saved: 'Changes were not saved. Check your access and try again.',
  branding_url: 'Event logo URL must be a site-relative path or a valid public HTTPS web address.',
  travel_conflict: 'Travel content was updated elsewhere. Reload and try again.',
  travel_invalid: 'Travel settings were not saved. Check hotel names, booking links, and dates.',
  ticket_url: 'External ticket URL must be a valid HTTPS web address.',
  avatar_url: 'Agent avatar URL must be a valid web address.',
  roi: 'ROI values must be realistic (100,000 or less).',
  bullets: `At most ${MAX_VALUE_BULLETS} value bullets.`,
  provider_rejected: 'The webhook provider rejected the test message. Check that the webhook still exists and allows messages.',
  volunteer_records: DELETE_REFUSAL,
} as const;
export function settingsRefusal(code: keyof typeof SETTINGS_REFUSALS) {
  return { ok: false as const, code, error: SETTINGS_REFUSALS[code] };
}
export const integrationMessages = (provider: 'Slack' | 'Discord') => ({
  invalid: `Invalid ${provider} configuration`, triggers: `Choose valid ${provider} notification triggers`,
  missing: 'Event not found', url: `Enter a valid ${provider} Incoming Webhook URL before saving this integration`,
  unconfigured: `${provider} not configured`, invalidUrl: `${provider} webhook URL is invalid`,
  decryption: `Stored ${provider} webhook could not be decrypted`,
  timeout: `${provider} request timed out`, failed: `${provider} provider request failed`,
});
export const integrationErrors = (provider: 'Slack' | 'Discord') => Object.values(integrationMessages(provider));
