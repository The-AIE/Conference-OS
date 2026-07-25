/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

// Single source of truth for the All Things AI wordmark used across the
// public site (nav, footer, and as a fallback event card image when an
// event has no bannerUrl of its own — e.g. imported past events that
// predate the platform and were never given a banner asset).
// Same-origin path — covered by CSP img-src 'self' (do not reintroduce a
// third-party host for this product brand asset; see #628).
export const ATA_LOGO_URL = "/brand/allthingsai-horizontal.png";
