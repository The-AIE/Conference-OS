/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Mutable registry so new skills can be registered at runtime or in tests
 * without rewriting the runner shell.
 */

import { STARTER_PROMOTION_SKILLS } from './catalog';
import type { PromotionSkill } from './types';

const skillsById = new Map<string, PromotionSkill>();

function seedDefaults(): void {
  if (skillsById.size > 0) return;
  for (const skill of STARTER_PROMOTION_SKILLS) {
    skillsById.set(skill.id, skill);
  }
}

/** Register or replace a skill definition (extensibility surface). */
export function registerPromotionSkill(skill: PromotionSkill): void {
  seedDefaults();
  if (!skill.id?.trim()) {
    throw new Error('Promotion skill requires a non-empty id.');
  }
  skillsById.set(skill.id, skill);
}

/** Remove a skill by id (tests / custom deployments). */
export function unregisterPromotionSkill(skillId: string): boolean {
  seedDefaults();
  return skillsById.delete(skillId);
}

export function getPromotionSkill(skillId: string): PromotionSkill | null {
  seedDefaults();
  return skillsById.get(skillId) ?? null;
}

/** Stable list for UI and API — sorted by registration order of starters + extras. */
export function listPromotionSkills(): PromotionSkill[] {
  seedDefaults();
  return Array.from(skillsById.values());
}

/** Public metadata only (safe for client props — no functions). */
export function listPromotionSkillSummaries(): Array<{
  id: string;
  name: string;
  description: string;
  category: string;
  defaults: PromotionSkill['defaults'];
}> {
  return listPromotionSkills().map((s) => ({
    id: s.id,
    name: s.name,
    description: s.description,
    category: s.category,
    defaults: { ...s.defaults },
  }));
}

/** Reset registry to starter set only (tests). */
export function resetPromotionSkillRegistry(): void {
  skillsById.clear();
  for (const skill of STARTER_PROMOTION_SKILLS) {
    skillsById.set(skill.id, skill);
  }
}
