/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  buildSponsoredUpdateCreativeVariables,
  buildTextAdCreativePayload,
  createLinkedInAdapter,
  getLinkedInAppConfig,
  isLinkedInMarketingConfigured,
} from '@/lib/promotions/channels/linkedin';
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
  buildLinkedInAuthorizeUrl,
  signLinkedInOAuthState,
  verifyLinkedInOAuthState,
} from '@/lib/promotions/channels/linkedin/oauth';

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
    channelHint: 'linkedin',
    copies,
    creatives: [null, null],
    origin: 'https://example.test',
  });
}

describe('LinkedIn Marketing env gate', () => {
  it('reports not configured when env is empty', () => {
    const config = getLinkedInAppConfig({});
    expect(config.configured).toBe(false);
    expect(isLinkedInMarketingConfigured({})).toBe(false);
    expect(config.missingEnv.join(' ')).toMatch(/LINKEDIN_CLIENT_ID/);
  });

  it('accepts OAuth app credentials', () => {
    const config = getLinkedInAppConfig({
      LINKEDIN_CLIENT_ID: 'app_123',
      LINKEDIN_CLIENT_SECRET: 'secret_abc',
    });
    expect(config.configured).toBe(true);
    expect(config.clientId).toBe('app_123');
  });

  it('accepts service token + ad account without OAuth app', () => {
    const config = getLinkedInAppConfig({
      LINKEDIN_ACCESS_TOKEN: 'ya29.token',
      LINKEDIN_AD_ACCOUNT_ID: '518121035',
    });
    expect(config.configured).toBe(true);
    expect(config.adAccountId).toBe('518121035');
  });

  it('rejects placeholder credentials', () => {
    const config = getLinkedInAppConfig({
      LINKEDIN_CLIENT_ID: 'your-client-id',
      LINKEDIN_CLIENT_SECRET: 'replace-me',
    });
    expect(config.configured).toBe(false);
  });
});

describe('LinkedIn OAuth state', () => {
  const env = {
    LINKEDIN_CLIENT_SECRET: 'test-secret-for-hmac',
    LINKEDIN_CLIENT_ID: 'app_123',
  };

  it('signs and verifies state', () => {
    const state = signLinkedInOAuthState(
      { eventSlug: 'all-things-ai-2027', clerkUserId: 'user_1' },
      env
    );
    const parsed = verifyLinkedInOAuthState(state, env);
    expect(parsed?.eventSlug).toBe('all-things-ai-2027');
    expect(parsed?.clerkUserId).toBe('user_1');
  });

  it('rejects tampered state', () => {
    const state = signLinkedInOAuthState({ eventSlug: 'x' }, env);
    expect(verifyLinkedInOAuthState(state + 'x', env)).toBeNull();
  });

  it('builds authorize URL when client id present', () => {
    const url = buildLinkedInAuthorizeUrl({
      state: 'abc',
      env: {
        ...env,
        NEXT_PUBLIC_APP_URL: 'https://example.test',
      },
    });
    expect(url).toContain('https://www.linkedin.com/oauth/v2/authorization');
    expect(url).toContain('client_id=app_123');
    expect(url).toContain('rw_ads');
  });
});

describe('creative payloads preserve UTMs', () => {
  it('TEXT_AD clickUri is the package landing URL with UTMs', () => {
    const pkg = samplePackage();
    const variant = pkg.variants[0];
    expect(hasRequiredUtm(variant.landingUrl)).toBe(true);
    expect(variant.utm.source).toBe('linkedin');

    const payload = buildTextAdCreativePayload({
      campaignUrn: 'urn:li:sponsoredCampaign:1',
      variant,
    });
    const clickUri =
      payload.variables.data['com.linkedin.ads.TextAdCreativeVariables']
        .clickUri;
    expect(clickUri).toBe(variant.landingUrl);
    expect(hasRequiredUtm(clickUri)).toBe(true);
    const parsed = new URL(clickUri);
    expect(parsed.searchParams.get('utm_source')).toBe('linkedin');
    expect(parsed.searchParams.get('utm_medium')).toBe('paid');
    expect(parsed.searchParams.get('utm_campaign')).toContain('early_bird');
  });

  it('sponsored-update builder keeps the same landing URL', () => {
    const pkg = samplePackage();
    const vars = buildSponsoredUpdateCreativeVariables({
      variant: pkg.variants[1],
      organizationUrn: 'urn:li:organization:123',
    });
    expect(vars.clickUri).toBe(pkg.variants[1].landingUrl);
    expect(hasRequiredUtm(vars.clickUri)).toBe(true);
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

describe('LinkedIn adapter createCampaignFromPackage', () => {
  it('returns credential error when not connected', async () => {
    const adapter = createLinkedInAdapter({
      env: {},
      resolveToken: async () => ({
        ok: false,
        error: 'not configured',
        credentialError: true,
      }),
      getState: async () => ({
        channel: 'linkedin',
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

  it('creates group + campaign + creatives via REST and keeps UTMs', async () => {
    const calls: Array<{ path: string; body: unknown }> = [];
    let creativeSeq = 0;

    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url).replace('https://api.linkedin.com/rest', '');
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ path, body });

      if (path.includes('/adCampaignGroups')) {
        return new Response('{}', {
          status: 201,
          headers: { 'x-restli-id': '9001' },
        });
      }
      if (path.includes('/adCampaigns') && !path.includes('/creatives')) {
        return new Response('{}', {
          status: 201,
          headers: { 'x-restli-id': '8001' },
        });
      }
      if (path.includes('/creatives')) {
        creativeSeq += 1;
        // Ensure clickUri still has UTMs in the posted body
        const clickUri =
          body?.variables?.data?.[
            'com.linkedin.ads.TextAdCreativeVariables'
          ]?.clickUri;
        expect(hasRequiredUtm(clickUri)).toBe(true);
        return new Response('{}', {
          status: 201,
          headers: { 'x-restli-id': String(7000 + creativeSeq) },
        });
      }
      return new Response('not found', { status: 404 });
    });

    const adapter = createLinkedInAdapter({
      env: {
        LINKEDIN_ACCESS_TOKEN: 'tok',
        LINKEDIN_AD_ACCOUNT_ID: '518121035',
      },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      resolveToken: async () => ({
        ok: true,
        accessToken: 'tok',
        source: 'env',
        adAccountId: '518121035',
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
    expect(result.externalCampaignGroupId).toBe('9001');
    expect(result.creatives).toHaveLength(2);
    expect(result.landingUrls).toEqual(
      pkg.variants.map((v) => v.landingUrl)
    );
    for (const url of result.landingUrls ?? []) {
      expect(hasRequiredUtm(url)).toBe(true);
    }

    // Campaign body should reference campaign group + TEXT_AD
    const campaignCall = calls.find(
      (c) => c.path.includes('/adCampaigns') && !c.path.includes('creatives')
    );
    expect(campaignCall?.body).toMatchObject({
      type: 'TEXT_AD',
      status: 'DRAFT',
    });
  });

  it('refuses packages whose landings lack UTMs', async () => {
    const pkg = samplePackage();
    pkg.variants[0].landingUrl = 'https://example.test/events/x/register';

    const adapter = createLinkedInAdapter({
      resolveToken: async () => ({
        ok: true,
        accessToken: 'tok',
        source: 'env',
        adAccountId: '1',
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

describe('shared channel UTM helpers still map linkedin', () => {
  it('builds linkedin utm_source on landing URLs', () => {
    const utm = buildAdUtmParams({
      channel: 'linkedin',
      eventSlug: event.slug,
      intent: 'cfp_open',
      content: 'v0',
    });
    expect(utm.source).toBe('linkedin');
    const url = buildAdLandingUrl({
      eventSlug: event.slug,
      landingTarget: 'cfp',
      utm,
      origin: 'https://example.test',
    });
    expect(hasRequiredUtm(url)).toBe(true);
    expect(new URL(url).searchParams.get('utm_source')).toBe('linkedin');
  });
});
