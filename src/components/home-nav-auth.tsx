'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * HomeNavAuth: the auth-dependent slice of the homepage nav, split into its
 * own client component so the rest of HomeNav (and the ISR-cached homepage
 * around it) can stay server-rendered.
 *
 * Signed out: "Log In" + "Sign Up" links, same as before.
 * Signed in: Clerk's <UserButton /> — an avatar that opens a profile menu
 * with account management and Sign Out built in, so "logged in" state is
 * visible at a glance and logging out doesn't need a separate link.
 */

import Link from 'next/link';
import { useUser, UserButton } from '@clerk/nextjs';
import { UserRound } from 'lucide-react';

// NEXT_PUBLIC_* vars are inlined at build time into both the server and
// client bundles — must NOT gate on `typeof window` (see
// clerk-provider-wrapper.tsx for why). Only render Clerk-dependent UI when
// real keys are configured; otherwise fall back to the plain links.
const isClerkConfigured = Boolean(
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY &&
    !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.includes('placeholder')
);

const linkClass =
  'inline-flex min-h-11 items-center text-sm font-medium text-white/70 transition-colors duration-150 hover:text-white';
const pillClass =
  'inline-flex min-h-11 items-center rounded-full border border-white/20 px-4 py-2 text-sm font-semibold text-white transition-colors duration-150 hover:bg-white/10';

const mobileLinkClass =
  'flex min-h-11 w-full items-center rounded-lg px-3 text-sm font-medium text-white/80 transition-colors hover:bg-white/10 hover:text-white';
const mobilePillClass =
  'flex min-h-11 w-full items-center justify-center rounded-full border border-white/20 px-4 text-sm font-semibold text-white transition-colors hover:bg-white/10';

interface HomeNavAuthProps {
  variant?: 'desktop' | 'mobile';
}

function SignedOutLinks({ variant = 'desktop' }: HomeNavAuthProps) {
  const loginClass = variant === 'mobile' ? mobileLinkClass : linkClass;
  const signupClass = variant === 'mobile' ? mobilePillClass : pillClass;

  return (
    <>
      <Link href="/sign-in" className={loginClass}>
        Log In
      </Link>
      <Link href="/sign-up" className={signupClass}>
        Sign Up
      </Link>
    </>
  );
}

// Only ever rendered when isClerkConfigured is true, so useUser() always
// has a <ClerkProvider> ancestor — see ClerkProviderWrapper.
function ClerkAuthSlot({ variant = 'desktop' }: HomeNavAuthProps) {
  const { isLoaded, isSignedIn } = useUser();

  // Not loaded yet (first client render before Clerk hydrates): render
  // nothing rather than guessing, to avoid a signed-in/signed-out flash.
  if (!isLoaded) return null;

  if (!isSignedIn) return <SignedOutLinks variant={variant} />;

  return (
    <UserButton>
      <UserButton.MenuItems>
        <UserButton.Link
          label="My Profile"
          href="/profile"
          labelIcon={<UserRound className="h-4 w-4" />}
        />
      </UserButton.MenuItems>
    </UserButton>
  );
}

export function HomeNavAuth({ variant = 'desktop' }: HomeNavAuthProps) {
  if (!isClerkConfigured) return <SignedOutLinks variant={variant} />;
  return <ClerkAuthSlot variant={variant} />;
}
