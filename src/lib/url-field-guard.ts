/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * Pre-check user-supplied URL fields in client-safe pure helpers so multi-megabyte data images
 * never cross the browser-to-action boundary and fail Next's request limit without field context.
 * Server normalization remains authoritative; this shared guard protects transport limits without
 * importing database or server-only code.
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
  /** When true, reject absolute HTTP while retaining HTTPS and allowed site-relative paths. */
  requireHttps?: boolean;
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
 * Recognize only plausible schemeless DNS hosts with optional paths for HTTPS promotion, matching
 * how organizers paste social URLs. Reject existing schemes, site-relative and protocol-relative
 * paths, whitespace, and values that are not credible DNS names.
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

/** Prepend HTTPS to a valid schemeless bare domain and leave other trimmed values unchanged. */
export function normalizeSchemelessBareDomain(value: string): string {
  const trimmed = value.trim();
  if (isSchemelessBareDomain(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

/**
 * Accept optional empty values, HTTP or HTTPS URLs, allowed site-relative paths, and valid
 * schemeless bare domains.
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
    // Validation accepts bare domains; the save path must normalize them with
    // normalizeSchemelessBareDomain before storage.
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
 * Return actionable field-level URL errors and undefined for valid or empty input, allowing the
 * client to reject oversized data URIs before a server action loses field context. Enforce the
 * length cap on the raw untrimmed value so megabytes of whitespace cannot pass validation while
 * still exceeding the transport limit.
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

  if (
    options.requireHttps &&
    !trimmed.startsWith('/') &&
    /^http:\/\//i.test(trimmed)
  ) {
    return `${label} must use HTTPS or a site path starting with /.`;
  }

  return undefined;
}

/**
 * Match HTTP 413 and body/payload-too-large messages. "Failed to find Server Action"
 * must not match: stale clients or deployment mismatch can also produce that error.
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
