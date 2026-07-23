/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  STARTER_PROMOTION_SKILLS,
  adPackageFromStoredJson,
  buildFallbackCopyVariants,
  checkProhibitedWords,
  getPromotionSkill,
  hasRequiredUtm,
  isSkillAssetPack,
  listPromotionSkillSummaries,
  listPromotionSkills,
  registerPromotionSkill,
  resetPromotionSkillRegistry,
  runPromotionSkillSync,
  unregisterPromotionSkill,
  type PromotionSkill,
  type SkillEventContext,
} from '@/lib/promotions';

const event: SkillEventContext = {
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
  ticketSummary: 'Early bird ($299), General ($499)',
  speakers: [
    { name: 'Ada Lovelace', title: 'AI Operator' },
    { name: 'Grace Hopper', title: 'Systems Lead' },
  ],
  tracks: [
    { name: 'Enterprise AI', description: 'Ops and governance' },
    { name: 'Builders', description: 'Hands-on agents' },
  ],
  sponsors: [
    { companyName: 'Acme Cloud', tierName: 'Gold' },
    { companyName: 'Nebula Labs', tierName: 'Silver' },
  ],
};

afterEach(() => {
  resetPromotionSkillRegistry();
});

describe('promotions skills library (#437)', () => {
  it('ships the starter playbook set', () => {
    const skills = listPromotionSkills();
    const ids = skills.map((s) => s.id).sort();
    expect(ids).toEqual(
      [
        'early-bird',
        'last-chance',
        'speaker-announcement',
        'sponsor-thank-you',
        'track-spotlight',
      ].sort()
    );
    expect(STARTER_PROMOTION_SKILLS).toHaveLength(5);
    expect(listPromotionSkillSummaries()).toHaveLength(5);
    for (const summary of listPromotionSkillSummaries()) {
      expect(summary.name.length).toBeGreaterThan(0);
      expect(summary.description.length).toBeGreaterThan(0);
      expect(summary.defaults.variantCount).toBeGreaterThan(0);
    }
  });

  it('allows registering a new skill without rewriting the shell', () => {
    const custom: PromotionSkill = {
      id: 'community-meetup-boost',
      name: 'Community meetup boost',
      description: 'Test skill for extensibility.',
      category: 'Test',
      defaults: {
        intent: 'general',
        landingTarget: 'event',
        channelHint: 'generic',
        variantCount: 1,
        includeCreative: false,
      },
      buildBrief: () => 'Custom brief',
      buildTargeting: () => ({
        channelHint: 'generic',
        audienceSummary: 'Local community',
        interests: ['Meetups'],
      }),
      buildSchedule: () => ({
        startAt: new Date().toISOString(),
        endAt: new Date(Date.now() + 86400000).toISOString(),
        timezone: 'UTC',
        rationale: 'One-day boost',
      }),
    };

    registerPromotionSkill(custom);
    expect(getPromotionSkill('community-meetup-boost')?.name).toBe(
      'Community meetup boost'
    );
    expect(listPromotionSkills().some((s) => s.id === custom.id)).toBe(true);

    expect(unregisterPromotionSkill(custom.id)).toBe(true);
    expect(getPromotionSkill(custom.id)).toBeNull();
  });

  it('runs each starter skill into a structured skill pack with UTMs', () => {
    for (const skill of STARTER_PROMOTION_SKILLS) {
      const copies = buildFallbackCopyVariants(
        event,
        skill.defaults.intent,
        skill.defaults.variantCount
      );
      const { pack, copySource } = runPromotionSkillSync({
        skillId: skill.id,
        event,
        copies,
        overrides: { origin: 'https://example.test' },
      });

      expect(copySource).toBe('provided');
      expect(isSkillAssetPack(pack)).toBe(true);
      expect(pack.skillId).toBe(skill.id);
      expect(pack.skillName).toBe(skill.name);
      expect(pack.assets.kind).toBe('ad-asset-package');
      expect(pack.assets.variants.length).toBe(copies.length);
      expect(pack.targeting.audienceSummary.length).toBeGreaterThan(10);
      expect(pack.targeting.interests.length).toBeGreaterThan(0);
      expect(pack.schedule.startAt).toBeTruthy();
      expect(pack.schedule.endAt).toBeTruthy();
      expect(pack.schedule.rationale.length).toBeGreaterThan(10);

      for (const v of pack.assets.variants) {
        expect(hasRequiredUtm(v.landingUrl)).toBe(true);
        expect(v.landingUrl).toContain('https://example.test/');
        expect(
          checkProhibitedWords(`${v.copy.headline} ${v.copy.body} ${v.copy.cta}`)
            .ok
        ).toBe(true);
      }
    }
  });

  it('grounds track and sponsor playbooks in event data', () => {
    const trackSkill = getPromotionSkill('track-spotlight')!;
    const brief = trackSkill.buildBrief(event);
    expect(brief).toContain('Enterprise AI');
    const targeting = trackSkill.buildTargeting(event);
    expect(targeting.interests.some((i) => i.includes('Enterprise AI'))).toBe(
      true
    );
    expect(targeting.geo?.join(' ')).toMatch(/Durham/);

    const sponsorSkill = getPromotionSkill('sponsor-thank-you')!;
    const sponsorBrief = sponsorSkill.buildBrief(event);
    expect(sponsorBrief).toContain('Acme Cloud');
    const sponsorTargeting = sponsorSkill.buildTargeting(event);
    expect(
      sponsorTargeting.interests.some((i) => i.includes('Acme Cloud'))
    ).toBe(true);
  });

  it('extracts nested ad packages from stored skill packs', () => {
    const copies = buildFallbackCopyVariants(event, 'early_bird', 2);
    const { pack } = runPromotionSkillSync({
      skillId: 'early-bird',
      event,
      copies,
      overrides: { origin: 'https://example.test' },
      assetSetId: 'set_skill_1',
    });

    const nested = adPackageFromStoredJson(pack);
    expect(nested?.kind).toBe('ad-asset-package');
    expect(nested?.assetSetId).toBe('set_skill_1');
    expect(nested?.variants).toHaveLength(2);

    expect(adPackageFromStoredJson(pack.assets)?.kind).toBe('ad-asset-package');
    expect(adPackageFromStoredJson({ kind: 'nope' })).toBeNull();
  });

  it('throws on unknown skill ids', () => {
    expect(() =>
      runPromotionSkillSync({
        skillId: 'does-not-exist',
        event,
        copies: buildFallbackCopyVariants(event, 'general', 1),
      })
    ).toThrow(/Unknown promotion skill/);
  });
});
