/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  PROHIBITED_WORDS,
  buildAdAssetPackage,
  buildAdCreativePrompt,
  buildAdLandingUrl,
  buildAdUtmParams,
  buildFallbackCopyVariants,
  buildUtmCampaign,
  checkProhibitedWords,
  clampVariantCount,
  hasRequiredUtm,
  intentLabel,
  isCampaignIntent,
  isChannelHint,
  isLandingTarget,
  planAdCreativeBatch,
  placeholderCreativeUrl,
  scrubProhibitedWords,
  serializeAdAssetPackage,
  utmSourceForChannel,
  type EventAdContext,
} from '@/lib/promotions';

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
  hashtag: '#AllThingsAI',
};

describe('promotions foundation', () => {
  it('validates intent / landing / channel enums', () => {
    expect(isCampaignIntent('early_bird')).toBe(true);
    expect(isCampaignIntent('nope')).toBe(false);
    expect(isLandingTarget('register')).toBe(true);
    expect(isLandingTarget('home')).toBe(false);
    expect(isChannelHint('meta')).toBe(true);
    expect(intentLabel('early_bird')).toBe('Early bird');
  });

  it('builds consistent UTM params and landing URLs', () => {
    const utm = buildAdUtmParams({
      channel: 'meta',
      eventSlug: event.slug,
      intent: 'early_bird',
      content: 'v1',
    });
    expect(utm.source).toBe('meta');
    expect(utm.medium).toBe('paid');
    expect(utm.campaign).toBe(buildUtmCampaign(event.slug, 'early_bird'));
    expect(utm.content).toBe('v1');

    const url = buildAdLandingUrl({
      eventSlug: event.slug,
      landingTarget: 'register',
      utm,
      origin: 'https://example.test',
    });
    expect(url.startsWith('https://example.test/events/all-things-ai-2027/register?')).toBe(
      true
    );
    expect(hasRequiredUtm(url)).toBe(true);
    const parsed = new URL(url);
    expect(parsed.searchParams.get('utm_source')).toBe('meta');
    expect(parsed.searchParams.get('utm_medium')).toBe('paid');
    expect(parsed.searchParams.get('utm_campaign')).toBe(
      'all-things-ai-2027_early_bird'
    );
    expect(parsed.searchParams.get('utm_content')).toBe('v1');
  });

  it('maps channel hints to utm_source', () => {
    expect(utmSourceForChannel('google')).toBe('google');
    expect(utmSourceForChannel('linkedin')).toBe('linkedin');
    expect(utmSourceForChannel('generic')).toBe('promotions');
  });

  it('rejects landing URLs without required UTM keys', () => {
    expect(hasRequiredUtm('https://example.test/events/x/register')).toBe(false);
    expect(hasRequiredUtm('not-a-url')).toBe(false);
  });

  it('flags and scrubs prohibited words', () => {
    expect(PROHIBITED_WORDS.length).toBeGreaterThan(5);
    const hit = checkProhibitedWords('We will unleash a revolutionary paradigm');
    expect(hit.ok).toBe(false);
    expect(hit.matches).toEqual(
      expect.arrayContaining(['unleash', 'revolutionary', 'paradigm'])
    );
    const clean = scrubProhibitedWords('Unleash a revolutionary paradigm in the landscape');
    expect(checkProhibitedWords(clean).ok).toBe(true);
  });

  it('builds fallback copy free of prohibited words', () => {
    const variants = buildFallbackCopyVariants(event, 'early_bird', 3);
    expect(variants).toHaveLength(3);
    for (const v of variants) {
      expect(v.headline.length).toBeGreaterThan(0);
      expect(v.body.length).toBeGreaterThan(0);
      expect(v.cta.length).toBeGreaterThan(0);
      expect(checkProhibitedWords(`${v.headline} ${v.body} ${v.cta}`).ok).toBe(
        true
      );
    }
  });

  it('clamps variant counts', () => {
    expect(clampVariantCount(0)).toBe(1);
    expect(clampVariantCount(99)).toBe(6);
    expect(clampVariantCount(undefined)).toBe(3);
  });

  it('builds creative prompts from the event theme palette', () => {
    const themed: typeof event = {
      ...event,
      themePrimaryColor: '#112233',
      themeAccentColor: '#445566',
      themeDarkBg: '#010203',
    };
    const prompt = buildAdCreativePrompt({
      event: themed,
      intent: 'general',
      copy: { headline: 'Join us', body: 'Come learn.', cta: 'Register' },
      variantIndex: 0,
    });
    expect(prompt).toContain('#112233');
    expect(prompt).toContain('#445566');
    expect(prompt).toContain('#010203');
    expect(prompt).toContain('Event palette:');
    expect(prompt).not.toMatch(/All Things AI palette/i);
    expect(prompt).toContain(themed.name);
  });

  it('falls back to Launchpad palette when event theme is unset', () => {
    const prompt = buildAdCreativePrompt({
      event,
      intent: 'general',
      copy: { headline: 'Join us', body: 'Come learn.', cta: 'Register' },
      variantIndex: 0,
    });
    expect(prompt).toContain('#307fe2');
    expect(prompt).toContain('#ef8b39');
    expect(prompt).toContain('Event palette:');
    expect(prompt).not.toMatch(/All Things AI palette/i);
  });

  it('returns stable placeholder creative URLs per variant', () => {
    const a = placeholderCreativeUrl(event.slug, 0);
    const b = placeholderCreativeUrl(event.slug, 0);
    const c = placeholderCreativeUrl(event.slug, 1);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^https:\/\/picsum\.photos\/seed\//);
  });

  it('assembles an exportable ad-asset package for channel adapters', () => {
    const copies = buildFallbackCopyVariants(event, 'cfp_open', 2);
    const pkg = buildAdAssetPackage({
      event,
      intent: 'cfp_open',
      landingTarget: 'cfp',
      channelHint: 'linkedin',
      copies,
      creatives: [
        {
          imageUrl: placeholderCreativeUrl(event.slug, 0),
          imagePrompt: 'prompt-0',
          alt: 'alt-0',
          provider: 'placeholder',
        },
        null,
      ],
      origin: 'https://example.test',
      assetSetId: 'set_1',
    });

    expect(pkg.kind).toBe('ad-asset-package');
    expect(pkg.version).toBe(1);
    expect(pkg.variants).toHaveLength(2);
    expect(pkg.assetSetId).toBe('set_1');
    for (const v of pkg.variants) {
      expect(hasRequiredUtm(v.landingUrl)).toBe(true);
      expect(v.landingUrl).toContain('/cfp?');
      expect(v.utm.source).toBe('linkedin');
      expect(v.utm.campaign).toContain('cfp_open');
    }
    expect(pkg.variants[0]!.creative?.provider).toBe('placeholder');
    expect(pkg.variants[1]!.creative).toBeNull();

    const json = serializeAdAssetPackage(pkg);
    const reparsed = JSON.parse(json);
    expect(reparsed.kind).toBe('ad-asset-package');
  });

  it('plans creative batches without executing generation', () => {
    const copies = buildFallbackCopyVariants(event, 'general', 2);
    const plan = planAdCreativeBatch({
      event,
      intent: 'general',
      copies,
    });
    expect(plan.kind).toBe('ad-creative-generation-plan');
    expect(plan.requests).toHaveLength(2);
    expect(plan.requests[0]!.width).toBe(1200);
    expect(plan.requests[0]!.prompt.length).toBeGreaterThan(20);
  });
});
