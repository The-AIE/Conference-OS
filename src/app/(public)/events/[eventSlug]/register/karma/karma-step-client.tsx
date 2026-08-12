'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  KarmaGrowActions,
  type KarmaGrowActionResult,
} from '@/components/karma-grow-actions';
import type { MeetupLinkCardInitial } from '@/components/meetup-link-card';
import type { SignupKarmaActivity } from '@/lib/karma-signup';
import {
  awardFollowClickAction,
  subscribeNewsletterKarmaAction,
} from './actions';

export function KarmaGrowStepClient({
  activities,
  initialScore,
  meetupInitial,
  email,
  eventId,
  eventSlug,
  continueHref,
  profileHref,
}: {
  activities: SignupKarmaActivity[];
  initialScore: number;
  meetupInitial: MeetupLinkCardInitial | null;
  email: string | null;
  eventId: string;
  eventSlug: string;
  continueHref: string;
  profileHref: string;
}) {
  const router = useRouter();

  async function onClickOut(activityKey: string): Promise<KarmaGrowActionResult> {
    return awardFollowClickAction(activityKey, { eventId, eventSlug });
  }

  async function onNewsletterSubscribe(input: {
    activityKey: string;
    consent: boolean;
    consentText: string;
  }): Promise<KarmaGrowActionResult> {
    return subscribeNewsletterKarmaAction({
      ...input,
      eventId,
      eventSlug,
    });
  }

  return (
    <KarmaGrowActions
      activities={activities}
      initialScore={initialScore}
      meetupInitial={meetupInitial}
      email={email}
      onClickOut={onClickOut}
      onNewsletterSubscribe={onNewsletterSubscribe}
      footer={
        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
          <Link
            href={continueHref}
            className="inline-flex items-center justify-center rounded-full border border-gray-300 px-5 py-2.5 text-sm font-semibold text-gray-800 hover:bg-gray-50"
          >
            Skip for now
          </Link>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Link
              href={profileHref}
              className="inline-flex items-center justify-center rounded-full border border-gray-300 px-5 py-2.5 text-sm font-semibold text-gray-800 hover:bg-gray-50"
            >
              Open profile later
            </Link>
            <button
              type="button"
              onClick={() => router.push(continueHref)}
              className="inline-flex items-center justify-center rounded-full bg-nebula-500 px-5 py-2.5 text-sm font-semibold text-white hover:bg-nebula-600"
            >
              Next
            </button>
          </div>
        </div>
      }
    />
  );
}
