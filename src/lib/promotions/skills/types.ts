/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Promotion skills library (#437 / B44) — playbook types.
 *
 * Each skill is a conference-agnostic playbook that produces a coordinated
 * asset pack: ad variants (copy + creative + UTM landings) plus targeting
 * and schedule hints for channel adapters.
 */

import type {
  AdAssetPackage,
  CampaignIntent,
  ChannelHint,
  EventAdContext,
  LandingTarget,
} from '../types';

/** Soft audience / geo / interest hints for Meta/Google/LinkedIn adapters. */
export interface TargetingSuggestion {
  channelHint: ChannelHint;
  /** One-line audience summary for organizers and adapters. */
  audienceSummary: string;
  interests: string[];
  /** City / region strings when the event has venue data. */
  geo?: string[];
  ageRange?: { min: number; max: number };
  exclusions?: string[];
  notes?: string;
}

/** Suggested flight window + optional phases (awareness → conversion). */
export interface ScheduleSuggestion {
  startAt: string;
  endAt: string;
  timezone: string;
  phases?: Array<{
    name: string;
    startAt: string;
    endAt: string;
    note?: string;
  }>;
  rationale: string;
}

/**
 * Versioned skill pack. Channel adapters should consume `assets` (the #436
 * ad-asset package) plus targeting/schedule metadata.
 */
export interface SkillAssetPack {
  version: 1;
  kind: 'skill-asset-pack';
  skillId: string;
  skillName: string;
  event: {
    id: string;
    slug: string;
    name: string;
  };
  /** Nested channel-ready ad package (copy + creative slots + UTMs). */
  assets: AdAssetPackage;
  targeting: TargetingSuggestion;
  schedule: ScheduleSuggestion;
  generatedAt: string;
}

/** Runtime context beyond the core ad event shape — tracks, sponsors, etc. */
export interface SkillEventContext extends EventAdContext {
  tracks?: Array<{ name: string; description?: string | null }>;
  sponsors?: Array<{ companyName: string; tierName?: string | null }>;
  ticketSaleOpen?: boolean | null;
  cfpOpen?: boolean | null;
}

export interface SkillDefaults {
  intent: CampaignIntent | string;
  landingTarget: LandingTarget;
  channelHint: ChannelHint;
  variantCount: number;
  includeCreative: boolean;
}

/**
 * Declarative playbook definition. New skills = new definition objects
 * registered in the catalog; the runner/shell does not need a rewrite.
 */
export interface PromotionSkill {
  id: string;
  name: string;
  description: string;
  /** Short UI badge, e.g. "Conversion", "Awareness". */
  category: string;
  defaults: SkillDefaults;
  /**
   * Build an optional brief injected into copy generation so variants
   * stay grounded in event-specific facts for this playbook.
   */
  buildBrief: (event: SkillEventContext) => string | null;
  buildTargeting: (event: SkillEventContext) => TargetingSuggestion;
  buildSchedule: (event: SkillEventContext) => ScheduleSuggestion;
}

export interface RunPromotionSkillInput {
  skillId: string;
  event: SkillEventContext;
  /** Override skill defaults without forking the skill definition. */
  overrides?: Partial<{
    intent: CampaignIntent | string;
    landingTarget: LandingTarget;
    channelHint: ChannelHint;
    count: number;
    brief: string | null;
    includeCreative: boolean;
    origin: string;
  }>;
  /** Pre-generated copies (tests / dry-run); when omitted, runner generates. */
  copies?: AdAssetPackage['variants'][number]['copy'][];
  creatives?: AdAssetPackage['variants'][number]['creative'][];
  assetSetId?: string;
  generatedAt?: Date | string;
}

export interface RunPromotionSkillResult {
  pack: SkillAssetPack;
  copySource: 'llm' | 'fallback' | 'provided';
}

export function isSkillAssetPack(raw: unknown): raw is SkillAssetPack {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  return obj.kind === 'skill-asset-pack' && obj.version === 1;
}
