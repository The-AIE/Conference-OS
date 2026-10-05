/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { GoogleAdsApiError } from './google/client';
import { LinkedInApiError } from './linkedin/client';

export function toCredentialError(
  err: unknown,
  unknownMessage: string
): { message: string; credentialError: boolean } {
  if (err instanceof GoogleAdsApiError || err instanceof LinkedInApiError) {
    return { message: err.message, credentialError: err.credentialError };
  }
  if (err instanceof Error) {
    return { message: err.message, credentialError: false };
  }
  return { message: unknownMessage, credentialError: false };
}
