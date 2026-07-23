/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Promotion skills library (#437) — prebuilt playbooks that produce
 * coordinated, channel-ready asset packs from event data.
 */

export type {
  TargetingSuggestion,
  ScheduleSuggestion,
  SkillAssetPack,
  SkillEventContext,
  SkillDefaults,
  PromotionSkill,
  RunPromotionSkillInput,
  RunPromotionSkillResult,
} from './types';
export { isSkillAssetPack } from './types';

export {
  registerPromotionSkill,
  unregisterPromotionSkill,
  getPromotionSkill,
  listPromotionSkills,
  listPromotionSkillSummaries,
  resetPromotionSkillRegistry,
} from './registry';

export {
  STARTER_PROMOTION_SKILLS,
  earlyBirdSkill,
  speakerAnnouncementSkill,
  trackSpotlightSkill,
  sponsorThankYouSkill,
  lastChanceSkill,
} from './catalog';

export { runPromotionSkill, runPromotionSkillSync } from './run';
