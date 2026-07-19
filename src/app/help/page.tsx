/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { redirect } from 'next/navigation';
import { auth, clerkClient } from '@clerk/nextjs/server';

/**
 * /help — smart role-based redirect.
 *
 * Admins  → /organizer/docs  (the existing rich admin docs page)
 * Speaker → /speaker/help
 * Sponsor → /sponsor/help
 * Reviewer→ /reviewer/help
 * Promoter→ /promoter/help
 * Attendee / signed-out → /dashboard/help  (general attendee guide)
 */
export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Help — ConferenceOS',
  robots: { index: false, follow: false },
};

export default async function HelpRouter() {
  const { userId } = await auth();

  if (userId) {
    const client = await clerkClient();
    const user = await client.users.getUser(userId);
    const role = (user.publicMetadata?.role as string | undefined) ?? 'attendee';

    switch (role) {
      case 'admin':
        redirect('/organizer/docs');
      case 'speaker':
        redirect('/speaker/help');
      case 'sponsor':
        redirect('/sponsor/help');
      case 'reviewer':
        redirect('/reviewer/help');
      case 'promoter':
        redirect('/promoter/help');
      default:
        redirect('/dashboard/help');
    }
  }

  // Signed-out users get the general attendee guide
  redirect('/dashboard/help');
}
