/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Spend-provider contract for paid promo channels (#441).
 *
 * Channel create/manage adapters (#438 Meta, #439 Google, #440 LinkedIn)
 * own campaign CRUD. Providers here only pull performance metrics
 * (spend / impressions / clicks) for the attribution loop.
 */

import type { ChannelHint } from '../types';
import type { SpendSnapshot } from '../attribution';

export type SpendProviderId = 'meta' | 'google' | 'linkedin' | 'stub';

export interface SpendFetchRange {
  /** Inclusive start (UTC date preferred). */
  from: Date;
  /** Exclusive end. */
  through: Date;
}

export interface SpendFetchInput {
  eventId: string;
  eventSlug?: string;
  range: SpendFetchRange;
  /**
   * Optional campaign filter — external ids known from local campaign ledgers
   * (e.g. LinkedInAdCampaign.linkedInCampaignId).
   */
  externalCampaignIds?: string[];
}

export interface SpendFetchResult {
  provider: SpendProviderId;
  channel: ChannelHint;
  /** True when credentials are missing / API unavailable — caller should degrade. */
  degraded: boolean;
  reason?: string;
  snapshots: SpendSnapshot[];
}

export interface SpendProvider {
  id: SpendProviderId;
  channel: ChannelHint;
  /** Whether the provider has enough config to attempt a live pull. */
  isConfigured(): boolean | Promise<boolean>;
  fetchPerformance(input: SpendFetchInput): Promise<SpendFetchResult>;
}
