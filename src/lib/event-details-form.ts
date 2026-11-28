/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * Validate Event Details URLs on the client before submission so oversized data URIs cannot hit the
 * Server Action body limit before server validation. Match normalizeOptionalHttpUrl by accepting
 * absolute HTTP(S) URLs only, without site-relative paths.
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
 * Apply transport-size limits to banner, website, and LinkedIn URLs before submitting Event
 * Details.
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
