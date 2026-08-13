/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export function toCredentialError(
  err: unknown,
  unknownMessage: string
): { message: string; credentialError: boolean } {
  if (err instanceof Error) {
    const credentialError =
      'credentialError' in err &&
      typeof (err as { credentialError: unknown }).credentialError ===
        'boolean'
        ? (err as { credentialError: boolean }).credentialError
        : false;
    return { message: err.message, credentialError };
  }
  return { message: unknownMessage, credentialError: false };
}
