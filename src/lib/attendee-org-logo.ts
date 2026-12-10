/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { normalizeCustomDomain } from './custom-domain-core';
import { imgSrcAllowsUrl } from './security-headers';
import { isAttendeeOrgMarkPath } from './attendee-org-logo-path';
import { DEFAULT_HTTP_URL_MAX_LENGTH, HttpUrlValidationError, normalizeOptionalHttpUrl } from './url-validation';

type LogoContext = {
  installOrigin: string;
  customDomain: string | null;
  /** Set by middleware from the request URL, never from form input. */
  currentOrigin?: string;
  /** Presence identifies an update; undefined return means omit the column. */
  existingLogoUrl?: string | null;
};

/** Canonical URL validation followed by attendee-logo portability and image policy. */
export function normalizeAttendeeOrgLogo(value: unknown, context: LogoContext): string | null | undefined {
  const updating = 'existingLogoUrl' in context;
  if (value === undefined) return updating ? undefined : null;
  if (value === null) return null;
  const label = 'Organization logo URL';
  const trimmed = typeof value === 'string' ? value.trim() : value;
  if (updating && typeof trimmed === 'string' && trimmed === context.existingLogoUrl) return undefined;
  if (typeof trimmed === 'string' && isAttendeeOrgMarkPath(trimmed)) {
    if ((value as string).length > DEFAULT_HTTP_URL_MAX_LENGTH) {
      throw new HttpUrlValidationError(`${label} must be 2,048 characters or fewer.`);
    }
    return trimmed;
  }
  let url: URL | null;
  try {
    // Request the parsed URL to keep canonical validation and portability to one parse.
    url = normalizeOptionalHttpUrl(value, { label, kind: 'image', asUrl: true });
  } catch (error) {
    // Preserve the attendee form's established copy while sharing all generic rules.
    if (error instanceof HttpUrlValidationError) {
      if ([`${label} cannot contain whitespace or control characters.`, `${label} cannot contain backslashes.`].includes(error.message)) {
        throw new HttpUrlValidationError(`${label} cannot contain whitespace, backslashes or control characters.`);
      }
      if ([`${label} must use HTTPS.`, `${label} must be a valid HTTP(S) address.`].includes(error.message)) {
        throw new HttpUrlValidationError(`${label} must be a valid HTTPS address or an /org-marks/ SVG path.`);
      }
    }
    throw error;
  }
  if (!url) return null;
  const portable = url.pathname + url.search + url.hash;
  const customDomain = normalizeCustomDomain(context.customDomain);
  if (url.origin === new URL(context.installOrigin).origin ||
      url.origin === context.currentOrigin ||
      (customDomain && url.origin === `https://${customDomain}`)) {
    // A portable value must never become a protocol-relative URL on render.
    if (portable.startsWith('//')) throw new HttpUrlValidationError(`${label} must use a root-relative path with one leading slash.`);
    return portable;
  }
  if (!imgSrcAllowsUrl(url, context.currentOrigin ?? context.installOrigin)) {
    throw new HttpUrlValidationError(`${label} host "${url.hostname}" is not allowed by this site’s image policy.`);
  }
  return url.href;
}
