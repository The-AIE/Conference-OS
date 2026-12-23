/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Organizer chrome and public product fallbacks use the committed ConferenceOS assets under
 * public/brand/. Reuse these paths; do not add a second asset or hotlink conferenceos.io.
 */

/** Self-hosted ConferenceOS product mark (SVG, transparent outside the tile). */
export const CONFERENCEOS_MARK_PATH = '/brand/conferenceos-mark.svg' as const;

/** Accessible name for product-home links that render the mark. */
export const CONFERENCEOS_PRODUCT_NAME = 'ConferenceOS' as const;
