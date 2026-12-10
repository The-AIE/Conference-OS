/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { isPlatformHost } from './custom-domain-core';
import { imgSrcAllowsUrl } from './security-headers';
import { isAttendeeOrgLogoPath } from './attendee-org-logo-path';
import { DEFAULT_HTTP_URL_MAX_LENGTH, HttpUrlValidationError, normalizeOptionalHttpUrl } from './url-validation';

type LogoContext = {
  installOrigin: string;
  /** Set by middleware from the trusted public serving origin, never from form input. */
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
  if (typeof value === 'string' && value.length > DEFAULT_HTTP_URL_MAX_LENGTH) {
    throw new HttpUrlValidationError(`${label} must be 2,048 characters or fewer.`);
  }
  if (typeof trimmed === 'string' && isAttendeeOrgLogoPath(trimmed)) return trimmed;
  if (typeof trimmed === 'string' && trimmed) {
    if (/[\\\s\u0000-\u001f\u007f-\u009f]/u.test(trimmed)) {
      throw new HttpUrlValidationError(`${label} cannot contain whitespace, backslashes or control characters.`);
    }
    // Strict syntax belongs to this field, not every shared image URL caller.
    if (!/^https:\/\/[^/]/i.test(trimmed)) {
      throw new HttpUrlValidationError(`${label} must be a valid HTTPS address or a safe site path starting with one slash.`);
    }
  }
  let url: URL | null;
  try {
    // Request the parsed URL to keep canonical validation and portability to one parse.
    url = normalizeOptionalHttpUrl(value, { label, kind: 'image', asUrl: true });
  } catch (error) {
    // Preserve the attendee form's established copy while sharing all generic rules.
    if (error instanceof HttpUrlValidationError) {
      switch (error.code) {
        case 'whitespace':
          throw new HttpUrlValidationError(`${label} cannot contain whitespace, backslashes or control characters.`);
        case 'protocol':
        case 'address':
          throw new HttpUrlValidationError(`${label} must be a valid HTTPS address or a safe site path starting with one slash.`);
      }
    }
    throw error;
  }
  if (!url) return null;
  const portable = url.pathname + url.search + url.hash;
  const installOrigin = new URL(context.installOrigin).origin;
  const match = imgSrcAllowsUrl(url, context.currentOrigin ?? installOrigin);
  if (url.origin === installOrigin || match === 'self') {
    if (!isAttendeeOrgLogoPath(portable)) throw new HttpUrlValidationError(`${label} must use a root-relative path with one leading slash.`);
    // Custom-domain extensionless routes map under /events/{slug}; keep their
    // absolute URL so platform pages do not resolve a different resource.
    const platform = isPlatformHost(url.hostname) || url.origin === installOrigin;
    const staticPath = !url.pathname.startsWith('/events/') && /\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)$/i.test(url.pathname);
    return platform || staticPath ? portable : url.href;
  }
  if (!match) {
    throw new HttpUrlValidationError(`${label} host "${url.hostname}" is not allowed by this site’s image policy.`);
  }
  return url.href;
}
