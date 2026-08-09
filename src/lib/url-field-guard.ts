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
 * True for an absolute http(s) URL, optionally a site-relative path, or empty
 * (optional fields).
 */
export function isValidUrlOrPath(
  value: string,
  options: Pick<UrlFieldGuardOptions, 'allowSiteRelativePath'> = {}
): boolean {
  const allowSiteRelativePath = options.allowSiteRelativePath !== false;
  const trimmed = value.trim();
  if (trimmed === '') return true; // optional
  if (allowSiteRelativePath && trimmed.startsWith('/')) {
    return !trimmed.startsWith('//');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Field-level URL check with specific, actionable messages (#1209).
 *
 * Returns undefined when valid/empty. Pure — safe to call on the client before
 * invoking a server action so a multi-megabyte data URI never leaves the
 * browser (where Next would reject the body with no field context).
 */
export function urlFieldError(
  value: string,
  options: UrlFieldGuardOptions = {}
): string | undefined {
  const maxLength = options.maxLength ?? URL_FIELD_MAX_LENGTH;
  const allowSiteRelativePath = options.allowSiteRelativePath !== false;
  const label = options.label?.trim() || 'This field';
  const trimmed = value.trim();
  if (trimmed === '') return undefined;

  // data: first — organizers who paste/inlined a banner need that diagnosis,
  // not a generic "too long" or "not a URL" line.
  if (/^data:/i.test(trimmed)) {
    return allowSiteRelativePath
      ? 'Inlined images (data:…) are not supported. Host the image and paste its https:// URL, or a site path such as /brand/logo.svg.'
      : `${label}: inlined images (data:…) are not supported. Host the image and paste its https:// URL.`;
  }

  if (trimmed.length > maxLength) {
    return allowSiteRelativePath
      ? `${label} holds a URL (max ${maxLength.toLocaleString()} characters), not an inlined image. Host the file and paste its https:// link or a site path starting with /.`
      : `${label} holds a URL (max ${maxLength.toLocaleString()} characters), not an inlined image. Host the file and paste its https:// link.`;
  }

  if (!isValidUrlOrPath(value, { allowSiteRelativePath })) {
    return allowSiteRelativePath
      ? 'Enter a full URL (https://…) or a site path starting with /.'
      : `${label} must be a full URL (https://…).`;
  }

  return undefined;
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
