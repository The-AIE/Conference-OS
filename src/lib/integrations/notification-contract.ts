/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// Separate provider allowlists can evolve without accepting the other provider's triggers.
export const SLACK_TRIGGERS = ['ANNOUNCEMENT', 'NEW_REGISTRATION', 'CFP_SUBMISSION', 'TICKET_MILESTONE', 'PRODUCTION_TASK'] as const;
export const DISCORD_TRIGGERS = ['ANNOUNCEMENT', 'NEW_REGISTRATION', 'CFP_SUBMISSION', 'TICKET_MILESTONE', 'PRODUCTION_TASK'] as const;
export const integrationMessages = (provider: 'Slack' | 'Discord') => ({
  invalid: `Invalid ${provider} configuration`, triggers: `Choose valid ${provider} notification triggers`,
  missing: 'Event not found', url: `Enter a valid ${provider} Incoming Webhook URL before saving this integration`,
  unconfigured: `${provider} not configured`, invalidUrl: `${provider} webhook URL is invalid`,
  decryption: `Stored ${provider} webhook could not be decrypted`,
  timeout: `${provider} request timed out`, failed: `${provider} provider request failed`,
});
export const integrationErrors = (provider: 'Slack' | 'Discord') => Object.values(integrationMessages(provider));
