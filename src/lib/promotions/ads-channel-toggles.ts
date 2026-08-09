/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for deployment-wide paid-ad channel toggles (#1219).
 *
 * Precedence mirrors SiteIntegrationSettings ESP dual-read:
 * - Settings row present → row booleans are authoritative.
 * - Settings row absent → treat every channel as enabled (env / OAuth
 *   connection remains the only gate, same as pre-toggle behaviour).
 *
 * These helpers never touch credentials or account ids.
 */

import type { AdChannelId } from './channels/types';

export type AdsChannelToggles = {
  metaAdsEnabled: boolean;
  linkedInAdsEnabled: boolean;
  googleAdsEnabled: boolean;
};

export const DEFAULT_ADS_CHANNEL_TOGGLES: AdsChannelToggles = {
  metaAdsEnabled: true,
  linkedInAdsEnabled: true,
  googleAdsEnabled: true,
};

/**
 * Resolve organizer-facing channel enablement from an optional settings row.
 * Null/undefined row means "not yet configured" → fall back to all-on.
 */
export function resolveAdsChannelTogglesFromRow(
  row: Partial<AdsChannelToggles> | null | undefined,
): AdsChannelToggles {
  if (!row) {
    return { ...DEFAULT_ADS_CHANNEL_TOGGLES };
  }
  return {
    metaAdsEnabled:
      typeof row.metaAdsEnabled === 'boolean'
        ? row.metaAdsEnabled
        : DEFAULT_ADS_CHANNEL_TOGGLES.metaAdsEnabled,
    linkedInAdsEnabled:
      typeof row.linkedInAdsEnabled === 'boolean'
        ? row.linkedInAdsEnabled
        : DEFAULT_ADS_CHANNEL_TOGGLES.linkedInAdsEnabled,
    googleAdsEnabled:
      typeof row.googleAdsEnabled === 'boolean'
        ? row.googleAdsEnabled
        : DEFAULT_ADS_CHANNEL_TOGGLES.googleAdsEnabled,
  };
}

export function isAdsChannelEnabled(
  channel: AdChannelId,
  toggles: AdsChannelToggles,
): boolean {
  switch (channel) {
    case 'meta':
      return toggles.metaAdsEnabled;
    case 'linkedin':
      return toggles.linkedInAdsEnabled;
    case 'google':
      return toggles.googleAdsEnabled;
    default: {
      const _exhaustive: never = channel;
      return _exhaustive;
    }
  }
}

export function adsChannelToggleField(
  channel: AdChannelId,
): keyof AdsChannelToggles {
  switch (channel) {
    case 'meta':
      return 'metaAdsEnabled';
    case 'linkedin':
      return 'linkedInAdsEnabled';
    case 'google':
      return 'googleAdsEnabled';
    default: {
      const _exhaustive: never = channel;
      return _exhaustive;
    }
  }
}

/**
 * Mask a credentials-adjacent account identifier for client UI.
 * Shows only the last 4 digits (or characters) — never the full id.
 */
export function maskAdAccountIdentifier(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length >= 4) {
    return `…${digits.slice(-4)}`;
  }
  if (trimmed.length <= 4) {
    return '••••';
  }
  return `…${trimmed.slice(-4)}`;
}

/**
 * Strip long numeric / act_ account ids from free-text status detail before
 * serializing connection state to the browser.
 */
export function maskSensitiveIdsInText(text: string): string {
  return text
    .replace(/act_\d+/gi, (match) => {
      const digits = match.replace(/\D/g, '');
      return digits.length >= 4 ? `act_…${digits.slice(-4)}` : 'act_••••';
    })
    .replace(/\b\d{6,}\b/g, (match) => `…${match.slice(-4)}`);
}

export function channelDisabledMessage(channel: AdChannelId): string {
  switch (channel) {
    case 'meta':
      return 'Meta Ads is turned off for this deployment. Turn the channel on to create or manage campaigns.';
    case 'linkedin':
      return 'LinkedIn Ads is turned off for this deployment. Turn the channel on to create or manage campaigns.';
    case 'google':
      return 'Google Ads is turned off for this deployment. Turn the channel on to create or manage campaigns.';
    default: {
      const _exhaustive: never = channel;
      return _exhaustive;
    }
  }
}
