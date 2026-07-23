'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useMemo, useState } from 'react';
import { Save } from 'lucide-react';
import {
  recuseCfpSubmission,
  scoreCfpSubmission,
} from '@/app/(public)/events/[eventSlug]/cfp/actions';
import {
  DEFAULT_REVIEW_SCORES,
  hydrateReviewForm,
  type CfpReviewScore,
  type CfpSubmissionForReview,
} from '@/app/(admin)/organizer/events/[slug]/cfp/review/review-content';

export interface ReviewerEventQueue {
  eventId: string;
  eventName: string;
  eventSlug: string;
  submissions: CfpSubmissionForReview[];
}

interface ReviewerQueueClientProps {
  queues: ReviewerEventQueue[];
}

/**
 * Blind review queue for assigned reviewers. Shows only the caller's own
 * prior scores (hydrated server-side). Never surfaces other reviewers' notes
 * or status-change controls.
 */
export function ReviewerQueueClient({ queues }: ReviewerQueueClientProps) {
  const flat = useMemo(
    () =>
      queues.flatMap((q) =>
        q.submissions.map((s) => ({
          ...s,
          eventId: q.eventId,
          eventName: q.eventName,
          eventSlug: q.eventSlug,
        }))
      ),
    [queues]
  );

  const [items, setItems] = useState(flat);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [scores, setScores] = useState(
    () => hydrateReviewForm(flat[0]).scores
  );
  const [notes, setNotes] = useState(() => hydrateReviewForm(flat[0]).notes);
  const [isSaving, setIsSaving] = useState(false);
  const [recusalReason, setRecusalReason] = useState('');
  const [isRecusing, setIsRecusing] = useState(false);
  const [status, setStatus] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  useEffect(() => {
    setItems(flat);
  }, [flat]);

  useEffect(() => {
    const hydrated = hydrateReviewForm(items[currentIndex]);
    setScores(hydrated.scores);
    setNotes(hydrated.notes);
  }, [currentIndex, items]);

  const current = items[currentIndex];
  const total = items.length;
  const reviewedCount = items.filter(
    (s) => !s.recused && s.scores.length > 0
  ).length;
  const recusedCount = items.filter((s) => s.recused).length;
  const actionableCount = items.filter((s) => !s.recused).length;
  const alreadyReviewed = (current?.scores.length ?? 0) > 0;
  const isRecused = Boolean(current?.recused);

  if (total === 0) {
    return (
      <div
        className="rounded-lg border border-gray-700 bg-gray-800 p-12 text-center"
        data-testid="reviewer-empty"
      >
        <p className="text-gray-300">
          No CFP submissions assigned to you yet.
        </p>
        <p className="mt-2 text-sm text-gray-500">
          When an organizer invites you as a reviewer for an event, proposals
          will appear here for blind scoring.
        </p>
      </div>
    );
  }

  const handleScoreChange = (field: string, value: number) => {
    setScores((prev) => ({ ...prev, [field]: value }));
  };

  const goToIndex = (next: number) => {
    if (next < 0 || next >= total) return;
    setCurrentIndex(next);
    setStatus(null);
    setRecusalReason('');
  };

  const handleSubmit = async () => {
    if (!current || current.recused) return;
    setIsSaving(true);
    setStatus(null);
    try {
      const result = await scoreCfpSubmission(current.id, {
        relevance: scores.relevance,
        clarity: scores.clarity,
        speakerCred: scores.speakerCred,
        overall: scores.overall,
        notes: notes || undefined,
      });
      if (!result.success) {
        setStatus({
          type: 'error',
          message: result.error || 'Failed to save score',
        });
        return;
      }
      const nextScore: CfpReviewScore = {
        id: result.data?.id ?? current.scores[0]?.id ?? `local-${current.id}`,
        relevance: scores.relevance,
        clarity: scores.clarity,
        speakerCred: scores.speakerCred,
        overall: scores.overall,
        notes: notes || undefined,
      };
      setItems((prev) =>
        prev.map((item, i) =>
          i === currentIndex ? { ...item, scores: [nextScore] } : item
        )
      );
      setStatus({
        type: 'success',
        message: alreadyReviewed
          ? 'Score updated successfully!'
          : 'Score saved successfully!',
      });
      if (currentIndex < total - 1) {
        setTimeout(() => {
          setCurrentIndex((idx) => Math.min(idx + 1, total - 1));
          setStatus(null);
        }, 1200);
      }
    } catch {
      setStatus({
        type: 'error',
        message: 'An error occurred while saving your score',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleRecuse = async () => {
    if (!current || current.recused) return;
    setIsRecusing(true);
    setStatus(null);
    try {
      const result = await recuseCfpSubmission(
        current.id,
        recusalReason.trim() || undefined
      );
      if (!result.success) {
        setStatus({
          type: 'error',
          message: result.error || 'Failed to record recusal',
        });
        return;
      }
      setItems((prev) =>
        prev.map((item, i) =>
          i === currentIndex
            ? {
                ...item,
                recused: true,
                recusalReason: recusalReason.trim() || null,
                scores: [],
              }
            : item
        )
      );
      setStatus({
        type: 'success',
        message:
          'Recusal recorded. You will not score this submission. Contact the organizer if that was a mistake.',
      });
      setRecusalReason('');
    } catch {
      setStatus({
        type: 'error',
        message: 'An error occurred while recording your recusal',
      });
    } finally {
      setIsRecusing(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="reviewer-queue">
      <header>
        <h1 className="text-3xl font-bold text-white">CFP Review Queue</h1>
        <p className="mt-2 text-gray-400" data-testid="reviewer-progress">
          {currentIndex + 1} of {total} · {reviewedCount} scored
          {actionableCount < total
            ? ` · ${recusedCount} recused · ${actionableCount} actionable`
            : ''}
          {alreadyReviewed && !isRecused ? ' · editing your score' : ''}
          {isRecused ? ' · recused (COI)' : ''}
        </p>
        <p className="mt-1 text-sm text-gray-500">
          Blind review — you only see your own notes. Organizers decide accept
          / decline. Recuse if you have a conflict of interest.
        </p>
      </header>

      {status && (
        <div
          role="alert"
          className={`rounded-lg p-4 ${
            status.type === 'success'
              ? 'bg-green-900/30 border border-green-700 text-green-200'
              : 'bg-red-900/30 border border-red-700 text-red-200'
          }`}
        >
          {status.message}
        </div>
      )}

      <div className="rounded-lg border border-gray-700 bg-gray-800 p-8">
        <div className="mb-8 border-b border-gray-700 pb-8">
          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-gray-500">
            {current.eventName}
          </p>
          <h2 className="mb-4 text-2xl font-bold text-white">
            {current.talkTitle}
          </h2>
          <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-4">
            <div>
              <p className="text-sm text-gray-400">Format</p>
              <p className="font-medium text-white">{current.talkFormat}</p>
            </div>
            <div>
              <p className="text-sm text-gray-400">Level</p>
              <p className="font-medium text-white">
                {current.talkLevel.replace(/_/g, ' ')}
              </p>
            </div>
            <div>
              <p className="text-sm text-gray-400">Track</p>
              <p className="font-medium text-white">
                {current.trackPreference || 'Not specified'}
              </p>
            </div>
            <div>
              <p className="text-sm text-gray-400">Submitted</p>
              <p className="font-medium text-white">
                {new Date(current.createdAt).toLocaleDateString()}
              </p>
            </div>
          </div>
          <div>
            <p className="mb-2 text-sm text-gray-400">Abstract</p>
            <p className="leading-relaxed text-gray-300">
              {current.talkAbstract}
            </p>
          </div>
        </div>

        {isRecused ? (
          <div
            className="rounded-lg border border-amber-700/60 bg-amber-950/40 p-6"
            data-testid="reviewer-recused-state"
          >
            <h3 className="text-lg font-semibold text-amber-100">
              Recused — conflict of interest
            </h3>
            <p className="mt-2 text-sm text-amber-200/90">
              You have recused yourself from scoring this proposal. It is
              excluded from your actionable queue and from organizer score
              aggregates for your account. Contact the organizer if you need
              this recusal cleared.
            </p>
            {current.recusalReason ? (
              <p className="mt-3 text-sm text-gray-300">
                <span className="font-medium text-gray-200">Your reason: </span>
                {current.recusalReason}
              </p>
            ) : null}
          </div>
        ) : (
          <div className="space-y-6">
            <h3 className="text-xl font-semibold text-white">Your Evaluation</h3>
            {(
              [
                {
                  id: 'relevance',
                  label: 'Relevance to Conference',
                  help: 'How relevant is this talk to the conference themes?',
                },
                {
                  id: 'clarity',
                  label: 'Clarity of Proposal',
                  help: 'How clear and well-written is the proposal?',
                },
                {
                  id: 'speakerCred',
                  label: 'Speaker Credibility',
                  help: 'Based on their experience and credibility in this area',
                },
                {
                  id: 'overall',
                  label: 'Overall Score',
                  help: 'Your overall recommendation for this talk',
                },
              ] as const
            ).map((field) => (
              <div key={field.id}>
                <div className="mb-2 flex items-center justify-between">
                  <label
                    htmlFor={`reviewer-score-${field.id}`}
                    className="block text-sm font-medium text-gray-300"
                  >
                    {field.label}
                  </label>
                  <span className="text-sm font-semibold text-blue-400">
                    {scores[field.id]}/5
                  </span>
                </div>
                <input
                  id={`reviewer-score-${field.id}`}
                  type="range"
                  min={1}
                  max={5}
                  value={scores[field.id]}
                  onChange={(e) =>
                    handleScoreChange(field.id, parseInt(e.target.value, 10))
                  }
                  className="h-2 w-full cursor-pointer appearance-none rounded-lg bg-gray-700 accent-blue-600"
                />
                <p className="mt-1 text-xs text-gray-400">{field.help}</p>
              </div>
            ))}

            <div>
              <label
                htmlFor="reviewer-notes"
                className="mb-2 block text-sm font-medium text-gray-300"
              >
                Review Notes (Optional)
              </label>
              <textarea
                id="reviewer-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={4}
                placeholder="Add any feedback or notes about this proposal..."
                className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <div
              className="rounded-lg border border-gray-600 bg-gray-900/50 p-4 space-y-3"
              data-testid="reviewer-recuse-panel"
            >
              <h4 className="text-sm font-semibold text-gray-200">
                Conflict of interest
              </h4>
              <p className="text-xs text-gray-400">
                If you know the submitter, co-authored this proposal, or have
                another conflict, recuse yourself. You will not be able to score
                this submission afterward (organizer can clear if needed).
              </p>
              <label
                htmlFor="reviewer-recusal-reason"
                className="block text-sm font-medium text-gray-300"
              >
                Reason (optional)
              </label>
              <textarea
                id="reviewer-recusal-reason"
                value={recusalReason}
                onChange={(e) => setRecusalReason(e.target.value)}
                rows={2}
                maxLength={1000}
                placeholder="e.g. Co-author / same company / personal relationship"
                className="w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-sm text-white placeholder-gray-400 focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
              />
              <button
                type="button"
                onClick={handleRecuse}
                disabled={isRecusing || isSaving}
                className="rounded-lg border border-amber-600 bg-amber-900/40 px-4 py-2 text-sm font-medium text-amber-100 transition-colors hover:bg-amber-900/70 disabled:cursor-not-allowed disabled:opacity-60"
                data-testid="reviewer-recuse-button"
              >
                {isRecusing ? 'Recording recusal…' : 'Recuse from this proposal'}
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={() => goToIndex(currentIndex - 1)}
          disabled={currentIndex === 0}
          className="rounded-lg bg-gray-700 px-4 py-2 text-white transition-colors hover:bg-gray-600 disabled:cursor-not-allowed disabled:bg-gray-800 disabled:text-gray-600"
        >
          Previous
        </button>
        <button
          type="button"
          onClick={handleSubmit}
          disabled={isSaving || isRecused}
          className="inline-flex items-center gap-2 rounded-lg bg-green-600 px-6 py-2 font-medium text-white transition-colors hover:bg-green-700 disabled:cursor-not-allowed disabled:bg-green-800"
        >
          <Save className="h-4 w-4" aria-hidden />
          {isRecused
            ? 'Recused'
            : isSaving
              ? 'Saving…'
              : alreadyReviewed
                ? 'Update & Next'
                : 'Save & Next'}
        </button>
        <button
          type="button"
          onClick={() => goToIndex(currentIndex + 1)}
          disabled={currentIndex === total - 1}
          className="rounded-lg bg-gray-700 px-4 py-2 text-white transition-colors hover:bg-gray-600 disabled:cursor-not-allowed disabled:bg-gray-800 disabled:text-gray-600"
        >
          Next
        </button>
      </div>

      <div className="h-2 overflow-hidden rounded-lg bg-gray-700">
        <div
          className="h-full bg-blue-600 transition-all duration-300"
          style={{ width: `${((currentIndex + 1) / total) * 100}%` }}
        />
      </div>
    </div>
  );
}

// Re-export defaults used by tests if needed
export { DEFAULT_REVIEW_SCORES };
