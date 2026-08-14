'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { captureClientError } from "@/lib/client-errors";
import { useState, useTransition } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { toast } from 'sonner';
import { effectiveScheduleStatus } from '@/lib/schedule-visibility';
import { setScheduleVisibility } from '../actions';

interface SchedulePublishControlProps {
  eventId: string;
  initialStatus: 'DRAFT' | 'PUBLISHED' | null;
  initialPublishedAt: string | null;
  publishedSessionCount: number;
}

const publishedAtFormatter = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function SchedulePublishControl({
  eventId,
  initialStatus,
  initialPublishedAt,
  publishedSessionCount,
}: SchedulePublishControlProps) {
  const [status, setStatus] = useState(effectiveScheduleStatus(initialStatus));
  const [publishedAt, setPublishedAt] = useState(initialPublishedAt);
  const [isLegacy, setIsLegacy] = useState(initialStatus === null);
  const [isPending, startTransition] = useTransition();
  const isPublished = status === 'PUBLISHED';

  const changeStatus = (nextStatus: 'DRAFT' | 'PUBLISHED') => {
    startTransition(async () => {
      try {
        const result = await setScheduleVisibility(eventId, nextStatus);
        if (!result.ok) {
          toast.error(result.error);
          return;
        }
        setStatus(result.status);
        setPublishedAt(result.publishedAt);
        setIsLegacy(false);
        toast.success(
          result.status === 'PUBLISHED'
            ? 'Schedule is now public'
            : 'Schedule returned to draft'
        );
      } catch (error) {
        captureClientError({
          code: "ERR_CLI_002",
          message: error instanceof Error ? error.message : "A client request failed",
          source: "schedule-publish-control",
        });
        toast.error('The schedule visibility could not be updated.');
      }
    });
  };

  return (
    <section
      data-testid="schedule-publish-control"
      className="rounded-xl border border-gray-700 bg-gray-800 p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <span
            className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${
              isPublished ? 'bg-green-950 text-green-300' : 'bg-amber-950 text-amber-300'
            }`}
          >
            {isPublished ? (
              <Eye className="h-5 w-5" aria-hidden="true" />
            ) : (
              <EyeOff className="h-5 w-5" aria-hidden="true" />
            )}
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold text-white">Public schedule</h2>
              <span
                aria-live="polite"
                className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                  isPublished
                    ? 'bg-green-950 text-green-300'
                    : 'bg-amber-950 text-amber-300'
                }`}
              >
                {status}
              </span>
            </div>
            <p className="mt-1 max-w-2xl text-sm text-gray-300">
              {isPublished
                ? publishedSessionCount === 1
                  ? '1 published session is visible on public schedule surfaces.'
                  : `${publishedSessionCount} published sessions are visible on public schedule surfaces.`
                : 'Visitors see a branded schedule-coming-soon page; organizers can keep editing the full working schedule.'}
            </p>
            {isPublished && publishedAt && (
              <p className="mt-1 text-xs text-gray-400">
                Published {publishedAtFormatter.format(new Date(publishedAt))}
              </p>
            )}
            {isLegacy && isPublished && (
              <p className="mt-1 text-xs text-gray-400">
                This legacy event remains public until you explicitly return it to draft.
              </p>
            )}
          </div>
        </div>

        <button
          type="button"
          disabled={isPending}
          aria-busy={isPending}
          onClick={() => changeStatus(isPublished ? 'DRAFT' : 'PUBLISHED')}
          className={`min-h-11 rounded-lg px-4 py-2 text-sm font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-50 ${
            isPublished
              ? 'bg-amber-700 hover:bg-amber-600'
              : 'bg-green-700 hover:bg-green-600'
          }`}
        >
          {isPending
            ? 'Updating…'
            : isPublished
              ? 'Return schedule to draft'
              : 'Publish schedule'}
        </button>
      </div>
    </section>
  );
}
