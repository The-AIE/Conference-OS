'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * Full Clerk <UserProfile /> embedded on the profile home (#747).
 * Path routing + optional catch-all under /profile so Account, Security,
 * connected/social accounts, email/phone, and sessions render inline —
 * not in the UserButton modal popup.
 */

import { UserProfile } from '@clerk/nextjs';

const PROFILE_PATH = '/profile';

export function ClerkAccountSection() {
  return (
    <section
      aria-labelledby="clerk-account-heading"
      className="mt-10"
      data-testid="clerk-account-section"
    >
      <h2
        id="clerk-account-heading"
        className="text-sm font-semibold uppercase tracking-wide text-gray-900"
      >
        Manage account
      </h2>
      <p className="mt-1 text-sm text-gray-600">
        Update your sign-in profile, security and MFA, connected social
        accounts, email and phone, and active sessions. ConferenceOS event
        details (workplace, bio, public socials) are below.
      </p>
      <div className="mt-4 flex w-full justify-center overflow-x-auto rounded-lg border border-gray-200 bg-white">
        <UserProfile
          path={PROFILE_PATH}
          routing="path"
          appearance={{
            variables: {
              colorPrimary: '#0055FF',
            },
            elements: {
              rootBox: 'w-full',
              cardBox: 'w-full max-w-none shadow-none border-0',
              scrollBox: 'rounded-none',
            },
          }}
        />
      </div>
    </section>
  );
}
