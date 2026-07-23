/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { buildAdAssetPackage } from '../package';
import { clampVariantCount, generateAdCopy } from '../copy';
import { generateAdCreative } from '../creative';
import type { AdCopyVariant, AdCreativeAsset } from '../types';
import type { ChannelHint, LandingTarget } from '../types';
import { getPromotionSkill } from './registry';
import type {
  RunPromotionSkillInput,
  RunPromotionSkillResult,
  SkillAssetPack,
} from './types';

/**
 * Run a promotion playbook against event data and produce a skill asset pack
 * (ad package + targeting + schedule). Uses the #436 generation path so all
 * landing URLs carry required UTMs.
 */
export async function runPromotionSkill(
  input: RunPromotionSkillInput
): Promise<RunPromotionSkillResult> {
  const skill = getPromotionSkill(input.skillId);
  if (!skill) {
    throw new Error(`Unknown promotion skill: ${input.skillId}`);
  }

  const overrides = input.overrides ?? {};
  const intent = overrides.intent ?? skill.defaults.intent;
  const landingTarget = (overrides.landingTarget ??
    skill.defaults.landingTarget) as LandingTarget;
  const channelHint = (overrides.channelHint ??
    skill.defaults.channelHint) as ChannelHint;
  const count = clampVariantCount(
    overrides.count ?? skill.defaults.variantCount
  );
  const includeCreative =
    overrides.includeCreative ?? skill.defaults.includeCreative;

  let brief: string | null;
  if (overrides.brief !== undefined) {
    brief = overrides.brief;
  } else {
    brief = skill.buildBrief(input.event);
  }

  let copies: AdCopyVariant[];
  let copySource: RunPromotionSkillResult['copySource'];

  if (input.copies && input.copies.length > 0) {
    copies = input.copies.slice(0, count);
    while (copies.length < count) {
      copies.push(copies[copies.length - 1]!);
    }
    copySource = 'provided';
  } else {
    const generated = await generateAdCopy({
      event: input.event,
      intent,
      channel: channelHint,
      count,
      brief,
    });
    copies = generated.variants;
    copySource = generated.source;
  }

  let creatives: Array<AdCreativeAsset | null>;
  if (input.creatives) {
    creatives = input.creatives.slice(0, copies.length);
    while (creatives.length < copies.length) creatives.push(null);
  } else if (includeCreative) {
    creatives = [];
    for (let i = 0; i < copies.length; i++) {
      creatives.push(
        await generateAdCreative({
          event: input.event,
          intent,
          copy: copies[i]!,
          variantIndex: i,
        })
      );
    }
  } else {
    creatives = copies.map(() => null);
  }

  const assets = buildAdAssetPackage({
    event: input.event,
    intent,
    landingTarget,
    channelHint,
    copies,
    creatives,
    assetSetId: input.assetSetId,
    generatedAt: input.generatedAt,
    origin: overrides.origin,
  });

  const generatedAt =
    input.generatedAt instanceof Date
      ? input.generatedAt.toISOString()
      : input.generatedAt ?? assets.generatedAt;

  const pack: SkillAssetPack = {
    version: 1,
    kind: 'skill-asset-pack',
    skillId: skill.id,
    skillName: skill.name,
    event: {
      id: input.event.id,
      slug: input.event.slug,
      name: input.event.name,
    },
    assets,
    targeting: skill.buildTargeting(input.event),
    schedule: skill.buildSchedule(input.event),
    generatedAt,
  };

  return { pack, copySource };
}

/** Synchronous dry-run path for tests: no LLM / creative I/O. */
export function runPromotionSkillSync(
  input: Omit<RunPromotionSkillInput, 'copies'> & {
    copies: AdCopyVariant[];
  }
): RunPromotionSkillResult {
  const skill = getPromotionSkill(input.skillId);
  if (!skill) {
    throw new Error(`Unknown promotion skill: ${input.skillId}`);
  }

  const overrides = input.overrides ?? {};
  const intent = overrides.intent ?? skill.defaults.intent;
  const landingTarget = (overrides.landingTarget ??
    skill.defaults.landingTarget) as LandingTarget;
  const channelHint = (overrides.channelHint ??
    skill.defaults.channelHint) as ChannelHint;

  const assets = buildAdAssetPackage({
    event: input.event,
    intent,
    landingTarget,
    channelHint,
    copies: input.copies,
    creatives: input.creatives,
    assetSetId: input.assetSetId,
    generatedAt: input.generatedAt,
    origin: overrides.origin,
  });

  const generatedAt =
    input.generatedAt instanceof Date
      ? input.generatedAt.toISOString()
      : input.generatedAt ?? assets.generatedAt;

  return {
    copySource: 'provided',
    pack: {
      version: 1,
      kind: 'skill-asset-pack',
      skillId: skill.id,
      skillName: skill.name,
      event: {
        id: input.event.id,
        slug: input.event.slug,
        name: input.event.name,
      },
      assets,
      targeting: skill.buildTargeting(input.event),
      schedule: skill.buildSchedule(input.event),
      generatedAt,
    },
  };
}
