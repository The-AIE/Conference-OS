/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

import {
  getCurrentSubject,
  isIdentityProviderConfigured,
} from '@/lib/auth';
import { prisma } from '@/lib/db';
import { registrationGrantsWorkshopAccess } from '@/lib/workshop-access';

/**
 * Server-side check: current Clerk viewer holds a non-cancelled registration
 * for the given event. Fail-closed when Clerk is misconfigured or the viewer
 * is logged out.
 */
export async function viewerHoldsEventTicket(eventId: string): Promise<boolean> {
  if (!isIdentityProviderConfigured()) return false;

  let userId: string | null;
  try {
    userId = await getCurrentSubject();
  } catch {
    // Identity-unknown is not a confirmed viewer — fail closed (no ticket).
    return false;
  }
  if (!userId) return false;

  const registration = await prisma.registration.findFirst({
    where: {
      eventId,
      clerkUserId: userId,
      status: { not: 'CANCELLED' },
    },
    select: { status: true },
  });

  return registrationGrantsWorkshopAccess(userId, registration?.status ?? null);
}
