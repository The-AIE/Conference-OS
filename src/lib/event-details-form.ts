/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * Event Details form validation — pure helpers only (no DB).
 *
 * Client-safe pre-check for /organizer/events/[slug]/settings Event Details
 * before updateEventDetails runs (#1209). Server still validates with
 * normalizeOptionalHttpUrl; this module exists so a multi-MB data: banner
 * never hits Next's ~1MB server-action body limit.
 *
 * URL shape rules match the server action: absolute http(s) only — no
 * site-relative paths (unlike Organization / event logo branding).
 */

import {
  URL_FIELD_MAX_LENGTH,
  urlFieldError,
  validateUrlFields,
  type UrlFieldSpec,
} from '@/lib/url-field-guard';

export const EVENT_DETAILS_URL_MAX_LENGTH = URL_FIELD_MAX_LENGTH;

export type EventDetailsUrlField = 'bannerUrl' | 'websiteUrl' | 'linkedinUrl';

export type EventDetailsUrlInput = Partial<Record<EventDetailsUrlField, string>>;

export type EventDetailsFieldErrors = Partial<Record<EventDetailsUrlField, string>>;

/**
 * URL columns posted by the Event Details section. Banner is the field the
 * owner screenshotted in #1209 (inlined base64); website/linkedin share the
 * same transport limit if someone pastes a huge value.
 */
export const EVENT_DETAILS_URL_FIELDS: readonly UrlFieldSpec<EventDetailsUrlField>[] = [
  { key: 'bannerUrl', label: 'Banner URL', allowSiteRelativePath: false },
  { key: 'websiteUrl', label: 'Website URL', allowSiteRelativePath: false },
  { key: 'linkedinUrl', label: 'LinkedIn URL', allowSiteRelativePath: false },
];

/** Single-field check used by tests and optional live blur handlers. */
export function eventDetailsUrlFieldError(
  field: EventDetailsUrlField,
  value: string
): string | undefined {
  const spec = EVENT_DETAILS_URL_FIELDS.find((f) => f.key === field);
  return urlFieldError(value, {
    label: spec?.label,
    allowSiteRelativePath: false,
    maxLength: EVENT_DETAILS_URL_MAX_LENGTH,
  });
}

/**
 * Validate Event Details URL fields. Empty object means valid.
 * Call on the client before updateEventDetails so the payload never leaves
 * the browser when a field is an inlined data: image or over-length.
 */
export function validateEventDetailsUrlFields(
  input: EventDetailsUrlInput
): EventDetailsFieldErrors {
  return validateUrlFields(input, EVENT_DETAILS_URL_FIELDS);
}
