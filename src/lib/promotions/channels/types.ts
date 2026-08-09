/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Shared ad-channel adapter interface for paid promotion channels
 * (Meta #438, LinkedIn #440, Google #439).
 *
 * Channel implementations consume the versioned AdAssetPackage from the
 * promotions foundation (#436) and must preserve UTM-tagged landing URLs.
 */

import type { AdAssetPackage } from '../types';

export type AdChannelId = 'meta' | 'google' | 'linkedin';

export type AdChannelConnectionStatus =
  | 'not_configured'
  | 'disconnected'
  | 'connected'
  | 'error';

export interface AdChannelConnectionState {
  channel: AdChannelId;
  /** App credentials (client id/secret) present and non-placeholder. */
  configured: boolean;
  /** OAuth tokens present and status is CONNECTED. */
  connected: boolean;
  status: AdChannelConnectionStatus;
  /** Human-readable credential / connection detail for organizers. */
  statusDetail: string;
  /**
   * Non-secret account label for UI. Prefer a masked identifier — never ship
   * full ad-account ids or tokens to the client (#1219).
   */
  accountLabel?: string | null;
  missingEnv?: string[];
  /**
   * Organizer deployment-wide toggle (#1219). When false the channel must not
   * be offered or used for campaign create/manage even if credentials exist.
   * Defaults to true when omitted (pre-toggle clients / tests).
   */
  enabled?: boolean;
}

export type AdCampaignLifecycleStatus =
  | 'DRAFT'
  | 'ACTIVE'
  | 'PAUSED'
  | 'ARCHIVED'
  | 'ERROR';

export interface CreateChannelCampaignInput {
  event: { id: string; slug: string; name: string };
  /** Versioned package from AI asset generation — source of copy + UTMs. */
  package: AdAssetPackage;
  assetSetId?: string;
  /** Optional display name override; defaults from event + intent. */
  name?: string;
  /** Daily budget as a decimal string (e.g. "25.00"). */
  dailyBudgetAmount?: string;
  currencyCode?: string;
  /**
   * Create as DRAFT (safe default) or ACTIVE. LinkedIn may still hold
   * campaigns until billing / review completes on their side.
   */
  status?: 'DRAFT' | 'ACTIVE' | 'PAUSED';
}

export interface ChannelCreativeResult {
  externalCreativeId?: string;
  landingUrl: string;
  headline: string;
  variantIndex: number;
}

export interface CreateChannelCampaignResult {
  success: boolean;
  externalCampaignId?: string;
  externalCampaignGroupId?: string;
  creatives?: ChannelCreativeResult[];
  /** All landing URLs applied to creatives — must retain UTMs. */
  landingUrls?: string[];
  error?: string;
  /** True when failure is due to missing/invalid credentials. */
  credentialError?: boolean;
}

export interface ChannelCampaignSummary {
  externalCampaignId: string;
  name: string;
  status: string;
  landingUrl?: string | null;
}

export interface UpdateChannelCampaignStatusResult {
  success: boolean;
  status?: string;
  error?: string;
  credentialError?: boolean;
}

export interface AdChannelConnectionTestResult {
  ok: boolean;
  error?: string;
  detail?: string;
}

/**
 * Paid ad channel adapter. Meta / Google / LinkedIn implement this shape so
 * the promotions module can call one interface.
 */
export interface AdChannelAdapter {
  readonly channel: AdChannelId;

  getConnectionState(): Promise<AdChannelConnectionState>;

  testConnection(): Promise<AdChannelConnectionTestResult>;

  /**
   * Create a paid campaign (+ creatives as API allows) from an asset package.
   * Implementations MUST pass through each variant's landingUrl without
   * stripping utm_* query params.
   */
  createCampaignFromPackage(
    input: CreateChannelCampaignInput
  ): Promise<CreateChannelCampaignResult>;

  updateCampaignStatus(input: {
    externalCampaignId: string;
    status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED' | 'DRAFT';
  }): Promise<UpdateChannelCampaignStatusResult>;
}

/** Assert every landing URL still carries required UTM keys. */
export function assertLandingUrlsKeepUtms(
  urls: string[]
): { ok: true } | { ok: false; error: string } {
  for (const url of urls) {
    try {
      const parsed = new URL(url);
      if (
        !parsed.searchParams.get('utm_source') ||
        !parsed.searchParams.get('utm_medium') ||
        !parsed.searchParams.get('utm_campaign')
      ) {
        return {
          ok: false,
          error: `Landing URL missing required UTM params: ${url}`,
        };
      }
    } catch {
      return { ok: false, error: `Invalid landing URL: ${url}` };
    }
  }
  return { ok: true };
}
