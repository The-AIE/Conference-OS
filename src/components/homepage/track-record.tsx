/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReactNode } from 'react';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import type { SectionDataLoader } from '@/lib/homepage-section-data';

export {
  parseTrackRecordConfig,
  TRACK_RECORD_ACCEPTED_SHAPE,
  type TrackRecordConfig,
} from '@/components/homepage/track-record-config';

/**
 * TRACK_RECORD section data loader (#1983). Registered by the home page
 * foundation; the track record lane fills it with hosted Meetup events.
 */
export const loadTrackRecordData: SectionDataLoader = async () => ({});

/**
 * TRACK_RECORD renderer (#1983). Registered by the home page foundation so
 * the type, config schema, and surface split can land first; it draws
 * nothing until the track record lane implements it.
 */
export function renderTrackRecord(
  _ctx: HomeRenderContext,
  _config: Record<string, unknown>,
): ReactNode {
  return null;
}
