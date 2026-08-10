/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  channelDisabledMessage,
  isAdsChannelEnabled,
  maskAdAccountIdentifier,
  maskSensitiveIdsInText,
  resolveAdsChannelTogglesFromRow,
} from '@/lib/promotions/ads-channel-toggles';
import {
  maskAccountLabelForClient,
  prepareConnectionStateForClient,
} from '@/lib/promotions/channels/connection-client-state';
import type { AdChannelConnectionState } from '@/lib/promotions/channels/types';

describe('ads channel toggle precedence (#1219)', () => {
  it('falls back to all-enabled when the settings row is absent', () => {
    expect(resolveAdsChannelTogglesFromRow(null)).toEqual({
      metaAdsEnabled: true,
      linkedInAdsEnabled: true,
      googleAdsEnabled: true,
    });
    expect(resolveAdsChannelTogglesFromRow(undefined)).toEqual({
      metaAdsEnabled: true,
      linkedInAdsEnabled: true,
      googleAdsEnabled: true,
    });
  });

  it('treats the settings row as authoritative when present', () => {
    const toggles = resolveAdsChannelTogglesFromRow({
      metaAdsEnabled: false,
      linkedInAdsEnabled: true,
      googleAdsEnabled: false,
    });
    expect(toggles.metaAdsEnabled).toBe(false);
    expect(toggles.linkedInAdsEnabled).toBe(true);
    expect(toggles.googleAdsEnabled).toBe(false);
    expect(isAdsChannelEnabled('meta', toggles)).toBe(false);
    expect(isAdsChannelEnabled('linkedin', toggles)).toBe(true);
    expect(isAdsChannelEnabled('google', toggles)).toBe(false);
  });

  it('fills missing boolean fields with defaults when row is partial', () => {
    const toggles = resolveAdsChannelTogglesFromRow({
      metaAdsEnabled: false,
    });
    expect(toggles.metaAdsEnabled).toBe(false);
    expect(toggles.linkedInAdsEnabled).toBe(true);
    expect(toggles.googleAdsEnabled).toBe(true);
  });
});

describe('masking credentials-adjacent account ids (#1219)', () => {
  it('masks long numeric and act_ account identifiers', () => {
    expect(maskAdAccountIdentifier('act_1234567890')).toBe('…7890');
    expect(maskAdAccountIdentifier('9876543210')).toBe('…3210');
    expect(maskAdAccountIdentifier(null)).toBeNull();
  });

  it('scrubs full account ids from status detail text', () => {
    const scrubbed = maskSensitiveIdsInText(
      'Connected via OAuth. Ad account act_9988776655. Customer 1122334455.',
    );
    expect(scrubbed).not.toContain('9988776655');
    expect(scrubbed).not.toContain('1122334455');
    expect(scrubbed).toContain('…6655');
    expect(scrubbed).toContain('…4455');
  });

  it('masks Meta test-connection style detail that embeds a full act_ id', () => {
    const detail = 'Ad account: act_555566667777 · Currency: USD · Page page_1 ready for creatives.';
    const scrubbed = maskSensitiveIdsInText(detail);
    expect(scrubbed).not.toContain('555566667777');
    expect(scrubbed).toMatch(/act_…7777|…7777/);
  });

  it('preserves the legitimate no-account OAuth label (does not mask into garbage)', () => {
    expect(maskAccountLabelForClient('OAuth connected (no ad account)')).toBe(
      'OAuth connected (no ad account)',
    );
    expect(maskAccountLabelForClient('Ad account act_123456789012')).toMatch(
      /Ad account …\d{4}/,
    );
  });

  it('prepareConnectionStateForClient never ships full account ids', () => {
    const raw: AdChannelConnectionState = {
      channel: 'meta',
      configured: true,
      connected: true,
      status: 'connected',
      statusDetail: 'Connected via OAuth. Ad account act_555566667777.',
      accountLabel: 'Ad account act_555566667777',
      missingEnv: [],
    };
    const client = prepareConnectionStateForClient(raw, {
      metaAdsEnabled: true,
      linkedInAdsEnabled: true,
      googleAdsEnabled: true,
    });
    const serialized = JSON.stringify(client);
    expect(serialized).not.toContain('555566667777');
    expect(serialized).not.toMatch(/act_5555/);
    expect(client.accountLabel).toMatch(/…7777|…6677/);
    expect(client.enabled).toBe(true);
  });

  it('prepareConnectionStateForClient keeps non-identifier labels intact', () => {
    const raw: AdChannelConnectionState = {
      channel: 'meta',
      configured: true,
      connected: true,
      status: 'connected',
      statusDetail: 'Connected via OAuth without an ad account selected.',
      accountLabel: 'OAuth connected (no ad account)',
      missingEnv: [],
    };
    const client = prepareConnectionStateForClient(raw, {
      metaAdsEnabled: true,
      linkedInAdsEnabled: true,
      googleAdsEnabled: true,
    });
    expect(client.accountLabel).toBe('OAuth connected (no ad account)');
    expect(client.accountLabel).not.toMatch(/Ad account …/);
  });

  it('marks a disabled channel without inventing a reconnect requirement', () => {
    const raw: AdChannelConnectionState = {
      channel: 'linkedin',
      configured: true,
      connected: true,
      status: 'connected',
      statusDetail: 'Connected via OAuth. Ad account 4242424242.',
      accountLabel: 'Ad account 4242424242',
    };
    const client = prepareConnectionStateForClient(raw, {
      metaAdsEnabled: true,
      linkedInAdsEnabled: false,
      googleAdsEnabled: true,
    });
    expect(client.enabled).toBe(false);
    expect(client.connected).toBe(true);
    expect(client.statusDetail).toBe(channelDisabledMessage('linkedin'));
    expect(JSON.stringify(client)).not.toContain('4242424242');
  });
});
