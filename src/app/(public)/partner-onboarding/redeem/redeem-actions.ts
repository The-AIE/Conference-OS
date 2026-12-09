"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { isPrismaSerializationConflict, SERIALIZABLE_CONFLICT } from "@/lib/prisma-retry";
import { requirePageActor } from "@/lib/auth";
import {
  redeemPartnerOnboardingInvite,
} from "@/lib/partner-onboarding-server";
import type { PartnerOnboardingErrorCode } from "@/lib/partner-onboarding-core";

export async function completePartnerOnboardingRedeemAction(input: {
  inviteId: string;
  ticketPresented: boolean;
}): Promise<
  | { ok: true; redirectTo: string }
  | { ok: false; code: PartnerOnboardingErrorCode | "ERR_API_006"; message: string; status?: number }
> {
  const user = await requirePageActor("/partner-onboarding/redeem").catch(
    () => null
  );
  if (!user) {
    return {
      ok: false,
      code: "session_missing",
      message: "Sign-in did not complete. Request a new invitation.",
    };
  }

  const result = await redeemPartnerOnboardingInvite({
    inviteId: input.inviteId,
    sessionUserId: user.id,
    sessionEmail: user.email,
    ticketPresented: input.ticketPresented,
    role: user.role,
  }).catch(error => {
    if (isPrismaSerializationConflict(error)) return {
      ok: false as const, code: "ERR_API_006" as const,
      status: SERIALIZABLE_CONFLICT.status, message: SERIALIZABLE_CONFLICT.error,
    };
    throw error;
  });

  if (!result.ok) return result;
  return { ok: true, redirectTo: result.redirectTo };
}
