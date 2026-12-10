/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { z } from 'zod';

export const DEFAULT_HTTP_URL_MAX_LENGTH = 2_048;

export class HttpUrlValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HttpUrlValidationError';
  }
}

export interface HttpUrlValidationOptions {
  label?: string;
  maxLength?: number;
  kind?: 'link' | 'image';
}

export function normalizePublicHostname(url: URL, label: string) {
  const parsedHostname = url.hostname.toLowerCase();
  const hostname = parsedHostname.endsWith('.')
    ? parsedHostname.slice(0, -1)
    : parsedHostname;
  const forbiddenSuffixes = ['localhost', 'local', 'internal', 'home.arpa'];
  const isForbiddenName = forbiddenSuffixes.some(
    (suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`)
  );
  const labels = hostname.split('.');
  const isIpv4AddressCandidate =
    labels.length <= 4 &&
    labels.every((part) => /^(?:0x[0-9a-f]+|[0-9]+)$/u.test(part));
  const isIpLiteral =
    /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(hostname) ||
    isIpv4AddressCandidate ||
    hostname.includes(':') ||
    hostname.startsWith('[');
  const isDnsName =
    labels.length >= 2 &&
    hostname.length <= 253 &&
    labels.every((part) =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(part)
    );

  if (!hostname || isForbiddenName || isIpLiteral || !isDnsName) {
    throw new HttpUrlValidationError(
      `${label} must use a public DNS hostname.`
    );
  }
  return hostname;
}

/**
 * Normalize a user-entered HTTP(S) link without making a network request.
 * Empty values clear the field; invalid or unsafe schemes fail closed.
 * asUrl returns the validated object for consumers that need its origin or path.
 */
export function normalizeOptionalHttpUrl(value: unknown, options: HttpUrlValidationOptions & { asUrl: true }): URL | null;
export function normalizeOptionalHttpUrl(value: unknown, options?: HttpUrlValidationOptions): string | null;
export function normalizeOptionalHttpUrl(
  value: unknown,
  options: HttpUrlValidationOptions & { asUrl?: boolean } = {}
): string | URL | null {
  const {
    label = 'URL',
    maxLength = DEFAULT_HTTP_URL_MAX_LENGTH,
    kind = 'link',
  } = options;
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new HttpUrlValidationError(`${label} must be a web address.`);
  }
  if (value.length > maxLength) {
    throw new HttpUrlValidationError(
      `${label} must be ${maxLength.toLocaleString()} characters or fewer.`
    );
  }

  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/[\s\u0000-\u001f\u007f-\u009f]/u.test(trimmed)) {
    throw new HttpUrlValidationError(
      `${label} cannot contain whitespace or control characters.`
    );
  }

  if (kind === 'image' && trimmed.includes('\\')) {
    throw new HttpUrlValidationError(`${label} cannot contain backslashes.`);
  }
  if (kind === 'image' && !/^https:\/\/[^/]/i.test(trimmed)) {
    throw new HttpUrlValidationError(`${label} must use HTTPS.`);
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new HttpUrlValidationError(
      `${label} must be a valid HTTP(S) address.`
    );
  }
  if (kind === 'image' && url.protocol !== 'https:') {
    throw new HttpUrlValidationError(`${label} must use HTTPS.`);
  }
  if (
    kind === 'link' &&
    url.protocol !== 'http:' &&
    url.protocol !== 'https:'
  ) {
    throw new HttpUrlValidationError(`${label} must use HTTP or HTTPS.`);
  }
  if (url.username || url.password) {
    throw new HttpUrlValidationError(`${label} cannot contain credentials.`);
  }
  url.hostname = normalizePublicHostname(url, label);

  const normalized = url.toString();
  if (normalized.length > maxLength) {
    throw new HttpUrlValidationError(
      `${label} must be ${maxLength.toLocaleString()} characters or fewer after normalization.`
    );
  }
  return options.asUrl ? url : normalized;
}

/**
 * RTMP endpoints are transport destinations, not browser links. Keep their
 * protocol contract separate while applying the same length and credential
 * protections as stored HTTP(S) links.
 */
export function normalizeOptionalRtmpUrl(
  value: unknown,
  options: HttpUrlValidationOptions = {}
): string | null {
  const { label = 'Stream URL', maxLength = DEFAULT_HTTP_URL_MAX_LENGTH } = options;
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new HttpUrlValidationError(`${label} must be a streaming address.`);
  }
  if (value.length > maxLength) {
    throw new HttpUrlValidationError(
      `${label} must be ${maxLength.toLocaleString()} characters or fewer.`
    );
  }

  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/[\s\u0000-\u001f\u007f-\u009f]/u.test(trimmed)) {
    throw new HttpUrlValidationError(
      `${label} cannot contain whitespace or control characters.`
    );
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new HttpUrlValidationError(`${label} must be a valid RTMP(S) address.`);
  }
  if (url.protocol !== 'rtmp:' && url.protocol !== 'rtmps:') {
    throw new HttpUrlValidationError(`${label} must use RTMP or RTMPS.`);
  }
  if (!url.hostname) {
    throw new HttpUrlValidationError(
      `${label} must be a valid RTMP(S) address with a public hostname.`
    );
  }
  if (url.username || url.password) {
    throw new HttpUrlValidationError(`${label} cannot contain credentials.`);
  }
  url.hostname = normalizePublicHostname(url, label);
  const normalized = url.toString();
  if (normalized.length > maxLength) {
    throw new HttpUrlValidationError(
      `${label} must be ${maxLength.toLocaleString()} characters or fewer after normalization.`
    );
  }
  return normalized;
}

export function httpUrlSchema(
  label = 'URL',
  maxLength = DEFAULT_HTTP_URL_MAX_LENGTH,
  kind: HttpUrlValidationOptions['kind'] = 'link'
) {
  return z.string().transform((value, context) => {
    try {
      const normalized = normalizeOptionalHttpUrl(value, {
        label,
        maxLength,
        kind,
      });
      if (!normalized) {
        context.addIssue({ code: 'custom', message: `${label} is required.` });
        return z.NEVER;
      }
      return normalized;
    } catch (error) {
      context.addIssue({
        code: 'custom',
        message:
          error instanceof HttpUrlValidationError
            ? error.message
            : `${label} must be a valid HTTP(S) address.`,
      });
      return z.NEVER;
    }
  });
}

export function optionalHttpUrlSchema(
  label = 'URL',
  maxLength = DEFAULT_HTTP_URL_MAX_LENGTH,
  kind: HttpUrlValidationOptions['kind'] = 'link'
) {
  return z.preprocess(
    (value) =>
      value === null ||
      value === undefined ||
      (typeof value === 'string' &&
        value.length <= maxLength &&
        value.trim() === '')
        ? undefined
        : value,
    httpUrlSchema(label, maxLength, kind).optional()
  );
}

/**
 * Profile-style inputs must distinguish an omitted field from an explicit
 * empty string, because an empty string means "clear this field."
 */
export function httpUrlOrEmptySchema(
  label = 'URL',
  maxLength = DEFAULT_HTTP_URL_MAX_LENGTH,
  kind: HttpUrlValidationOptions['kind'] = 'link'
) {
  return z
    .string()
    .transform((value, context) => {
      try {
        return normalizeOptionalHttpUrl(value, { label, maxLength, kind }) ?? '';
      } catch (error) {
        context.addIssue({
          code: 'custom',
          message:
            error instanceof HttpUrlValidationError
              ? error.message
              : `${label} must be a valid HTTP(S) address.`,
        });
        return z.NEVER;
      }
    })
    .optional();
}
