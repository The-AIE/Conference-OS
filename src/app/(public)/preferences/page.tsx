/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { getCurrentUser } from '@/lib/auth';
import {
  getPreferenceMatrix,
  isValidCommEmail,
  normalizeCommEmail,
  verifyPreferenceToken,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';
import { prisma } from '@/lib/db';
import { isWebPushConfigured } from '@/lib/web-push';
import { PreferencesClient } from './preferences-client';

export const metadata = {
  title: 'Messaging preferences',
  robots: { index: false, follow: false },
};

interface PageProps {
  searchParams: Promise<{ token?: string; email?: string }>;
}

export default async function PreferencesPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const token = typeof params.token === 'string' ? params.token.trim() : '';
  const tokenPayload = token ? verifyPreferenceToken(token) : null;

  const user = await getCurrentUser();
  const signedInEmail =
    user?.email && isValidCommEmail(user.email)
      ? normalizeCommEmail(user.email)
      : null;

  // Prefer token (unsubscribe link) when present and valid; else signed-in email.
  const email = tokenPayload?.email ?? signedInEmail;
  const accessMode: 'signed-in' | 'token' | null = tokenPayload
    ? 'token'
    : signedInEmail
      ? 'signed-in'
      : null;

  if (!email || !accessMode) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16">
        <h1 className="text-2xl font-bold text-white">Messaging preferences</h1>
        <p className="mt-4 text-white/70">
          Open the preferences link from an email we sent you, or{' '}
          <Link
            href="/sign-in"
            className="text-rocket-400 underline-offset-2 hover:underline"
          >
            sign in
          </Link>{' '}
          to manage opt-ins for your account email.
        </p>
      </div>
    );
  }

  const db = prisma as unknown as CommPreferenceDb;
  const matrix = await getPreferenceMatrix(email, db);
  const cells = matrix?.cells ?? [];

  return (
    <div className="mx-auto max-w-3xl px-4 py-12">
      <header className="mb-8">
        <h1 className="text-3xl font-bold text-white">Messaging preferences</h1>
        <p className="mt-2 max-w-2xl text-white/65">
          Choose which email, SMS, and web push messages you want from
          ConferenceOS organizers. Transactional service messages stay on so we
          can deliver receipts, security notices, and ticket logistics
          (CAN-SPAM). Install the app (Add to Home Screen) for the best push
          experience — especially on iPhone.
        </p>
      </header>

      <PreferencesClient
        email={email}
        token={tokenPayload ? token : null}
        phone={matrix?.phone ?? null}
        cells={cells}
        accessMode={accessMode}
        vapidConfigured={isWebPushConfigured()}
      />
    </div>
  );
}
