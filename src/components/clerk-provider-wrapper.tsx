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
   * Forward the middleware's per-request x-nonce to ClerkProvider so clerk-js satisfies script-src
   * strict-dynamic. Omit absent nonces during static generation, tests, or requests without
   * middleware; never pass an empty string.
   */
  nonce?: string;
}) {
  if (!isClerkConfigured) {
    return <>{children}</>;
  }

  // Pass dynamic with a nonempty nonce so Clerk emits it on the script tag under strict-dynamic. When
  // no nonce exists, omit both properties to preserve normal rendering.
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

/** Share the role-aware account button between admin and public event layouts. */
export function ConditionalUserButton({
  signInClassName,
}: {
  /**
   * Style the optional signed-out Sign in link. Omitting this prop keeps protected admin layouts
   * limited to their account button.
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
