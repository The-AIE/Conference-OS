'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { CfpEditNotice } from '@/components/cfp-edit-notice';
import type { CfpEditSignal } from '@/lib/cfp-edit-signal';
import { captureClientError } from "@/lib/client-errors";
import { useState } from 'react';
import { ChevronLeft, Save } from 'lucide-react';
import { scoreCfpSubmission } from '@/app/(public)/events/[eventSlug]/cfp/actions';
import Link from 'next/link';
import { useResettableState, useSyncedState } from '@/lib/hooks/use-synced-state';

export interface CfpReviewScore {
  id: string;
  relevance: number;
  clarity: number;
  speakerCred: number;
  overall: number;
  notes?: string;
}

export interface CfpSubmissionForReview {
  id: string;
  talkTitle: string;
  talkAbstract: string;
  talkFormat: string;
  talkLevel: string;
  trackPreference?: string | null;
  createdAt: string;
  speakerEdit?: (CfpEditSignal & { timezone: string }) | null;
  /** Current reviewer's scores only (0 or 1 after page filter). */
  scores: CfpReviewScore[];
  /** True when this reviewer has an active COI recusal on the submission. */
  recused?: boolean;
  recusalReason?: string | null;
}

interface ReviewContentProps {
  slug: string;
  eventId: string;
  submissions: CfpSubmissionForReview[];
}

export const DEFAULT_REVIEW_SCORES = {
  relevance: 3,
  clarity: 3,
  speakerCred: 3,
  overall: 3,
} as const;

/** Derive form scores/notes from the current reviewer's saved score, if any. */
export function hydrateReviewForm(
  submission: CfpSubmissionForReview | undefined
): {
  scores: {
    relevance: number;
    clarity: number;
    speakerCred: number;
    overall: number;
  };
  notes: string;
  hasExisting: boolean;
} {
  const existing = submission?.scores[0];
  if (!existing) {
    return {
      scores: { ...DEFAULT_REVIEW_SCORES },
      notes: '',
      hasExisting: false,
    };
  }
  return {
    scores: {
      relevance: existing.relevance,
      clarity: existing.clarity,
      speakerCred: existing.speakerCred,
      overall: existing.overall,
    },
    notes: existing.notes ?? '',
    hasExisting: true,
  };
}

/**
 * The score form for `items[index]`, re-hydrated from that submission's saved
 * score whenever the reviewer moves to another one or the list is replaced.
 * The reset runs during render rather than in an effect, so the previous
 * submission's scores never paint against the next one.
 */
export function useReviewForm(
  items: readonly (CfpSubmissionForReview | undefined)[],
  index: number
) {
  const [form, setForm] = useResettableState(() => {
    const { scores, notes } = hydrateReviewForm(items[index]);
    return { scores, notes };
  }, [items, index]);
  type Scores = typeof form.scores;
  const setScores = (next: Scores | ((prev: Scores) => Scores)) =>
    setForm((prev) => ({
      ...prev,
      scores: typeof next === 'function' ? next(prev.scores) : next,
    }));
  const setNotes = (notes: string) => setForm((prev) => ({ ...prev, notes }));
  return { scores: form.scores, setScores, notes: form.notes, setNotes };
}

export function ReviewQueueContent({ slug, eventId, submissions }: ReviewContentProps) {
  const [localSubmissions, setLocalSubmissions] = useSyncedState(submissions);
  const [currentIndex, setCurrentIndex] = useState(0);
  const { scores, setScores, notes, setNotes } = useReviewForm(localSubmissions, currentIndex);
  const [isSaving, setIsSaving] = useState(false);
  const [reviewStatus, setReviewStatus] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const currentSubmission = localSubmissions[currentIndex];
  const totalSubmissions = localSubmissions.length;
  const reviewedCount = localSubmissions.filter((s) => s.scores.length > 0).length;
  const alreadyReviewed = (currentSubmission?.scores.length ?? 0) > 0;

  const handleScoreChange = (field: string, value: number) => {
    setScores((prev) => ({
      ...prev,
      [field]: value,
    }));
  };

  const goToIndex = (nextIndex: number) => {
    if (nextIndex < 0 || nextIndex >= totalSubmissions) return;
    setCurrentIndex(nextIndex);
    setReviewStatus(null);
  };

  const handleSubmitScore = async () => {
    if (!currentSubmission) return;

    setIsSaving(true);
    setReviewStatus(null);

    try {
      const result = await scoreCfpSubmission(
        currentSubmission.id,
        {
          relevance: scores.relevance,
          clarity: scores.clarity,
          speakerCred: scores.speakerCred,
          overall: scores.overall,
          notes: notes || undefined,
        },
        eventId
      );

      if (result.success) {
        const saved = result.data;
        const nextScore: CfpReviewScore = {
          id: saved?.id ?? currentSubmission.scores[0]?.id ?? `local-${currentSubmission.id}`,
          relevance: scores.relevance,
          clarity: scores.clarity,
          speakerCred: scores.speakerCred,
          overall: scores.overall,
          notes: notes || undefined,
        };

        // Update local "reviewed" state so the counter and re-open hydrate correctly.
        setLocalSubmissions((prev) =>
          prev.map((sub, i) =>
            i === currentIndex ? { ...sub, scores: [nextScore] } : sub
          )
        );

        setReviewStatus({
          type: 'success',
          message: alreadyReviewed
            ? 'Score updated successfully!'
            : 'Score saved successfully!',
        });

        // Move to next submission (useReviewForm re-hydrates its scores).
        if (currentIndex < totalSubmissions - 1) {
          setTimeout(() => {
            setCurrentIndex((idx) => Math.min(idx + 1, totalSubmissions - 1));
            setReviewStatus(null);
          }, 1500);
        } else {
          setReviewStatus({
            type: 'success',
            message: 'You have reviewed all submissions!',
          });
        }
      } else {
        setReviewStatus({
          type: 'error',
          message: result.error || 'Failed to save score',
        });
      }
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: 'Error submitting score:',
        source: "review-content",
        context: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      setReviewStatus({
        type: 'error',
        message: 'An error occurred while saving your score',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleNextSubmission = () => {
    goToIndex(currentIndex + 1);
  };

  const handlePreviousSubmission = () => {
    goToIndex(currentIndex - 1);
  };

  if (totalSubmissions === 0) {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-2">
          <Link
            href={`/organizer/events/${slug}/cfp`}
            className="inline-flex items-center gap-2 px-4 py-2 text-gray-400 hover:text-gray-300 transition-colors"
          >
            <ChevronLeft className="h-4 w-4" />
            Back to Submissions
          </Link>
        </div>

        <div className="rounded-lg border border-gray-700 bg-gray-800 p-12 text-center">
          <p className="text-gray-400">No submissions available for review</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <Link
            href={`/organizer/events/${slug}/cfp`}
            className="inline-flex items-center gap-2 px-4 py-2 text-gray-400 hover:text-gray-300 transition-colors"
          >
            <ChevronLeft className="h-4 w-4" />
            Back to Submissions
          </Link>
          <h1 className="text-3xl font-bold text-white mt-4">
            Blind Review Queue
          </h1>
          <p className="text-gray-400 mt-2" data-testid="review-progress">
            {currentIndex + 1} of {totalSubmissions} | {reviewedCount} reviewed
            {alreadyReviewed ? ' · editing your score' : ''}
          </p>
        </div>
      </div>

      {/* Review Status Alert */}
      {reviewStatus && (
        <div
          role="alert"
          className={`rounded-lg p-4 ${
            reviewStatus.type === 'success'
              ? 'bg-green-900/30 border border-green-700 text-green-200'
              : 'bg-red-900/30 border border-red-700 text-red-200'
          }`}
        >
          {reviewStatus.message}
        </div>
      )}

      {/* Review Card */}
      <div className="rounded-lg border border-gray-700 bg-gray-800 p-8">
        {/* Talk Information */}
        <div className="mb-8 pb-8 border-b border-gray-700">
          <h2 className="text-2xl font-bold text-white mb-4">
            {currentSubmission.talkTitle}
          </h2>
          <CfpEditNotice edit={currentSubmission.speakerEdit} />

          <div className="grid grid-cols-2 gap-4 mb-6 md:grid-cols-4">
            <div>
              <p className="text-sm text-gray-400">Format</p>
              <p className="text-white font-medium">
                {currentSubmission.talkFormat}
              </p>
            </div>
            <div>
              <p className="text-sm text-gray-400">Level</p>
              <p className="text-white font-medium">
                {currentSubmission.talkLevel.replace(/_/g, ' ')}
              </p>
            </div>
            <div>
              <p className="text-sm text-gray-400">Track Preference</p>
              <p className="text-white font-medium">
                {currentSubmission.trackPreference || 'Not specified'}
              </p>
            </div>
            <div>
              <p className="text-sm text-gray-400">Submitted</p>
              <p className="text-white font-medium">
                {new Date(currentSubmission.createdAt).toLocaleDateString()}
              </p>
            </div>
          </div>

          <div>
            <p className="text-sm text-gray-400 mb-2">Abstract</p>
            <p className="text-gray-300 leading-relaxed">
              {currentSubmission.talkAbstract}
            </p>
          </div>
        </div>

        {/* Scoring Section */}
        <div className="space-y-6">
          <h3 className="text-xl font-semibold text-white">Your Evaluation</h3>

          {/* Relevance */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label htmlFor="score-relevance" className="block text-sm font-medium text-gray-300">
                Relevance to Conference
              </label>
              <span className="text-sm font-semibold text-blue-400" data-testid="score-relevance-value">
                {scores.relevance}/5
              </span>
            </div>
            <input
              id="score-relevance"
              aria-describedby="score-relevance-help"
              type="range"
              min="1"
              max="5"
              value={scores.relevance}
              onChange={(e) =>
                handleScoreChange('relevance', parseInt(e.target.value))
              }
              className="w-full h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-blue-600"
            />
            <p id="score-relevance-help" className="text-xs text-gray-400 mt-1">
              How relevant is this talk to our conference themes?
            </p>
          </div>

          {/* Clarity */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label htmlFor="score-clarity" className="block text-sm font-medium text-gray-300">
                Clarity of Proposal
              </label>
              <span className="text-sm font-semibold text-blue-400" data-testid="score-clarity-value">
                {scores.clarity}/5
              </span>
            </div>
            <input
              id="score-clarity"
              aria-describedby="score-clarity-help"
              type="range"
              min="1"
              max="5"
              value={scores.clarity}
              onChange={(e) =>
                handleScoreChange('clarity', parseInt(e.target.value))
              }
              className="w-full h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-blue-600"
            />
            <p id="score-clarity-help" className="text-xs text-gray-400 mt-1">
              How clear and well-written is the proposal?
            </p>
          </div>

          {/* Speaker Credibility */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label htmlFor="score-speaker-credibility" className="block text-sm font-medium text-gray-300">
                Speaker Credibility
              </label>
              <span className="text-sm font-semibold text-blue-400">
                {scores.speakerCred}/5
              </span>
            </div>
            <input
              id="score-speaker-credibility"
              aria-describedby="score-speaker-credibility-help"
              type="range"
              min="1"
              max="5"
              value={scores.speakerCred}
              onChange={(e) =>
                handleScoreChange('speakerCred', parseInt(e.target.value))
              }
              className="w-full h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-blue-600"
            />
            <p id="score-speaker-credibility-help" className="text-xs text-gray-400 mt-1">
              Based on their experience and credibility in this area
            </p>
          </div>

          {/* Overall Score */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label htmlFor="score-overall" className="block text-sm font-medium text-gray-300">
                Overall Score
              </label>
              <span className="text-sm font-semibold text-blue-400">
                {scores.overall}/5
              </span>
            </div>
            <input
              id="score-overall"
              aria-describedby="score-overall-help"
              type="range"
              min="1"
              max="5"
              value={scores.overall}
              onChange={(e) =>
                handleScoreChange('overall', parseInt(e.target.value))
              }
              className="w-full h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-blue-600"
            />
            <p id="score-overall-help" className="text-xs text-gray-400 mt-1">
              Your overall recommendation for this talk
            </p>
          </div>

          {/* Notes */}
          <div>
            <label htmlFor="review-notes" className="block text-sm font-medium text-gray-300 mb-2">
              Review Notes (Optional)
            </label>
            <textarea
              id="review-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Add any feedback or notes about this proposal..."
              rows={4}
              className="w-full bg-gray-700 border border-gray-600 rounded-lg px-4 py-2 text-white placeholder-gray-400 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
            />
          </div>
        </div>
      </div>

      {/* Navigation and Actions */}
      <div className="flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={handlePreviousSubmission}
          disabled={currentIndex === 0}
          className="px-4 py-2 bg-gray-700 hover:bg-gray-600 disabled:bg-gray-800 disabled:text-gray-600 text-white rounded-lg transition-colors disabled:cursor-not-allowed"
        >
          Previous
        </button>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={handleSubmitScore}
            disabled={isSaving}
            className="inline-flex items-center gap-2 px-6 py-2 bg-green-600 hover:bg-green-700 disabled:bg-green-800 text-white rounded-lg transition-colors disabled:cursor-not-allowed font-medium"
          >
            <Save className="h-4 w-4" />
            {isSaving
              ? 'Saving...'
              : alreadyReviewed
                ? 'Update & Next'
                : 'Save & Next'}
          </button>
        </div>

        <button
          type="button"
          onClick={handleNextSubmission}
          disabled={currentIndex === totalSubmissions - 1}
          className="px-4 py-2 bg-gray-700 hover:bg-gray-600 disabled:bg-gray-800 disabled:text-gray-600 text-white rounded-lg transition-colors disabled:cursor-not-allowed"
        >
          Next
        </button>
      </div>

      {/* Progress Bar */}
      <div className="rounded-lg bg-gray-700 h-2 overflow-hidden">
        <div
          className="h-full bg-blue-600 transition-all duration-300"
          style={{ width: `${((currentIndex + 1) / totalSubmissions) * 100}%` }}
        />
      </div>
    </div>
  );
}
