/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Organizer chrome uses the committed ConferenceOS assets under public/brand. Public product
 * fallbacks should reuse these paths when they adopt the same branding.
 */

/** Self-hosted ConferenceOS product mark (SVG, transparent outside the tile). */
export const CONFERENCEOS_MARK_PATH = '/brand/conferenceos-mark.svg' as const;

/** Accessible name for product-home links that render the mark. */
export const CONFERENCEOS_PRODUCT_NAME = 'ConferenceOS' as const;
