'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * "Grow your karma" checklist (#1066) — used on the post-registration step
 * and re-surfaced on the attendee profile. Renders whatever ready active
 * rows the server passed; no action types are hardcoded.
 */

import { useState, useTransition, type ReactNode } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Loader2,
  Sparkles,
  Users,
} from 'lucide-react';
import { MeetupLinkCard, type MeetupLinkCardInitial } from '@/components/meetup-link-card';
import type { SignupKarmaActivity } from '@/lib/karma-signup';
import { normalizeKarmaTargetUrl } from '@/lib/karma-url';
// Import from the client-safe constants file, not meetup-member-link.ts,
// which has top-level server-only imports (prisma, @clerk/backend,
// @/lib/auth) that would break this client component's build (#1066 review fix).
import { MEETUP_MEMBER_KARMA_KEY } from '@/lib/meetup-shared';

export type KarmaGrowActionResult =
  | {
      ok: true;
      awarded?: boolean;
      points?: number;
      alreadyAwarded?: boolean;
      targetUrl?: string | null;
      message?: string;
      confirmationPending?: boolean;
    }
  | { ok: false; error: string };

export type KarmaGrowActionsProps = {
  activities: SignupKarmaActivity[];
  initialScore: number;
  /** When set, meetup_member row embeds MeetupLinkCard. */
  meetupInitial?: MeetupLinkCardInitial | null;
  /** Email prefilled for newsletter consent (registration email). */
  email?: string | null;
  onClickOut: (activityKey: string) => Promise<KarmaGrowActionResult>;
  onNewsletterSubscribe: (input: {
    activityKey: string;
    consent: boolean;
    consentText: string;
  }) => Promise<KarmaGrowActionResult>;
  /** Optional footer actions (Skip / Next). */
  footer?: ReactNode;
  className?: string;
  heading?: string;
  subheading?: string;
};

export function KarmaGrowActions({
  activities: initialActivities,
  initialScore,
  meetupInitial,
  email,
  onClickOut,
  onNewsletterSubscribe,
  footer,
  className,
  heading = 'Grow your karma',
  subheading = 'Complete community actions to earn points. Follows award when you open the link — we do not verify follows. Newsletter subscribes need your consent and a successful subscribe.',
}: KarmaGrowActionsProps) {
  const [activities, setActivities] = useState(initialActivities);
  const [score, setScore] = useState(initialScore);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [earnedFromStep, setEarnedFromStep] = useState(0);
  const [consentByKey, setConsentByKey] = useState<Record<string, boolean>>(
    {}
  );
  const [pending, startTransition] = useTransition();

  function markAwarded(activity: SignupKarmaActivity, points: number) {
    if (activity.isOneTime) {
      setActivities((prev) =>
        prev.map((a) =>
          a.key === activity.key ? { ...a, completed: true } : a
        )
      );
    }
    setScore((s) => s + points);
    setEarnedFromStep((earned) => earned + points);
  }

  async function handleClickOut(activity: SignupKarmaActivity) {
    if ((activity.isOneTime && activity.completed) || pendingKey) return;
    setError(null);
    setMessage(null);
    setPendingKey(activity.key);
    try {
      const result = await onClickOut(activity.key);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (result.awarded && result.points) {
        markAwarded(activity, result.points);
        setMessage(`+${result.points} karma — ${activity.label}`);
      } else if (result.alreadyAwarded) {
        if (activity.isOneTime) {
          setActivities((prev) =>
            prev.map((a) =>
              a.key === activity.key ? { ...a, completed: true } : a
            )
          );
        }
        setMessage('Already completed.');
      }
    } finally {
      setPendingKey(null);
    }
  }

  async function handleNewsletter(activity: SignupKarmaActivity) {
    if ((activity.isOneTime && activity.completed) || pendingKey) return;
    const consent = consentByKey[activity.key] === true;
    if (!consent) {
      setError('Check the consent box to subscribe.');
      return;
    }
    const consentText =
      `I agree to subscribe to ${activity.label} and receive email from the ` +
      `list operator. This is optional and separate from event registration.`;

    setError(null);
    setMessage(null);
    setPendingKey(activity.key);
    try {
      const result = await onNewsletterSubscribe({
        activityKey: activity.key,
        consent: true,
        consentText,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (result.awarded && result.points) {
        markAwarded(activity, result.points);
        setMessage(`+${result.points} karma — subscribed to ${activity.label}`);
      } else if (result.alreadyAwarded) {
        if (activity.isOneTime) {
          setActivities((prev) =>
            prev.map((a) =>
              a.key === activity.key ? { ...a, completed: true } : a
            )
          );
        }
        setMessage('Already subscribed / completed.');
      } else {
        setMessage(result.message || 'Subscribed.');
      }
    } finally {
      setPendingKey(null);
    }
  }

  if (activities.length === 0) {
    return null;
  }

  return (
    <section
      aria-labelledby="karma-grow-heading"
      className={
        className ??
        'rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6'
      }
    >
      <div className="flex items-start gap-3">
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-2">
          <Sparkles className="h-5 w-5 text-amber-700" aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <h2
            id="karma-grow-heading"
            className="text-lg font-semibold text-gray-900 sm:text-xl"
          >
            {heading}
          </h2>
          <p className="mt-1 text-sm text-gray-600">{subheading}</p>
          <p className="mt-3 text-2xl font-bold tabular-nums text-gray-900">
            {score}
            <span className="ml-2 text-sm font-medium text-gray-500">
              total karma
            </span>
            {earnedFromStep > 0 ? (
              <span className="ml-2 text-sm font-medium text-emerald-700">
                (+{earnedFromStep} earned this visit)
              </span>
            ) : null}
          </p>
        </div>
      </div>

      {error ? (
        <p
          className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
          role="alert"
        >
          {error}
        </p>
      ) : null}
      {message ? (
        <p className="mt-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          {message}
        </p>
      ) : null}

      <ul className="mt-6 space-y-4">
        {activities.map((activity) => {
          const busy = pendingKey === activity.key || pending;
          const isMeetup = activity.key === MEETUP_MEMBER_KARMA_KEY;
          const isNewsletter =
            activity.fulfillment === 'IN_APP' &&
            (activity.providerKey ?? '').toLowerCase() === 'beehiiv';
          const isClickOut = activity.fulfillment === 'CLICK_OUT';
          const locked = activity.isOneTime && activity.completed;
          const clickTarget = isClickOut
            ? normalizeKarmaTargetUrl(activity.targetUrl)
            : null;

          return (
            <li
              key={activity.id}
              className={
                locked
                  ? 'rounded-lg border border-emerald-200 bg-emerald-50/40 p-4'
                  : 'rounded-lg border border-gray-200 bg-gray-50/50 p-4'
              }
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {locked ? (
                      <CheckCircle2
                        className="h-5 w-5 shrink-0 text-emerald-600"
                        aria-hidden
                      />
                    ) : (
                      <span
                        className="inline-block h-5 w-5 shrink-0 rounded-full border-2 border-gray-300"
                        aria-hidden
                      />
                    )}
                    <h3 className="font-semibold text-gray-900">
                      {activity.label}
                    </h3>
                    <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-semibold tabular-nums text-amber-900">
                      +{activity.points} karma
                    </span>
                    {locked ? (
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">
                        Done
                      </span>
                    ) : null}
                  </div>
                  {(activity.eventDescription || activity.description) && (
                    <p className="mt-1 text-sm text-gray-600">
                      {activity.eventDescription || activity.description}
                    </p>
                  )}
                  {activity.incentiveCopy ? (
                    <p className="mt-2 text-sm font-medium text-nebula-800">
                      {activity.incentiveCopy}
                    </p>
                  ) : null}

                  {isNewsletter && !locked ? (
                    <label className="mt-3 flex items-start gap-2 text-sm text-gray-700">
                      <input
                        type="checkbox"
                        className="mt-1 h-4 w-4 rounded border-gray-300 text-nebula-600 focus:ring-nebula-500"
                        checked={consentByKey[activity.key] === true}
                        onChange={(e) =>
                          setConsentByKey((prev) => ({
                            ...prev,
                            [activity.key]: e.target.checked,
                          }))
                        }
                      />
                      <span>
                        I agree to subscribe to <strong>{activity.label}</strong>
                        {email ? (
                          <>
                            {' '}
                            as <strong>{email}</strong>
                          </>
                        ) : null}
                        . Unchecked by default. This is optional and separate
                        from event registration. The list operator will send
                        email; you can unsubscribe anytime.
                      </span>
                    </label>
                  ) : null}

                  {isMeetup && meetupInitial && !locked ? (
                    <div className="mt-3">
                      <MeetupLinkCard initial={meetupInitial} />
                      <p className="mt-2 text-xs text-gray-500">
                        After linking, Meetup membership karma is awarded
                        automatically when membership is confirmed.
                      </p>
                    </div>
                  ) : null}
                </div>

                <div className="shrink-0 sm:pt-0.5">
                  {locked ? null : isClickOut && clickTarget ? (
                    <a
                      href={clickTarget}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-disabled={busy}
                      onClick={(event) => {
                        if (busy) {
                          event.preventDefault();
                          return;
                        }
                        // The anchor opens during the trusted user gesture;
                        // the award request continues independently.
                        startTransition(() => {
                          void handleClickOut(activity);
                        });
                      }}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-nebula-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-nebula-600 disabled:opacity-50 sm:w-auto"
                    >
                      {busy ? (
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                      ) : (
                        <ExternalLink className="h-4 w-4" aria-hidden />
                      )}
                      Open &amp; earn
                    </a>
                  ) : isClickOut ? (
                    <span className="text-xs text-gray-500">
                      Link unavailable
                    </span>
                  ) : isNewsletter ? (
                    <button
                      type="button"
                      disabled={busy || consentByKey[activity.key] !== true}
                      onClick={() =>
                        startTransition(() => {
                          void handleNewsletter(activity);
                        })
                      }
                      className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-nebula-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-nebula-600 disabled:opacity-50 sm:w-auto"
                    >
                      {busy ? (
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                      ) : null}
                      Subscribe &amp; earn
                    </button>
                  ) : isMeetup ? (
                    <span className="inline-flex items-center gap-1 text-xs text-gray-500">
                      <Users className="h-3.5 w-3.5" aria-hidden />
                      Use the form
                    </span>
                  ) : null}
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      {footer ? <div className="mt-6 border-t border-gray-100 pt-4">{footer}</div> : null}
    </section>
  );
}
