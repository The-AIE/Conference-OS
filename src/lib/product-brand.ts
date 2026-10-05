/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Committed ConferenceOS product brand assets under public/brand/.
 *
 * Site Admin (#842) uses the mark in the organizer chrome. Public header
 * product-default fallback (#834) should import the same path rather than
 * inventing a second asset or hotlinking conferenceos.io.
 */

/** Self-hosted ConferenceOS product mark (SVG, transparent outside the tile). */
export const CONFERENCEOS_MARK_PATH = '/brand/conferenceos-mark.svg' as const;

/** Accessible name for product-home links that render the mark. */
export const CONFERENCEOS_PRODUCT_NAME = 'ConferenceOS' as const;
