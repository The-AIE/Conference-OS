/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
