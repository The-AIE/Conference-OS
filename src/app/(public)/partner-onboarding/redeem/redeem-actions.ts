"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { getCurrentUser } from "@/lib/auth";
import {
  redeemPartnerOnboardingInvite,
} from "@/lib/partner-onboarding-server";
import type { PartnerOnboardingErrorCode } from "@/lib/partner-onboarding-core";

export async function completePartnerOnboardingRedeemAction(input: {
  inviteId: string;
  ticketPresented: boolean;
}): Promise<
  | { ok: true; redirectTo: string }
  | { ok: false; code: PartnerOnboardingErrorCode; message: string }
> {
  const user = await getCurrentUser();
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
  });

  if (!result.ok) return result;
  return { ok: true, redirectTo: result.redirectTo };
}
