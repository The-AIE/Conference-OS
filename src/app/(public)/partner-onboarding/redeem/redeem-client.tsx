"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useUser } from "@clerk/nextjs";
import { useSignIn, useSignUp } from "@clerk/nextjs/legacy";
import {
  clerkKindFromQuery,
  partnerOnboardingMessage,
} from "@/lib/partner-onboarding-core";
import { completePartnerOnboardingRedeemAction } from "./redeem-actions";

/**
 * Consumes Clerk's `__clerk_ticket` (invitation or sign-in token),
 * establishes a session, then redirects to the wizard WITHOUT the ticket
 * (M5). The ticket is never sent to our server after Clerk accepts it.
 */
export default function PartnerOnboardingRedeemClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const inviteId = searchParams.get("invite") ?? "";
  const kind = clerkKindFromQuery(searchParams.get("kind"));
  const ticket = searchParams.get("__clerk_ticket");
  const { isSignedIn, isLoaded: userLoaded } = useUser();
  const { isLoaded: signUpLoaded, signUp, setActive: setSignUpActive } = useSignUp();
  const { isLoaded: signInLoaded, signIn, setActive: setSignInActive } = useSignIn();
  const [error, setError] = useState<string | null>(null);
  const missingInvite = !inviteId;
  const started = useRef(false);
  const ticketRef = useRef(ticket);

  useEffect(() => {
    if (started.current) return;
    if (!userLoaded || !signUpLoaded || !signInLoaded || !signUp || !signIn) return;
    if (!inviteId) return;

    const finish = async (ticketPresented: boolean) => {
      const result = await completePartnerOnboardingRedeemAction({
        inviteId,
        ticketPresented,
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      router.replace(result.redirectTo);
    };

    started.current = true;

    void (async () => {
      try {
        const presentedTicket = ticketRef.current;

        if (isSignedIn && !presentedTicket) {
          await finish(false);
          return;
        }

        if (!presentedTicket) {
          setError(partnerOnboardingMessage("invite_not_found"));
          return;
        }

        if (kind === "SIGN_IN_TOKEN") {
          const attempt = await signIn.create({
            strategy: "ticket",
            ticket: presentedTicket,
          });
          if (attempt.status === "complete" && attempt.createdSessionId) {
            await setSignInActive({ session: attempt.createdSessionId });
            await finish(false);
            return;
          }
        } else {
          const attempt = await signUp.create({
            strategy: "ticket",
            ticket: presentedTicket,
          });
          if (attempt.status === "complete" && attempt.createdSessionId) {
            await setSignUpActive({ session: attempt.createdSessionId });
            await finish(false);
            return;
          }
        }

        setError(partnerOnboardingMessage("session_missing"));
      } catch {
        if (isSignedIn) {
          await finish(Boolean(ticketRef.current));
          return;
        }
        setError(partnerOnboardingMessage("invite_replayed"));
      }
    })();
  }, [
    inviteId,
    isSignedIn,
    kind,
    signIn,
    signInLoaded,
    signUp,
    signUpLoaded,
    setSignInActive,
    setSignUpActive,
    userLoaded,
    router,
  ]);

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
      <p className="text-xs font-semibold uppercase tracking-widest text-[#0055FF]">
        Partner invitation
      </p>
      <h1 className="mt-2 text-2xl font-bold text-gray-900">Signing you in</h1>
      {error || missingInvite ? (
        <div className="mt-4 space-y-3">
          <p className="text-sm text-red-700" role="alert">
            {error ?? partnerOnboardingMessage("invite_not_found")}
          </p>
          <p className="text-sm text-gray-600">
            Ask the organizer to send a new invitation if you still need access.
          </p>
        </div>
      ) : (
        <p className="mt-4 text-sm text-gray-600">
          One moment while we confirm this invitation and open your onboarding
          steps.
        </p>
      )}
    </div>
  );
}
