'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  KarmaGrowActions,
  type KarmaGrowActionResult,
} from '@/components/karma-grow-actions';
import type { MeetupLinkCardInitial } from '@/components/meetup-link-card';
import type { SignupKarmaActivity } from '@/lib/karma-signup';
import {
  awardFollowClickAction,
  subscribeNewsletterKarmaAction,
} from '@/app/(public)/events/[eventSlug]/register/karma/actions';

/**
 * Re-reachable grow-karma checklist on /profile (#1066).
 * Uses the same server actions as the registration step.
 */
export function ProfileKarmaGrow({
  activities,
  initialScore,
  meetupInitial,
  email,
}: {
  activities: SignupKarmaActivity[];
  initialScore: number;
  meetupInitial: MeetupLinkCardInitial | null;
  email: string | null;
}) {
  if (activities.length === 0) return null;

  async function onClickOut(activityKey: string): Promise<KarmaGrowActionResult> {
    return awardFollowClickAction(activityKey, null);
  }

  async function onNewsletterSubscribe(input: {
    activityKey: string;
    consent: boolean;
    consentText: string;
  }): Promise<KarmaGrowActionResult> {
    return subscribeNewsletterKarmaAction(input);
  }

  return (
    <div className="mt-8">
      <KarmaGrowActions
        activities={activities}
        initialScore={initialScore}
        meetupInitial={meetupInitial}
        email={email}
        onClickOut={onClickOut}
        onNewsletterSubscribe={onNewsletterSubscribe}
        heading="Community actions"
        subheading="Finish optional follows and newsletter subscribes anytime. Skip is always fine — points award once per action."
      />
    </div>
  );
}
