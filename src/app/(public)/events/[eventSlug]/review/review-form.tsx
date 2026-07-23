'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Rating } from '@/components/rating';
import { submitEventReview } from './actions';

type Props = {
  eventSlug: string;
  eventName: string;
  reviewIcon: string | null;
  isSignedIn: boolean;
  signInUrl: string;
  existing: {
    rating: number;
    npsScore: number | null;
    comment: string | null;
    attendeeName: string | null;
  } | null;
};

export function ConferenceReviewForm({
  eventSlug,
  eventName,
  reviewIcon,
  isSignedIn,
  signInUrl,
  existing,
}: Props) {
  const router = useRouter();
  const [rating, setRating] = useState(existing?.rating ?? 0);
  const [npsScore, setNpsScore] = useState<number | null>(
    existing?.npsScore ?? null
  );
  const [comment, setComment] = useState(existing?.comment ?? '');
  const [attendeeName, setAttendeeName] = useState(
    existing?.attendeeName ?? ''
  );
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!isSignedIn) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-center">
        <p className="text-sm text-amber-900">
          Sign in to leave a review for {eventName}.
        </p>
        <Link
          href={signInUrl}
          className="mt-4 inline-flex min-h-11 items-center justify-center rounded-full bg-nebula-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-nebula-700"
        >
          Sign in to review
        </Link>
      </div>
    );
  }

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (rating < 1 || rating > 5) {
      setError('Please choose an overall rating from 1 to 5.');
      return;
    }

    startTransition(async () => {
      const result = await submitEventReview(eventSlug, {
        rating,
        npsScore,
        comment: comment.trim() || null,
        attendeeName: attendeeName.trim() || null,
      });

      if (!result.success) {
        setError(result.error);
        if (result.needsSignIn) {
          router.push(signInUrl);
        }
        return;
      }

      setSuccess(
        result.action === 'update'
          ? 'Your review was updated and will reappear after moderation.'
          : 'Thanks! Your review was submitted and is pending moderation.'
      );
      router.refresh();
    });
  }

  return (
    <form onSubmit={onSubmit} className="space-y-6">
      {existing ? (
        <p className="rounded-lg border border-nebula-100 bg-nebula-50 px-4 py-3 text-sm text-nebula-900">
          You already left a review. Submitting again will update it and send
          it back to moderation.
        </p>
      ) : null}

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold text-gray-900">
          Overall rating <span className="text-red-600">*</span>
        </legend>
        <Rating
          value={rating || null}
          icon={reviewIcon}
          interactive
          onChange={setRating}
          disabled={pending}
          sizeClassName="h-8 w-8"
        />
        <p className="text-xs text-gray-500">Tap 1–5 icons to rate the conference.</p>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold text-gray-900">
          How likely are you to recommend this conference?
        </legend>
        <p className="text-xs text-gray-500">Optional · 0 = not at all · 10 = extremely likely</p>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="NPS score 0 to 10">
          {Array.from({ length: 11 }, (_, n) => (
            <button
              key={n}
              type="button"
              disabled={pending}
              aria-pressed={npsScore === n}
              onClick={() => setNpsScore(n)}
              className={`min-h-10 min-w-10 rounded-md border text-sm font-medium transition-colors ${
                npsScore === n
                  ? 'border-nebula-600 bg-nebula-600 text-white'
                  : 'border-gray-200 bg-white text-gray-700 hover:border-nebula-300'
              }`}
            >
              {n}
            </button>
          ))}
        </div>
        {npsScore != null ? (
          <button
            type="button"
            className="text-xs text-nebula-600 hover:underline"
            onClick={() => setNpsScore(null)}
            disabled={pending}
          >
            Clear recommendation score
          </button>
        ) : null}
      </fieldset>

      <div className="space-y-2">
        <label htmlFor="review-comment" className="text-sm font-semibold text-gray-900">
          Comment
        </label>
        <textarea
          id="review-comment"
          name="comment"
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          disabled={pending}
          rows={4}
          maxLength={2000}
          placeholder="What stood out? What could be better?"
          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-nebula-500 focus:outline-none focus:ring-1 focus:ring-nebula-500"
        />
      </div>

      <div className="space-y-2">
        <label htmlFor="review-name" className="text-sm font-semibold text-gray-900">
          Display name
        </label>
        <input
          id="review-name"
          name="attendeeName"
          type="text"
          autoComplete="name"
          value={attendeeName}
          onChange={(e) => setAttendeeName(e.target.value)}
          disabled={pending}
          maxLength={120}
          placeholder="How should we credit you? (optional)"
          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-nebula-500 focus:outline-none focus:ring-1 focus:ring-nebula-500"
        />
      </div>

      {error ? (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">
          {error}
        </p>
      ) : null}
      {success ? (
        <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900" role="status">
          {success}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={pending}
          className="inline-flex min-h-11 items-center justify-center rounded-full bg-nebula-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-nebula-700 disabled:opacity-60"
        >
          {pending
            ? 'Submitting…'
            : existing
              ? 'Update review'
              : 'Submit review'}
        </button>
        <Link
          href={`/events/${eventSlug}`}
          className="text-sm font-medium text-gray-600 hover:text-gray-900"
        >
          Back to event
        </Link>
      </div>
    </form>
  );
}
