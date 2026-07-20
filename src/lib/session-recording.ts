/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export const MAX_SESSION_RECORDING_URL_LENGTH = 2048;

export class SessionRecordingUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionRecordingUrlError';
  }
}

export function normalizeSessionRecordingUrl(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new SessionRecordingUrlError('Recording URL must be a web address.');
  }

  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_SESSION_RECORDING_URL_LENGTH) {
    throw new SessionRecordingUrlError('Recording URL must be 2,048 characters or fewer.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SessionRecordingUrlError('Recording URL must be a valid HTTP(S) address.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SessionRecordingUrlError('Recording URL must use HTTP or HTTPS.');
  }
  if (parsed.username || parsed.password) {
    throw new SessionRecordingUrlError('Recording URL cannot contain credentials.');
  }

  const normalized = parsed.toString();
  if (normalized.length > MAX_SESSION_RECORDING_URL_LENGTH) {
    throw new SessionRecordingUrlError('Recording URL must be 2,048 characters or fewer.');
  }

  return normalized;
}
