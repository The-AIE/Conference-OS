/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { normalizeCustomDomain } from './custom-domain-core';
import { imgSrcAllowsUrl } from './security-headers';
import { isAttendeeOrgMarkPath } from './attendee-org-logo-path';
import { DEFAULT_HTTP_URL_MAX_LENGTH, HttpUrlValidationError, normalizePublicHostname } from './url-validation';

type LogoContext = {
  installOrigin: string;
  customDomain: string | null;
  /** Presence identifies an update; undefined return means omit the column. */
  existingLogoUrl?: string | null;
};

/** One normalization boundary for create/update; parse submitted absolute URLs only once. */
export function normalizeAttendeeOrgLogo(value: unknown, context: LogoContext): string | null | undefined {
  const updating = 'existingLogoUrl' in context;
  if (value === undefined) return updating ? undefined : null;
  if (value === null) return null;
  const label = 'Organization logo URL';
  if (typeof value !== 'string') throw new HttpUrlValidationError(`${label} must be a web address.`);
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (updating && trimmed === context.existingLogoUrl) return undefined;
  if (trimmed.length > DEFAULT_HTTP_URL_MAX_LENGTH) {
    throw new HttpUrlValidationError(`${label} must be 2,048 characters or fewer.`);
  }
  if (/[\s\\\u0000-\u001f\u007f-\u009f]/u.test(trimmed)) {
    throw new HttpUrlValidationError(`${label} cannot contain whitespace, backslashes or control characters.`);
  }
  if (isAttendeeOrgMarkPath(trimmed)) return trimmed;
  let url: URL;
  try {
    if (!/^https:\/\/[^/]/i.test(trimmed)) throw new Error();
    url = new URL(trimmed);
  } catch {
    throw new HttpUrlValidationError(`${label} must be a valid HTTPS address or an /org-marks/ SVG path.`);
  }
  if (url.username || url.password) throw new HttpUrlValidationError(`${label} cannot contain credentials.`);
  url.hostname = normalizePublicHostname(url, label);
  const portable = url.pathname + url.search + url.hash;
  if (url.href.length > DEFAULT_HTTP_URL_MAX_LENGTH) {
    throw new HttpUrlValidationError(`${label} must be 2,048 characters or fewer after normalization.`);
  }

  if (isAttendeeOrgMarkPath(portable) || url.origin === context.installOrigin ||
      url.hostname === normalizeCustomDomain(context.customDomain)) {
    // A portable value must never become a protocol-relative URL on render.
    if (portable.startsWith('//')) throw new HttpUrlValidationError(`${label} must use a root-relative path with one leading slash.`);
    return portable;
  }
  if (!imgSrcAllowsUrl(url, context.installOrigin)) {
    throw new HttpUrlValidationError(`${label} host "${url.hostname}" is not allowed by this site’s image policy.`);
  }
  return url.href;
}
