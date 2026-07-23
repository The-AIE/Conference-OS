/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  buildResponsiveSearchAdOperation,
  createGoogleAdsAdapter,
  getGoogleAdsAppConfig,
  isGoogleAdsConfigured,
  mapToGoogleStatus,
} from '@/lib/promotions/channels/google';
import {
  assertLandingUrlsKeepUtms,
  type CreateChannelCampaignInput,
} from '@/lib/promotions/channels/types';
import {
  buildAdAssetPackage,
  buildAdUtmParams,
  buildAdLandingUrl,
  hasRequiredUtm,
  type EventAdContext,
} from '@/lib/promotions';
import {
  buildGoogleAdsAuthorizeUrl,
  signGoogleAdsOAuthState,
  verifyGoogleAdsOAuthState,
} from '@/lib/promotions/channels/google/oauth';
import { dollarsToMicros } from '@/lib/promotions/channels/google/config';
import { pickCustomerIdFromResourceNames } from '@/lib/promotions/channels/google/client';

const event: EventAdContext = {
  id: 'evt_1',
  slug: 'all-things-ai-2027',
  name: 'All Things AI 2027',
  description: 'A practical AI conference for operators.',
  startDate: new Date('2027-04-15T12:00:00Z'),
  endDate: new Date('2027-04-16T21:00:00Z'),
  timezone: 'America/New_York',
  venueCity: 'Durham',
  venueState: 'NC',
};

function samplePackage() {
  const copies = [
    {
      headline: 'Early bird for operators',
      body: 'Join All Things AI 2027 in Durham. Practical talks, real ROI.',
      cta: 'Register now',
    },
    {
      headline: 'AI that ships',
      body: 'Two days of enterprise AI workshops and peer networking.',
      cta: 'Get tickets',
    },
  ];
  return buildAdAssetPackage({
    event,
    intent: 'early_bird',
    landingTarget: 'register',
    channelHint: 'google',
    copies,
    creatives: [null, null],
    origin: 'https://example.test',
  });
}

describe('Google Ads env gate', () => {
  it('reports not configured when env is empty', () => {
    const config = getGoogleAdsAppConfig({});
    expect(config.configured).toBe(false);
    expect(isGoogleAdsConfigured({})).toBe(false);
    expect(config.missingEnv.join(' ')).toMatch(/GOOGLE_ADS_CLIENT_ID/);
  });

  it('accepts OAuth app credentials + developer token', () => {
    const config = getGoogleAdsAppConfig({
      GOOGLE_ADS_CLIENT_ID: 'app_123.apps.googleusercontent.com',
      GOOGLE_ADS_CLIENT_SECRET: 'secret_abc',
      GOOGLE_ADS_DEVELOPER_TOKEN: 'devtok_xyz',
    });
    expect(config.configured).toBe(true);
    expect(config.clientId).toBe('app_123.apps.googleusercontent.com');
    expect(config.hasDeveloperToken).toBe(true);
  });

  it('accepts refresh token + customer + developer token without OAuth app', () => {
    const config = getGoogleAdsAppConfig({
      GOOGLE_ADS_REFRESH_TOKEN: '1//refresh',
      GOOGLE_ADS_CUSTOMER_ID: '123-456-7890',
      GOOGLE_ADS_DEVELOPER_TOKEN: 'devtok',
    });
    expect(config.configured).toBe(true);
    expect(config.customerId).toBe('1234567890');
  });

  it('rejects placeholder credentials', () => {
    const config = getGoogleAdsAppConfig({
      GOOGLE_ADS_CLIENT_ID: 'your-client-id',
      GOOGLE_ADS_CLIENT_SECRET: 'replace-me',
      GOOGLE_ADS_DEVELOPER_TOKEN: 'placeholder',
    });
    expect(config.configured).toBe(false);
  });
});

describe('Google Ads OAuth state', () => {
  const env = {
    GOOGLE_ADS_CLIENT_SECRET: 'test-secret-for-hmac',
    GOOGLE_ADS_CLIENT_ID: 'app_123.apps.googleusercontent.com',
  };

  it('signs and verifies state', () => {
    const state = signGoogleAdsOAuthState(
      { eventSlug: 'all-things-ai-2027', clerkUserId: 'user_1' },
      env
    );
    const parsed = verifyGoogleAdsOAuthState(state, env);
    expect(parsed?.eventSlug).toBe('all-things-ai-2027');
    expect(parsed?.clerkUserId).toBe('user_1');
  });

  it('rejects tampered state', () => {
    const state = signGoogleAdsOAuthState({ eventSlug: 'x' }, env);
    expect(verifyGoogleAdsOAuthState(state + 'x', env)).toBeNull();
  });

  it('builds authorize URL when client id present', () => {
    const url = buildGoogleAdsAuthorizeUrl({
      state: 'abc',
      env: {
        ...env,
        NEXT_PUBLIC_APP_URL: 'https://example.test',
      },
    });
    expect(url).toContain('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url).toContain('client_id=app_123');
    expect(url).toContain(encodeURIComponent('https://www.googleapis.com/auth/adwords'));
    expect(url).toContain('access_type=offline');
  });
});

describe('Google Ads helpers', () => {
  it('maps lifecycle statuses', () => {
    expect(mapToGoogleStatus('DRAFT')).toBe('PAUSED');
    expect(mapToGoogleStatus('ACTIVE')).toBe('ENABLED');
    expect(mapToGoogleStatus('PAUSED')).toBe('PAUSED');
    expect(mapToGoogleStatus('ARCHIVED')).toBe('REMOVED');
  });

  it('converts dollars to micros', () => {
    expect(dollarsToMicros('25.00')).toBe('25000000');
    expect(dollarsToMicros('1.5')).toBe('1500000');
  });

  it('picks single accessible customer id', () => {
    expect(
      pickCustomerIdFromResourceNames(['customers/111', 'customers/222'])
    ).toBeNull();
    expect(pickCustomerIdFromResourceNames(['customers/999888777'])).toBe(
      '999888777'
    );
  });
});

describe('RSA payloads preserve UTMs', () => {
  it('finalUrls is the package landing URL with UTMs', () => {
    const pkg = samplePackage();
    const variant = pkg.variants[0];
    expect(hasRequiredUtm(variant.landingUrl)).toBe(true);
    expect(variant.utm.source).toBe('google');

    const op = buildResponsiveSearchAdOperation({
      customerId: '123',
      adGroupResourceName: 'customers/123/adGroups/1',
      variant,
    });
    expect(op.create.ad.finalUrls).toEqual([variant.landingUrl]);
    expect(hasRequiredUtm(op.create.ad.finalUrls[0])).toBe(true);
    const parsed = new URL(op.create.ad.finalUrls[0]);
    expect(parsed.searchParams.get('utm_source')).toBe('google');
    expect(parsed.searchParams.get('utm_medium')).toBe('paid');
    expect(parsed.searchParams.get('utm_campaign')).toContain('early_bird');
  });
});

describe('assertLandingUrlsKeepUtms', () => {
  it('passes package URLs and fails stripped ones', () => {
    const pkg = samplePackage();
    const ok = assertLandingUrlsKeepUtms(
      pkg.variants.map((v) => v.landingUrl)
    );
    expect(ok.ok).toBe(true);

    const bad = assertLandingUrlsKeepUtms([
      'https://example.test/events/x/register',
    ]);
    expect(bad.ok).toBe(false);
  });
});

describe('Google Ads adapter createCampaignFromPackage', () => {
  it('returns credential error when not connected', async () => {
    const adapter = createGoogleAdsAdapter({
      env: {},
      resolveToken: async () => ({
        ok: false,
        error: 'not configured',
        credentialError: true,
      }),
      getState: async () => ({
        channel: 'google',
        configured: false,
        connected: false,
        status: 'not_configured',
        statusDetail: 'missing',
      }),
    });

    const result = await adapter.createCampaignFromPackage({
      event: { id: event.id, slug: event.slug, name: event.name },
      package: samplePackage(),
    });
    expect(result.success).toBe(false);
    expect(result.credentialError).toBe(true);
  });

  it('creates budget + campaign + ad group + ads via REST and keeps UTMs', async () => {
    const calls: Array<{ path: string; body: unknown }> = [];
    let adSeq = 0;

    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url).replace(
        'https://googleads.googleapis.com/v19',
        ''
      );
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ path, body });

      if (path.includes('/campaignBudgets:mutate')) {
        return new Response(
          JSON.stringify({
            results: [
              { resourceName: 'customers/1234567890/campaignBudgets/9001' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (path.includes('/campaigns:mutate')) {
        return new Response(
          JSON.stringify({
            results: [
              { resourceName: 'customers/1234567890/campaigns/8001' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (path.includes('/adGroups:mutate')) {
        return new Response(
          JSON.stringify({
            results: [
              { resourceName: 'customers/1234567890/adGroups/7001' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (path.includes('/adGroupAds:mutate')) {
        adSeq += 1;
        const finalUrl =
          body?.operations?.[0]?.create?.ad?.finalUrls?.[0];
        expect(hasRequiredUtm(finalUrl)).toBe(true);
        return new Response(
          JSON.stringify({
            results: [
              {
                resourceName: `customers/1234567890/adGroupAds/7001~${6000 + adSeq}`,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    });

    const adapter = createGoogleAdsAdapter({
      env: {
        GOOGLE_ADS_ACCESS_TOKEN: 'tok',
        GOOGLE_ADS_CUSTOMER_ID: '1234567890',
        GOOGLE_ADS_DEVELOPER_TOKEN: 'devtok',
      },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      resolveToken: async () => ({
        ok: true,
        accessToken: 'tok',
        source: 'env',
        customerId: '1234567890',
        loginCustomerId: null,
      }),
    });

    const pkg = samplePackage();
    const input: CreateChannelCampaignInput = {
      event: { id: event.id, slug: event.slug, name: event.name },
      package: pkg,
      status: 'DRAFT',
      dailyBudgetAmount: '30.00',
    };

    const result = await adapter.createCampaignFromPackage(input);
    expect(result.success).toBe(true);
    expect(result.externalCampaignId).toBe('8001');
    expect(result.externalCampaignGroupId).toBe('7001');
    expect(result.creatives).toHaveLength(2);
    expect(result.landingUrls).toEqual(
      pkg.variants.map((v) => v.landingUrl)
    );
    for (const url of result.landingUrls ?? []) {
      expect(hasRequiredUtm(url)).toBe(true);
    }

    const campaignCall = calls.find((c) => c.path.includes('/campaigns:mutate'));
    expect(campaignCall?.body).toMatchObject({
      operations: [
        {
          create: {
            status: 'PAUSED',
            advertisingChannelType: 'SEARCH',
          },
        },
      ],
    });

    const budgetCall = calls.find((c) =>
      c.path.includes('/campaignBudgets:mutate')
    );
    expect(
      (budgetCall?.body as { operations: Array<{ create: { amountMicros: string } }> })
        ?.operations?.[0]?.create?.amountMicros
    ).toBe('30000000');
  });

  it('refuses packages whose landings lack UTMs', async () => {
    const pkg = samplePackage();
    pkg.variants[0].landingUrl = 'https://example.test/events/x/register';

    const adapter = createGoogleAdsAdapter({
      env: {
        GOOGLE_ADS_DEVELOPER_TOKEN: 'devtok',
      },
      resolveToken: async () => ({
        ok: true,
        accessToken: 'tok',
        source: 'env',
        customerId: '1',
        loginCustomerId: null,
      }),
    });

    const result = await adapter.createCampaignFromPackage({
      event: { id: event.id, slug: event.slug, name: event.name },
      package: pkg,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/UTM/i);
  });
});

describe('shared channel UTM helpers still map google', () => {
  it('builds google utm_source on landing URLs', () => {
    const utm = buildAdUtmParams({
      channel: 'google',
      eventSlug: event.slug,
      intent: 'cfp_open',
      content: 'v0',
    });
    expect(utm.source).toBe('google');
    const url = buildAdLandingUrl({
      eventSlug: event.slug,
      landingTarget: 'cfp',
      utm,
      origin: 'https://example.test',
    });
    expect(hasRequiredUtm(url)).toBe(true);
    expect(new URL(url).searchParams.get('utm_source')).toBe('google');
  });
});
