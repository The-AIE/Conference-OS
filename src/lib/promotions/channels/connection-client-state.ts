/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Prepare AdChannelConnectionState for organizer UI (#1219):
 * apply deployment-wide enable toggle + mask credentials-adjacent ids.
 */

import {
  channelDisabledMessage,
  isAdsChannelEnabled,
  maskAdAccountIdentifier,
  maskSensitiveIdsInText,
  type AdsChannelToggles,
} from '../ads-channel-toggles';
import type { AdChannelConnectionState } from './types';

/**
 * True when the label is a human status phrase, not an account id to mask.
 * e.g. "OAuth connected (no ad account)" must not become "Ad account …unt)".
 */
function isNonIdentifierAccountLabel(label: string): boolean {
  const trimmed = label.trim();
  if (!trimmed) return true;
  // Known status phrases from channel connection resolvers.
  if (/oauth connected/i.test(trimmed)) return true;
  if (/no ad account/i.test(trimmed)) return true;
  if (/not connected/i.test(trimmed)) return true;
  // Pure status text without a long digit run / act_ id is not an identifier.
  const hasActId = /act_\d+/i.test(trimmed);
  const digits = trimmed.replace(/\D/g, '');
  if (!hasActId && digits.length < 6) return true;
  return false;
}

/**
 * Mask an accountLabel for the browser. Preserves non-identifier phrases;
 * masks Ad account / Customer ids to last-4 only.
 */
export function maskAccountLabelForClient(
  accountLabel: string | null | undefined,
): string | null {
  if (!accountLabel) return null;
  const trimmed = accountLabel.trim();
  if (!trimmed) return null;
  if (isNonIdentifierAccountLabel(trimmed)) {
    return trimmed;
  }
  const rawId =
    trimmed.replace(/^(Ad account|Customer)\s+/i, '') || trimmed;
  const masked = maskAdAccountIdentifier(rawId);
  if (!masked) return null;
  if (/^customer\s+/i.test(trimmed)) {
    return `Customer ${masked}`;
  }
  if (/^ad account\s+/i.test(trimmed)) {
    return `Ad account ${masked}`;
  }
  return masked;
}

/**
 * Merge organizer toggle + mask account identifiers before serializing to
 * the browser. Never includes tokens or full ad-account ids.
 *
 * Credential connection flags stay truthful (so "Connect" is not re-offered
 * when OAuth is fine but the channel is toggled off). Callers must gate
 * manage / test actions on `enabled` as well as `connected`.
 */
export function prepareConnectionStateForClient(
  state: AdChannelConnectionState,
  toggles: AdsChannelToggles,
): AdChannelConnectionState {
  const enabled = isAdsChannelEnabled(state.channel, toggles);
  const accountLabel = maskAccountLabelForClient(state.accountLabel);

  const base: AdChannelConnectionState = {
    ...state,
    enabled,
    accountLabel,
    statusDetail: maskSensitiveIdsInText(state.statusDetail),
  };

  if (!enabled) {
    return {
      ...base,
      statusDetail: channelDisabledMessage(state.channel),
      // Drop missingEnv noise while the channel is intentionally off.
      missingEnv: [],
    };
  }

  return base;
}
