'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { getCurrentUser, requireAuthOrDemoEventSponsor } from '@/lib/auth';
import { exportSponsorLeads } from '@/lib/sponsor-lead-export';

const unavailable = { success: false, error: 'Lead export unavailable. Check your access and try again.' } as const;

export async function exportSponsorLeadsAction(eventSponsorId: string) {
  if (typeof eventSponsorId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(eventSponsorId)) return unavailable;
  try {
    const access = await requireAuthOrDemoEventSponsor(eventSponsorId, '/sponsor/' + eventSponsorId);
    if (access.mode !== 'user' || access.readOnly) return unavailable;
    const user = await getCurrentUser();
    if (!user || user.id !== access.userId) return unavailable;
    const file = await exportSponsorLeads(eventSponsorId, user);
    return file ? { success: true as const, ...file } : unavailable;
  } catch {
    // Database and encryption failures may mention contact data.
    return unavailable;
  }
}
