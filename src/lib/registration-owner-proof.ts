/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import { cookies } from 'next/headers';
import { confirmationCapabilityCookieName, confirmationTokenProvesRegistration } from '@/lib/confirmation-token';

/** Validate the confirmation capability for this exact registration and event. */
export async function readAnonymousOwnerProof(
  eventSlug: string,
  registrationId: string,
  confirmationToken?: string | null,
  transferCount: number | null = 0
): Promise<boolean> {
  if (
    confirmationTokenProvesRegistration(
      confirmationToken,
      eventSlug,
      registrationId,
      Date.now(),
      process.env,
      transferCount
    )
  ) {
    return true;
  }
  try {
    const store = await cookies();
    const raw = store.get(
      confirmationCapabilityCookieName(registrationId)
    )?.value;
    return confirmationTokenProvesRegistration(
      raw,
      eventSlug,
      registrationId,
      Date.now(),
      process.env,
      transferCount
    );
  } catch {
    // Fail closed when request cookies cannot be read.
    return false;
  }
}
