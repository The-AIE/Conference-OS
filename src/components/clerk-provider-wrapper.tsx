'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { ReactNode } from 'react';
import Link from 'next/link';
// Safe to import statically regardless of config: importing the module
// doesn't validate keys, only mounting <ClerkProvider>/<UserButton> does —
// and both are gated behind isClerkConfigured below.
import { ClerkProvider, useUser } from '@clerk/nextjs';
import { AccountUserButton } from '@/components/account-user-button';

// NEXT_PUBLIC_* vars are inlined at build time into both the server and
// client bundles, so this must NOT gate on `typeof window` — doing so made
// the server-rendered/prerendered output always skip <ClerkProvider>, even
// with real keys configured, which crashed any page using Clerk hooks
// during static generation.
const isClerkConfigured = Boolean(
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY &&
    !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.includes('placeholder')
);

export function ClerkProviderWrapper({
  children,
  nonce,
}: {
  children: ReactNode;
  /**
   * Per-request CSP nonce from middleware (`x-nonce`). Forwarded to
   * ClerkProvider so clerk-js gets `nonce="…"` under script-src
   * 'strict-dynamic' (#1166). Omit or leave undefined when absent
   * (static generation, tests, local without middleware) — never pass "".
   */
  nonce?: string;
}) {
  if (!isClerkConfigured) {
    return <>{children}</>;
  }

  // Only forward a real nonce. Empty string would emit nonce="" which is
  // useless under strict-dynamic and is a hard no-op requirement (#1166).
  // When a nonce is present, also pass dynamic so ClerkProvider opts into
  // dynamic rendering and emits the nonce on the clerk-js script tag
  // (CodeRabbit #1168 / @clerk/nextjs 7.6.4). Absent nonce keeps today's
  // behavior exactly (no nonce prop, no dynamic prop).
  const clerkNonce = nonce && nonce.length > 0 ? nonce : undefined;

  return (
    <ClerkProvider
      {...(clerkNonce ? { nonce: clerkNonce, dynamic: true } : {})}
    >
      {children}
    </ClerkProvider>
  );
}

/**
 * Render children only for a loaded signed-in Clerk session. Unconfigured
 * identity, loading, and signed-out visitors get nothing. useUser stays
 * inside this allowlisted module so public pages can hide a link without
 * importing @clerk/nextjs themselves.
 */
export function SignedInOnly({ children }: { children: ReactNode }) {
  if (!isClerkConfigured) {
    return null;
  }
  return <SignedInGate>{children}</SignedInGate>;
}

function SignedInGate({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn } = useUser();
  if (!isLoaded || !isSignedIn) {
    return null;
  }
  return <>{children}</>;
}

/** Role-aware UserButton shared by admin and public event layouts (#307). */
export function ConditionalUserButton({
  signInClassName,
}: {
  /**
   * #1154: styles the signed-out "Sign in" link. When omitted the link is
   * not rendered — admin layouts sit behind auth already and only ever see
   * the signed-in state, so they keep today's UserButton-only behavior.
   */
  signInClassName?: string;
} = {}) {
  if (!isClerkConfigured) {
    return null;
  }

  return <AuthStateButton signInClassName={signInClassName} />;
}

/**
 * Inner component so useUser is only mounted when Clerk is configured
 * (the hook throws outside <ClerkProvider>). This Clerk version does not
 * export <SignedIn>/<SignedOut>, so signed-state branching uses the hook.
 */
function AuthStateButton({ signInClassName }: { signInClassName?: string }) {
  const { isLoaded, isSignedIn } = useUser();

  // Render nothing until the auth state resolves — a Sign-in link that
  // flashes for already-signed-in users reads as a signed-out bug.
  if (!isLoaded) {
    return null;
  }

  if (isSignedIn) {
    return <AccountUserButton />;
  }

  return signInClassName ? (
    <Link href="/sign-in" className={signInClassName}>
      Sign in
    </Link>
  ) : null;
}
