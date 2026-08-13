/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  aggregateRoiByChannel,
  attributionBucketKey,
  channelFromUtmSource,
  costPerRegistrationCents,
  formatCentsUsd,
  formatRoas,
  isPaidPromoAttribution,
  isPaidUtmMedium,
  joinSpendAndRegistrations,
  roasRatio,
} from '@/lib/promotions/attribution';
import { paidPromoRoiReportRows } from '@/lib/promotions/attribution-report';
import {
  buildManualSpendSnapshots,
  fetchAllChannelPerformance,
  listSpendProviders,
} from '@/lib/promotions/spend';

describe('paid-promo attribution (#441)', () => {
  it('detects paid mediums and sources from the UTM contract', () => {
    expect(isPaidUtmMedium('paid')).toBe(true);
    expect(isPaidUtmMedium('cpc')).toBe(true);
    expect(isPaidUtmMedium('email')).toBe(false);
    expect(isPaidPromoAttribution('meta', 'paid')).toBe(true);
    expect(isPaidPromoAttribution('meta', null)).toBe(true);
    expect(isPaidPromoAttribution('newsletter', 'email')).toBe(false);
    expect(channelFromUtmSource('facebook')).toBe('meta');
    expect(channelFromUtmSource('linkedin')).toBe('linkedin');
    expect(channelFromUtmSource('adwords')).toBe('google');
  });

  it('computes cost-per-registration and ROAS safely', () => {
    expect(costPerRegistrationCents(10_000, 4)).toBe(2500);
    expect(costPerRegistrationCents(0, 4)).toBeNull();
    expect(costPerRegistrationCents(10_000, 0)).toBeNull();
    expect(roasRatio(50_000, 10_000)).toBe(5);
    expect(roasRatio(50_000, 0)).toBeNull();
    expect(formatCentsUsd(2500)).toBe('$25.00');
    expect(formatCentsUsd(null)).toBe('—');
    expect(formatCentsUsd(100_000)).toBe('$1,000.00');
    expect(formatCentsUsd(NaN)).toBe('—');
    expect(formatCentsUsd(Infinity)).toBe('—');
    expect(formatRoas(5)).toBe('5.00x');
    expect(formatRoas(null)).toBe('—');
  });

  it('joins spend with attributed regs and degrades when spend is missing', () => {
    const spend = buildManualSpendSnapshots([
      {
        channel: 'meta',
        utmSource: 'meta',
        utmMedium: 'paid',
        utmCampaign: 'all-things-ai-2027_early_bird',
        spendCents: 20_000,
        impressions: 12_000,
        clicks: 340,
      },
    ]);

    const registrations = [
      {
        source: 'meta',
        medium: 'paid',
        campaign: 'all-things-ai-2027_early_bird',
        revenueCents: 15_000,
      },
      {
        source: 'meta',
        medium: 'paid',
        campaign: 'all-things-ai-2027_early_bird',
        revenueCents: 15_000,
      },
      {
        source: 'linkedin',
        medium: 'paid',
        campaign: 'all-things-ai-2027_speaker_announcement',
        revenueCents: 0,
      },
      {
        source: 'newsletter',
        medium: 'email',
        campaign: 'weekly',
        revenueCents: 99_00,
      },
    ];

    const rows = joinSpendAndRegistrations({ spend, registrations });
    expect(rows).toHaveLength(2);

    const meta = rows.find((r) => r.channel === 'meta');
    expect(meta).toMatchObject({
      registrations: 2,
      spendCents: 20_000,
      hasSpend: true,
      costPerRegistrationCents: 10_000,
    });
    expect(meta?.roas).toBeCloseTo(1.5);

    const linkedin = rows.find((r) => r.channel === 'linkedin');
    expect(linkedin).toMatchObject({
      registrations: 1,
      spendCents: 0,
      hasSpend: false,
      costPerRegistrationCents: null,
    });

    // Organic newsletter must not enter the paid loop.
    expect(rows.every((r) => r.source !== 'newsletter')).toBe(true);
  });

  it('aggregates ROI by channel for summary cards', () => {
    const rows = joinSpendAndRegistrations({
      spend: buildManualSpendSnapshots([
        {
          channel: 'meta',
          utmSource: 'meta',
          utmCampaign: 'c1',
          spendCents: 1000,
        },
        {
          channel: 'meta',
          utmSource: 'meta',
          utmCampaign: 'c2',
          spendCents: 3000,
        },
      ]),
      registrations: [
        { source: 'meta', medium: 'paid', campaign: 'c1', revenueCents: 5000 },
        { source: 'meta', medium: 'paid', campaign: 'c2', revenueCents: 5000 },
      ],
    });
    const byChannel = aggregateRoiByChannel(rows);
    expect(byChannel).toHaveLength(1);
    expect(byChannel[0].spendCents).toBe(4000);
    expect(byChannel[0].registrations).toBe(2);
    expect(byChannel[0].costPerRegistrationCents).toBe(2000);
  });

  it('maps report rows with missing-spend placeholders', () => {
    const rows = joinSpendAndRegistrations({
      spend: [],
      registrations: [
        {
          source: 'meta',
          medium: 'paid',
          campaign: 'launch',
          revenueCents: 1000,
        },
      ],
    });
    const report = paidPromoRoiReportRows(rows, 'Last touch');
    expect(report.truncated).toBe(false);
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0].spend).toBe('—');
    expect(report.rows[0].costPerRegistration).toBe('—');
    expect(report.rows[0].spendStatus).toBe('missing');
    expect(report.rows[0].registrations).toBe(1);
  });

  it('builds stable attribution bucket keys', () => {
    expect(
      attributionBucketKey({
        source: 'Meta',
        medium: 'PAID',
        campaign: 'X',
      }),
    ).toBe('meta|paid|x');
  });

  it('lists spend providers and degrades live pulls without credentials', async () => {
    const providers = listSpendProviders();
    expect(providers.map((p) => p.id)).toEqual(
      expect.arrayContaining(['meta', 'google', 'linkedin', 'stub']),
    );

    const live = await fetchAllChannelPerformance({
      eventId: 'evt_test',
      range: {
        from: new Date('2026-07-01T00:00:00Z'),
        through: new Date('2026-07-23T00:00:00Z'),
      },
    });
    expect(live.snapshots).toEqual([]);
    expect(live.degradedProviders.length).toBeGreaterThan(0);
  });
});
