'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { ReactNode } from 'react';
// Safe to import statically regardless of config: importing the module
// doesn't validate keys, only mounting <ClerkProvider>/<UserButton> does —
// and both are gated behind isClerkConfigured below.
import { ClerkProvider } from '@clerk/nextjs';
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

export function ClerkProviderWrapper({ children }: { children: ReactNode }) {
  if (!isClerkConfigured) {
    return <>{children}</>;
  }

  return <ClerkProvider>{children}</ClerkProvider>;
}

/** Role-aware UserButton shared by admin and public event layouts (#307). */
export function ConditionalUserButton() {
  if (!isClerkConfigured) {
    return null;
  }

  return <AccountUserButton />;
}
