'use client';

import { ReactNode } from 'react';

const isClerkConfigured =
  typeof window !== 'undefined' &&
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY &&
  !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.includes('placeholder');

export function ClerkProviderWrapper({ children }: { children: ReactNode }) {
  if (!isClerkConfigured) {
    return <>{children}</>;
  }

  // Dynamic import only when configured
  const { ClerkProvider } = require('@clerk/nextjs');
  return <ClerkProvider>{children}</ClerkProvider>;
}

export function ConditionalUserButton() {
  if (!isClerkConfigured) {
    return null;
  }

  const { UserButton } = require('@clerk/nextjs');
  return <UserButton />;
}
