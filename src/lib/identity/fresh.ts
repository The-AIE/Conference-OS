/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import { getIdentityProvider } from '@/lib/identity/provider';
import type { IdentityResolution } from '@/lib/identity/types';

/** Optional providers without a fresh profile capability fail closed. */
export async function resolveFreshCurrentIdentity(): Promise<IdentityResolution> {
  const provider = getIdentityProvider();
  if (!provider.isConfigured()) return { status: 'unconfigured' };
  if (!provider.resolveFreshActor) return { status: 'transient_error' };
  return provider.resolveFreshActor();
}
