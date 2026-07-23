/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  buildMetaLinkAdCreativePayload,
  createMetaAdapter,
  getMetaAppConfig,
  isMetaAdsConfigured,
  normalizeMetaAdAccountId,
  dailyBudgetToMinorUnits,
} from '@/lib/promotions/channels/meta';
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
  buildMetaAuthorizeUrl,
  signMetaOAuthState,
  verifyMetaOAuthState,
} from '@/lib/promotions/channels/meta/oauth';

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
    channelHint: 'meta',
    copies,
    creatives: [null, null],
    origin: 'https://example.test',
  });
}

describe('Meta Ads env gate', () => {
  it('reports not configured when env is empty', () => {
    const config = getMetaAppConfig({});
    expect(config.configured).toBe(false);
    expect(isMetaAdsConfigured({})).toBe(false);
    expect(config.missingEnv.join(' ')).toMatch(/META_APP_ID/);
  });

  it('accepts OAuth app credentials', () => {
    const config = getMetaAppConfig({
      META_APP_ID: 'app_123',
      META_APP_SECRET: 'secret_abc',
    });
    expect(config.configured).toBe(true);
    expect(config.appId).toBe('app_123');
  });

  it('accepts service token + ad account without OAuth app', () => {
    const config = getMetaAppConfig({
      META_ADS_ACCESS_TOKEN: 'EAA_real_token_value',
      META_ADS_AD_ACCOUNT_ID: '123456789',
    });
    expect(config.configured).toBe(true);
    expect(config.adAccountId).toBe('act_123456789');
  });

  it('rejects placeholder credentials', () => {
    const config = getMetaAppConfig({
      META_APP_ID: 'your-app-id',
      META_APP_SECRET: 'replace-me',
    });
    expect(config.configured).toBe(false);
  });

  it('normalizes ad account ids', () => {
    expect(normalizeMetaAdAccountId('123')).toBe('act_123');
    expect(normalizeMetaAdAccountId('act_123')).toBe('act_123');
  });

  it('converts daily budget decimals to minor units', () => {
    expect(dailyBudgetToMinorUnits('25.00')).toBe(2500);
    expect(dailyBudgetToMinorUnits('5')).toBe(500);
    expect(dailyBudgetToMinorUnits(undefined)).toBe(2500);
  });
});

describe('Meta OAuth state', () => {
  const env = {
    META_APP_SECRET: 'test-secret-for-hmac',
    META_APP_ID: 'app_123',
  };

  it('signs and verifies state with timing-safe HMAC', () => {
    const state = signMetaOAuthState(
      { eventSlug: 'all-things-ai-2027', clerkUserId: 'user_1' },
      env
    );
    const parsed = verifyMetaOAuthState(state, env);
    expect(parsed?.eventSlug).toBe('all-things-ai-2027');
    expect(parsed?.clerkUserId).toBe('user_1');
  });

  it('rejects tampered state', () => {
    const state = signMetaOAuthState({ eventSlug: 'x' }, env);
    expect(verifyMetaOAuthState(state + 'x', env)).toBeNull();
  });

  it('builds authorize URL when app id present', () => {
    const url = buildMetaAuthorizeUrl({
      state: 'abc',
      env: {
        ...env,
        NEXT_PUBLIC_APP_URL: 'https://example.test',
      },
    });
    expect(url).toContain('https://www.facebook.com/');
    expect(url).toContain('dialog/oauth');
    expect(url).toContain('client_id=app_123');
    expect(url).toContain('ads_management');
  });
});

describe('creative payloads preserve UTMs', () => {
  it('link_data.link is the package landing URL with UTMs', () => {
    const pkg = samplePackage();
    const variant = pkg.variants[0];
    expect(hasRequiredUtm(variant.landingUrl)).toBe(true);
    expect(variant.utm.source).toBe('meta');

    const payload = buildMetaLinkAdCreativePayload({
      pageId: 'page_1',
      variant,
    });
    const link = payload.object_story_spec.link_data.link;
    expect(link).toBe(variant.landingUrl);
    expect(hasRequiredUtm(link)).toBe(true);
    const parsed = new URL(link);
    expect(parsed.searchParams.get('utm_source')).toBe('meta');
    expect(parsed.searchParams.get('utm_medium')).toBe('paid');
    expect(parsed.searchParams.get('utm_campaign')).toContain('early_bird');
    expect(payload.object_story_spec.page_id).toBe('page_1');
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

describe('Meta adapter createCampaignFromPackage', () => {
  it('returns credential error when not connected', async () => {
    const adapter = createMetaAdapter({
      env: {},
      resolveToken: async () => ({
        ok: false,
        error: 'not configured',
        credentialError: true,
      }),
      getState: async () => ({
        channel: 'meta',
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

  it('creates campaign + ad set + creatives/ads via Graph and keeps UTMs', async () => {
    const calls: Array<{ path: string; body: unknown }> = [];
    let creativeSeq = 0;
    let adSeq = 0;

    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(String(url));
      const path = u.pathname.replace(/^\/v[\d.]+/, '');
      let body: Record<string, unknown> | null = null;
      if (init?.body) {
        const form = new URLSearchParams(String(init.body));
        body = {};
        for (const [k, v] of form.entries()) {
          if (k === 'access_token') continue;
          try {
            body[k] = JSON.parse(v);
          } catch {
            body[k] = v;
          }
        }
      }
      calls.push({ path, body });

      if (path.endsWith('/campaigns') && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'camp_8001' }), {
          status: 200,
        });
      }
      if (path.endsWith('/adsets') && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'adset_9001' }), {
          status: 200,
        });
      }
      if (path.endsWith('/adcreatives') && init?.method === 'POST') {
        creativeSeq += 1;
        const link = (body?.object_story_spec as { link_data?: { link?: string } })
          ?.link_data?.link;
        expect(hasRequiredUtm(String(link))).toBe(true);
        return new Response(
          JSON.stringify({ id: String(7000 + creativeSeq) }),
          { status: 200 }
        );
      }
      if (path.endsWith('/ads') && init?.method === 'POST') {
        adSeq += 1;
        return new Response(JSON.stringify({ id: String(6000 + adSeq) }), {
          status: 200,
        });
      }
      return new Response('not found', { status: 404 });
    });

    const adapter = createMetaAdapter({
      env: {
        META_ADS_ACCESS_TOKEN: 'tok',
        META_ADS_AD_ACCOUNT_ID: 'act_518121035',
        META_ADS_PAGE_ID: 'page_99',
      },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      resolveToken: async () => ({
        ok: true,
        accessToken: 'tok',
        source: 'env',
        adAccountId: 'act_518121035',
        pageId: 'page_99',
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
    expect(result.externalCampaignId).toBe('camp_8001');
    expect(result.externalCampaignGroupId).toBe('adset_9001');
    expect(result.creatives).toHaveLength(2);
    expect(result.landingUrls).toEqual(
      pkg.variants.map((v) => v.landingUrl)
    );
    for (const url of result.landingUrls ?? []) {
      expect(hasRequiredUtm(url)).toBe(true);
    }

    const campaignCall = calls.find((c) => c.path.endsWith('/campaigns'));
    expect(campaignCall?.body).toMatchObject({
      objective: 'OUTCOME_TRAFFIC',
      status: 'PAUSED',
    });
  });

  it('refuses packages whose landings lack UTMs', async () => {
    const pkg = samplePackage();
    pkg.variants[0].landingUrl = 'https://example.test/events/x/register';

    const adapter = createMetaAdapter({
      resolveToken: async () => ({
        ok: true,
        accessToken: 'tok',
        source: 'env',
        adAccountId: 'act_1',
        pageId: 'page_1',
      }),
    });

    const result = await adapter.createCampaignFromPackage({
      event: { id: event.id, slug: event.slug, name: event.name },
      package: pkg,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/UTM/i);
  });

  it('requires page id for creatives', async () => {
    const adapter = createMetaAdapter({
      resolveToken: async () => ({
        ok: true,
        accessToken: 'tok',
        source: 'env',
        adAccountId: 'act_1',
        pageId: null,
      }),
    });

    const result = await adapter.createCampaignFromPackage({
      event: { id: event.id, slug: event.slug, name: event.name },
      package: samplePackage(),
    });
    expect(result.success).toBe(false);
    expect(result.credentialError).toBe(true);
    expect(result.error).toMatch(/PAGE/i);
  });
});

describe('shared channel UTM helpers still map meta', () => {
  it('builds meta utm_source on landing URLs', () => {
    const utm = buildAdUtmParams({
      channel: 'meta',
      eventSlug: event.slug,
      intent: 'cfp_open',
      content: 'v0',
    });
    expect(utm.source).toBe('meta');
    const url = buildAdLandingUrl({
      eventSlug: event.slug,
      landingTarget: 'cfp',
      utm,
      origin: 'https://example.test',
    });
    expect(hasRequiredUtm(url)).toBe(true);
    expect(new URL(url).searchParams.get('utm_source')).toBe('meta');
  });
});
