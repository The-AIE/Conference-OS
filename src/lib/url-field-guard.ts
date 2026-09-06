/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * Client-safe URL field guard (#1209).
 *
 * Pure helpers only — no DB, no server-only imports. Organizer forms call
 * these before invoking a server action so a multi-MB inlined `data:` image
 * never leaves the browser (Next's default server-action body limit is ~1MB
 * and fails with no field context when the payload is oversized).
 *
 * Server-side validation remains authoritative (normalizeOptionalHttpUrl /
 * form-specific validators). This module is the transport-limit pre-check
 * shared by every form that posts a user-supplied URL column.
 */

/** Matches `DEFAULT_HTTP_URL_MAX_LENGTH` in url-validation.ts. */
export const URL_FIELD_MAX_LENGTH = 2_048;

export type UrlFieldGuardOptions = {
  maxLength?: number;
  /**
   * When true, accept site-relative paths beginning with `/` (not `//`).
   * Organization branding and event logo fields need this for seeded defaults
   * like `/brand/logo.svg`. Strict HTTP(S) columns (event banner) pass false.
   * Default: true.
   */
  allowSiteRelativePath?: boolean;
  /**
   * Human field name for messages, e.g. "Banner URL". Defaults to "This field".
   */
  label?: string;
};

export type UrlFieldSpec<K extends string = string> = {
  key: K;
  label?: string;
  allowSiteRelativePath?: boolean;
  maxLength?: number;
};

/**
 * True when `value` looks like a schemeless host + optional path that we can
 * safely promote to `https://` (e.g. `www.facebook.com/AllThingsAI`,
 * `facebook.com/allthingsai`). Used by #1115: operators paste social URLs the
 * way a browser displays them (no scheme).
 *
 * Rejects values that already carry a scheme, site-relative paths, protocol-
 * relative URLs, whitespace, and anything that is not a plausible DNS host.
 */
export function isSchemelessBareDomain(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  // WHATWG treats `\\` as `/` for special schemes. Accepting a backslash in
  // a host-shaped paste can therefore make validation and browser resolution
  // disagree about where the authority ends.
  if (trimmed.includes('\\')) return false;
  // Already has a scheme (http:, https:, javascript:, data:, ftp:, …).
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return false;
  // Site-relative (`/brand/…`) or protocol-relative (`//evil.example/…`).
  if (trimmed.startsWith('/')) return false;
  try {
    const parsed = new URL(`https://${trimmed}`);
    const host = parsed.hostname;
    // Require a multi-label DNS name (has a TLD). Single labels like
    // "localhost" and empty hosts stay rejected. Reject URL userinfo too —
    // `new URL` parses "person@example.com" as username=person, host=
    // example.com, which is an email-shaped string, not a bare domain.
    if (
      !host ||
      !host.includes('.') ||
      host.startsWith('.') ||
      host.endsWith('.') ||
      parsed.username ||
      parsed.password
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Prepend `https://` to a schemeless bare domain; leave everything else as-is
 * (after trim). Pair with {@link isValidUrlOrPath} so validation and storage
 * agree (#1115).
 */
export function normalizeSchemelessBareDomain(value: string): string {
  const trimmed = value.trim();
  if (isSchemelessBareDomain(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

/**
 * True for an absolute http(s) URL, optionally a site-relative path, a
 * schemeless bare domain (#1115), or empty (optional fields).
 */
export function isValidUrlOrPath(
  value: string,
  options: Pick<UrlFieldGuardOptions, 'allowSiteRelativePath'> = {}
): boolean {
  const allowSiteRelativePath = options.allowSiteRelativePath !== false;
  const trimmed = value.trim();
  if (trimmed === '') return true; // optional
  // A browser resolves `/\\evil.example/x` as `//evil.example/x` for an
  // http(s) base. URL paths use forward slashes; reject literal backslashes
  // everywhere. WHATWG also strips literal TAB/LF/CR bytes while parsing, so
  // reject those before the site-relative fast path can change authority.
  if (/[\t\n\r\\]/.test(trimmed)) return false;
  if (allowSiteRelativePath && trimmed.startsWith('/')) {
    return !trimmed.startsWith('//');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    // #1115: schemeless bare domains pass shape validation; save normalizes
    // them to https:// via normalizeSchemelessBareDomain.
    return isSchemelessBareDomain(trimmed);
  }
}

function dataUriMessage(label: string, allowSiteRelativePath: boolean): string {
  return allowSiteRelativePath
    ? 'Inlined images (data:…) are not supported. Host the image and paste its https:// URL, or a site path such as /brand/logo.svg.'
    : `${label}: inlined images (data:…) are not supported. Host the image and paste its https:// URL.`;
}

function overLengthMessage(
  label: string,
  maxLength: number,
  allowSiteRelativePath: boolean
): string {
  return allowSiteRelativePath
    ? `${label} holds a URL (max ${maxLength.toLocaleString()} characters), not an inlined image. Host the file and paste its https:// link or a site path starting with /.`
    : `${label} holds a URL (max ${maxLength.toLocaleString()} characters), not an inlined image. Host the file and paste its https:// link.`;
}

/**
 * Field-level URL check with specific, actionable messages (#1209).
 *
 * Returns undefined when valid/empty. Pure — safe to call on the client before
 * invoking a server action so a multi-megabyte data URI never leaves the
 * browser (where Next would reject the body with no field context).
 *
 * Length is checked on the **raw** value (not the trimmed form). Forms submit
 * the field as typed; a short URL padded with megabytes of whitespace must not
 * pass the guard while the wire payload still exceeds Next's body limit.
 */
export function urlFieldError(
  value: string,
  options: UrlFieldGuardOptions = {}
): string | undefined {
  const maxLength = options.maxLength ?? URL_FIELD_MAX_LENGTH;
  const allowSiteRelativePath = options.allowSiteRelativePath !== false;
  const label = options.label?.trim() || 'This field';

  // Transport limit first: validate the wire value. Prefer the data: diagnosis
  // when the content is clearly an inlined image so organizers get the right fix.
  if (value.length > maxLength) {
    if (/^\s*data:/i.test(value)) {
      return dataUriMessage(label, allowSiteRelativePath);
    }
    return overLengthMessage(label, maxLength, allowSiteRelativePath);
  }

  const trimmed = value.trim();
  if (trimmed === '') return undefined;

  // data: first among short values — organizers who paste/inlined a banner
  // need that diagnosis, not a generic "not a URL" line.
  if (/^data:/i.test(trimmed)) {
    return dataUriMessage(label, allowSiteRelativePath);
  }

  if (!isValidUrlOrPath(value, { allowSiteRelativePath })) {
    return allowSiteRelativePath
      ? 'Enter a full URL (https://…) or a site path starting with /.'
      : `${label} must be a full URL (https://…).`;
  }

  return undefined;
}

/**
 * True when a thrown server-action error message indicates the request body
 * exceeded Next's transport limit (genuine oversized payload).
 *
 * Do **not** treat "Failed to find Server Action" as body-size: that also
 * fires on a stale client / deployment mismatch with no image field involved.
 * Shared by every organizer form that posts URL columns (#1209).
 */
const SERVER_ACTION_BODY_SIZE_ERROR_RE =
  /\b413\b|body exceeded|(?:body|payload).{0,20}too large/i;

export function isServerActionBodySizeError(message: string): boolean {
  return SERVER_ACTION_BODY_SIZE_ERROR_RE.test(message);
}

/**
 * Validate a bag of URL fields. Returns only keys with errors (empty object =
 * valid). Skips undefined/null keys so partial forms validate cleanly.
 */
export function validateUrlFields<K extends string>(
  input: Partial<Record<K, string | null | undefined>>,
  fields: ReadonlyArray<UrlFieldSpec<K>>
): Partial<Record<K, string>> {
  const errors: Partial<Record<K, string>> = {};
  for (const field of fields) {
    const value = input[field.key];
    if (value === undefined || value === null) continue;
    const fieldError = urlFieldError(value, {
      label: field.label,
      allowSiteRelativePath: field.allowSiteRelativePath,
      maxLength: field.maxLength,
    });
    if (fieldError) errors[field.key] = fieldError;
  }
  return errors;
}
