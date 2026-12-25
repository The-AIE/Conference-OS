'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { requirePageActor } from '@/lib/auth';
import { portalMemberships } from '@/lib/portal-memberships';

// The id is a stale-session check only. Always derive authority server-side.
export async function readAccountPortalsAction(expectedAccountId: string) {
  const actor = await requirePageActor('/profile').catch(() => null);
  return actor && actor.id === expectedAccountId ? portalMemberships(actor) : [];
}
