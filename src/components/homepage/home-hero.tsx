/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReactNode } from 'react';
import type { HomeRenderContext } from '@/components/homepage-renderers';

export {
  parseHomeHeroConfig,
  HOME_HERO_ACCEPTED_SHAPE,
  type HomeHeroConfig,
} from '@/components/homepage/home-hero-config';

/**
 * HOME_HERO renderer (#1983). Registered by the home page foundation so the
 * type, config schema, and surface split can land first; it draws nothing
 * until the home hero lane implements it.
 */
export function renderHomeHero(
  _ctx: HomeRenderContext,
  _config: Record<string, unknown>,
): ReactNode {
  return null;
}
