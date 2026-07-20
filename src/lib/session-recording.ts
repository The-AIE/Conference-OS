/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  DEFAULT_HTTP_URL_MAX_LENGTH,
  HttpUrlValidationError,
  normalizeOptionalHttpUrl,
} from '@/lib/url-validation';

export const MAX_SESSION_RECORDING_URL_LENGTH = DEFAULT_HTTP_URL_MAX_LENGTH;

export class SessionRecordingUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionRecordingUrlError';
  }
}

export function normalizeSessionRecordingUrl(value: unknown): string | null {
  try {
    return normalizeOptionalHttpUrl(value, {
      label: 'Recording URL',
      maxLength: MAX_SESSION_RECORDING_URL_LENGTH,
    });
  } catch (error) {
    if (error instanceof HttpUrlValidationError) {
      throw new SessionRecordingUrlError(error.message);
    }
    throw error;
  }
}
