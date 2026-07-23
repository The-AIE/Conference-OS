/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Paid-promo attribution helpers (#441).
 *
 * Joins UTM-tagged registrations (from #141 first/last-touch capture and the
 * #436 promotions UTM contract) with channel spend snapshots so organizers
 * can see cost-per-registration per channel/campaign.
 *
 * Pure functions only — DB access lives in attribution-server.ts.
 */

import {
  DEFAULT_AD_UTM_MEDIUM,
  utmSourceForChannel,
} from './utm';
import type { ChannelHint } from './types';

/** Mediums treated as paid promotion (organic stays out of this loop). */
export const PAID_UTM_MEDIUMS = [
  'paid',
  'cpc',
  'ppc',
  'paid_social',
  'paidsocial',
  'paid-social',
  'display',
  'retargeting',
] as const;

/** Known paid utm_source values from the promotions channel map. */
export const PAID_UTM_SOURCES = [
  'meta',
  'facebook',
  'instagram',
  'fb',
  'ig',
  'google',
  'googleads',
  'adwords',
  'linkedin',
  'li',
  'promotions',
] as const;

export type AttributionTouchModel = 'first' | 'last';

export interface SpendSnapshot {
  channel: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  externalCampaignId?: string;
  spendCents: number;
  impressions: number;
  clicks: number;
  currency?: string;
}

export interface RegistrationAttributionRow {
  source: string | null;
  medium: string | null;
  campaign: string | null;
  /** Ticket revenue in cents for this registration (0 for free/scholarship). */
  revenueCents: number;
}

export interface ChannelRoiRow {
  /** Stable row id for tables / reports. */
  key: string;
  channel: string;
  source: string;
  medium: string;
  campaign: string;
  spendCents: number;
  impressions: number;
  clicks: number;
  registrations: number;
  revenueCents: number;
  /** null when spend is missing or zero regs — UI shows "—" / attributed only. */
  costPerRegistrationCents: number | null;
  /** Revenue / spend when both positive; null otherwise. */
  roas: number | null;
  /** True when spend data was available for this key. */
  hasSpend: boolean;
  currency: string;
}

export function normalizeChannelHint(value: string | null | undefined): ChannelHint {
  const v = (value ?? '').trim().toLowerCase();
  if (v === 'meta' || v === 'facebook' || v === 'instagram' || v === 'fb' || v === 'ig') {
    return 'meta';
  }
  if (v === 'google' || v === 'googleads' || v === 'adwords') {
    return 'google';
  }
  if (v === 'linkedin' || v === 'li') {
    return 'linkedin';
  }
  return 'generic';
}

/** Map a UTM source (or channel label) to the promotions channel hint. */
export function channelFromUtmSource(source: string | null | undefined): ChannelHint {
  return normalizeChannelHint(source);
}

export function isPaidUtmMedium(medium: string | null | undefined): boolean {
  if (!medium) return false;
  const m = medium.trim().toLowerCase();
  return (PAID_UTM_MEDIUMS as readonly string[]).includes(m);
}

export function isPaidUtmSource(source: string | null | undefined): boolean {
  if (!source) return false;
  const s = source.trim().toLowerCase();
  return (PAID_UTM_SOURCES as readonly string[]).includes(s);
}

/**
 * A registration counts as paid-promo attributed when medium is a paid medium
 * OR source is a known paid channel source (covers partial UTM capture).
 */
export function isPaidPromoAttribution(
  source: string | null | undefined,
  medium: string | null | undefined,
): boolean {
  return isPaidUtmMedium(medium) || isPaidUtmSource(source);
}

export function attributionBucketKey(input: {
  source?: string | null;
  medium?: string | null;
  campaign?: string | null;
}): string {
  const source = (input.source ?? '').trim().toLowerCase() || '(direct)';
  const medium =
    (input.medium ?? '').trim().toLowerCase() || DEFAULT_AD_UTM_MEDIUM;
  const campaign = (input.campaign ?? '').trim().toLowerCase() || '(none)';
  return `${source}|${medium}|${campaign}`;
}

export function costPerRegistrationCents(
  spendCents: number,
  registrations: number,
): number | null {
  if (!Number.isFinite(spendCents) || spendCents < 0) return null;
  if (!Number.isFinite(registrations) || registrations <= 0) return null;
  if (spendCents === 0) return null;
  return Math.round(spendCents / registrations);
}

export function roasRatio(revenueCents: number, spendCents: number): number | null {
  if (!Number.isFinite(revenueCents) || !Number.isFinite(spendCents)) return null;
  if (spendCents <= 0) return null;
  return revenueCents / spendCents;
}

export function formatCentsUsd(cents: number | null | undefined): string {
  if (cents == null || !Number.isFinite(cents)) return '—';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

export function formatRoas(roas: number | null | undefined): string {
  if (roas == null || !Number.isFinite(roas)) return '—';
  return `${roas.toFixed(2)}x`;
}

/**
 * Join spend snapshots with registration attribution rows.
 * Missing spend degrades gracefully: rows still appear with hasSpend=false
 * and null costPerRegistrationCents.
 */
export function joinSpendAndRegistrations(input: {
  spend: SpendSnapshot[];
  registrations: RegistrationAttributionRow[];
  /** When true, only include rows that look like paid promo. Default true. */
  paidOnly?: boolean;
}): ChannelRoiRow[] {
  const paidOnly = input.paidOnly !== false;
  const map = new Map<
    string,
    {
      source: string;
      medium: string;
      campaign: string;
      spendCents: number;
      impressions: number;
      clicks: number;
      registrations: number;
      revenueCents: number;
      hasSpend: boolean;
      currency: string;
    }
  >();

  const ensure = (key: string, source: string, medium: string, campaign: string) => {
    let row = map.get(key);
    if (!row) {
      row = {
        source,
        medium,
        campaign,
        spendCents: 0,
        impressions: 0,
        clicks: 0,
        registrations: 0,
        revenueCents: 0,
        hasSpend: false,
        currency: 'USD',
      };
      map.set(key, row);
    }
    return row;
  };

  for (const snap of input.spend) {
    const source = snap.utmSource.trim() || utmSourceForChannel(normalizeChannelHint(snap.channel));
    const medium = snap.utmMedium.trim() || DEFAULT_AD_UTM_MEDIUM;
    const campaign = snap.utmCampaign.trim() || '(none)';
    if (paidOnly && !isPaidPromoAttribution(source, medium)) continue;
    const key = attributionBucketKey({ source, medium, campaign });
    const row = ensure(key, source.toLowerCase(), medium.toLowerCase(), campaign.toLowerCase());
    row.spendCents += Math.max(0, snap.spendCents | 0);
    row.impressions += Math.max(0, snap.impressions | 0);
    row.clicks += Math.max(0, snap.clicks | 0);
    row.hasSpend = true;
    if (snap.currency) row.currency = snap.currency;
  }

  for (const reg of input.registrations) {
    const source = (reg.source ?? '').trim();
    const medium = (reg.medium ?? '').trim();
    const campaign = (reg.campaign ?? '').trim();
    if (paidOnly && !isPaidPromoAttribution(source || null, medium || null)) {
      continue;
    }
    // Still surface unpaid-looking rows only when not filtering; otherwise skip empty.
    if (!source && !medium && !campaign) continue;
    const key = attributionBucketKey({
      source: source || null,
      medium: medium || DEFAULT_AD_UTM_MEDIUM,
      campaign: campaign || null,
    });
    const row = ensure(
      key,
      (source || '(direct)').toLowerCase(),
      (medium || DEFAULT_AD_UTM_MEDIUM).toLowerCase(),
      (campaign || '(none)').toLowerCase(),
    );
    row.registrations += 1;
    row.revenueCents += Math.max(0, reg.revenueCents | 0);
  }

  const rows: ChannelRoiRow[] = [];
  for (const [key, row] of map) {
    const channel = channelFromUtmSource(row.source);
    rows.push({
      key,
      channel,
      source: row.source,
      medium: row.medium,
      campaign: row.campaign,
      spendCents: row.spendCents,
      impressions: row.impressions,
      clicks: row.clicks,
      registrations: row.registrations,
      revenueCents: row.revenueCents,
      costPerRegistrationCents: row.hasSpend
        ? costPerRegistrationCents(row.spendCents, row.registrations)
        : null,
      roas: row.hasSpend ? roasRatio(row.revenueCents, row.spendCents) : null,
      hasSpend: row.hasSpend,
      currency: row.currency,
    });
  }

  rows.sort((a, b) => {
    if (b.spendCents !== a.spendCents) return b.spendCents - a.spendCents;
    if (b.registrations !== a.registrations) return b.registrations - a.registrations;
    return a.key.localeCompare(b.key);
  });

  return rows;
}

/** Roll ChannelRoiRow list up to channel-level totals for summary cards. */
export function aggregateRoiByChannel(rows: ChannelRoiRow[]): ChannelRoiRow[] {
  const map = new Map<string, ChannelRoiRow>();
  for (const row of rows) {
    const existing = map.get(row.channel);
    if (!existing) {
      map.set(row.channel, {
        ...row,
        key: `channel:${row.channel}`,
        source: utmSourceForChannel(row.channel as ChannelHint),
        medium: DEFAULT_AD_UTM_MEDIUM,
        campaign: '(all)',
      });
      continue;
    }
    existing.spendCents += row.spendCents;
    existing.impressions += row.impressions;
    existing.clicks += row.clicks;
    existing.registrations += row.registrations;
    existing.revenueCents += row.revenueCents;
    existing.hasSpend = existing.hasSpend || row.hasSpend;
    existing.costPerRegistrationCents = existing.hasSpend
      ? costPerRegistrationCents(existing.spendCents, existing.registrations)
      : null;
    existing.roas = existing.hasSpend
      ? roasRatio(existing.revenueCents, existing.spendCents)
      : null;
  }
  return [...map.values()].sort((a, b) => b.spendCents - a.spendCents);
}
