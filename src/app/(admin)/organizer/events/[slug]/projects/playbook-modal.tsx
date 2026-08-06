'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * "New from Playbook" modal (#973): pick a template, preview T-offset dates
 * against the event start, confirm create N tasks / M milestones.
 *
 * Preview loads from event handlers only (template change / explicit refresh)
 * so we never setState synchronously inside an effect body.
 */

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { BookOpen, Loader2, X } from 'lucide-react';
import { formatTOffset } from '@/lib/project-template-core';
import {
  createProjectFromPlaybookAction,
  previewPlaybookAction,
} from './playbook-actions';

export type PlaybookTemplateOption = {
  id: string;
  name: string;
  description: string | null;
  itemCount: number;
};

type PreviewData = {
  templateName: string;
  taskCount: number;
  milestoneCount: number;
  hasEventStart: boolean;
  eventStartDate: string | null;
  milestones: Array<{
    name: string;
    dueAt: string;
    dueOffsetDays: number;
    taskCount: number;
  }>;
  tasks: Array<{
    title: string;
    milestone: string | null;
    dueAt: string;
    dueOffsetDays: number;
    priority: string;
  }>;
};

export default function PlaybookModal({
  slug,
  eventId,
  templates,
  eventStartDate,
  onClose,
}: {
  slug: string;
  eventId: string;
  templates: PlaybookTemplateOption[];
  /** YYYY-MM-DD or null when the event has no start date. */
  eventStartDate: string | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const previewRequestId = useRef(0);
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? '');
  const [projectName, setProjectName] = useState(templates[0]?.name ?? '');
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const runPreview = (nextTemplateId: string) => {
    if (!nextTemplateId) {
      setPreview(null);
      setLoadedFor(null);
      return;
    }
    const requestId = ++previewRequestId.current;
    setLoadingPreview(true);
    setError(null);
    void previewPlaybookAction(slug, eventId, nextTemplateId).then((result) => {
      if (requestId !== previewRequestId.current) return;
      setLoadingPreview(false);
      if (!result.success || !result.data) {
        setPreview(null);
        setLoadedFor(null);
        setError(result.error || 'Could not load Playbook preview');
        return;
      }
      setPreview(result.data);
      setLoadedFor(nextTemplateId);
      setProjectName((prev) => (prev.trim() ? prev : result.data!.templateName));
    });
  };

  const canCreate =
    Boolean(templateId) &&
    Boolean(preview?.hasEventStart) &&
    loadedFor === templateId &&
    !isPending &&
    !loadingPreview;

  const handleCreate = () => {
    if (!canCreate) return;
    startTransition(async () => {
      setError(null);
      try {
        const result = await createProjectFromPlaybookAction(slug, eventId, {
          templateId,
          projectName: projectName.trim() || undefined,
        });
        if (!result.success || !result.data) {
          setError(result.error || 'Failed to create from Playbook');
          return;
        }
        onClose();
        router.refresh();
        router.push(`/organizer/events/${slug}/projects/${result.data.id}`);
      } catch {
        setError('Failed to create from Playbook');
      }
    });
  };

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-gray-700 bg-gray-900 shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-gray-800 px-5 py-4">
          <div>
            <h2
              id={titleId}
              className="flex items-center gap-2 text-lg font-semibold text-white"
            >
              <BookOpen className="h-5 w-5 text-blue-400" aria-hidden={true} />
              New from Playbook
            </h2>
            <p className="mt-1 text-sm text-gray-400">
              Generate milestones and tasks from a date-anchored template
              (T-offsets from event start).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-gray-400 hover:bg-gray-800 hover:text-white"
            aria-label="Close"
          >
            <X className="h-5 w-5" aria-hidden={true} />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {!eventStartDate && (
            <div
              className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100"
              role="status"
            >
              This event has no start date. Set the event start date in settings
              before creating from a Playbook — T-offsets need an anchor.
            </div>
          )}

          {eventStartDate && (
            <p className="rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-xs text-blue-100">
              Anchor date:{' '}
              <span className="font-semibold text-white">{eventStartDate}</span>{' '}
              (event start). Offsets are relative to this day (T-120 = 120 days
              before).
            </p>
          )}

          <div>
            <label
              htmlFor="playbook-template"
              className="text-xs font-medium text-gray-400"
            >
              Template
            </label>
            <div className="mt-1 flex flex-col gap-2 sm:flex-row">
              <select
                id="playbook-template"
                value={templateId}
                onChange={(e) => {
                  const next = e.target.value;
                  setTemplateId(next);
                  setProjectName(templates.find((t) => t.id === next)?.name ?? '');
                  setPreview(null);
                  setLoadedFor(null);
                  runPreview(next);
                }}
                className="w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-gray-100 focus:border-blue-500 focus:outline-none"
              >
                {templates.length === 0 ? (
                  <option value="">No templates available</option>
                ) : (
                  templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.itemCount} tasks)
                    </option>
                  ))
                )}
              </select>
              <button
                type="button"
                onClick={() => runPreview(templateId)}
                disabled={!templateId || loadingPreview}
                className="shrink-0 rounded-md border border-gray-600 px-3 py-2 text-sm text-gray-200 hover:bg-gray-800 disabled:opacity-50"
              >
                {loadedFor === templateId ? 'Refresh dates' : 'Preview dates'}
              </button>
            </div>
            {templateId && (
              <p className="mt-1 text-xs text-gray-500">
                {templates.find((t) => t.id === templateId)?.description}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="playbook-project-name"
              className="text-xs font-medium text-gray-400"
            >
              Project name
            </label>
            <input
              id="playbook-project-name"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              maxLength={160}
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-gray-100 focus:border-blue-500 focus:outline-none"
              placeholder="Conference production"
            />
          </div>

          {loadingPreview && (
            <p className="flex items-center gap-2 text-sm text-gray-400">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden={true} />
              Computing dates…
            </p>
          )}

          {!loadingPreview && loadedFor !== templateId && templateId && (
            <p className="text-sm text-gray-500">
              Choose a template and click <strong className="text-gray-300">Preview dates</strong>{' '}
              to see T-offsets against the event start.
            </p>
          )}

          {preview && preview.hasEventStart && loadedFor === templateId && !loadingPreview && (
            <div className="space-y-3">
              <p className="text-sm text-gray-300">
                Will create{' '}
                <strong className="text-white">{preview.taskCount}</strong> tasks
                across{' '}
                <strong className="text-white">{preview.milestoneCount}</strong>{' '}
                milestones.
              </p>

              {preview.milestones.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                    Milestones
                  </h3>
                  <ul className="mt-2 divide-y divide-gray-800 rounded-lg border border-gray-700">
                    {preview.milestones.map((m) => (
                      <li
                        key={m.name}
                        className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
                      >
                        <span className="text-gray-200">{m.name}</span>
                        <span className="shrink-0 text-xs text-gray-400">
                          {formatTOffset(m.dueOffsetDays)} · {m.dueAt} ·{' '}
                          {m.taskCount} tasks
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                  Tasks (preview)
                </h3>
                <ul className="mt-2 max-h-48 overflow-y-auto divide-y divide-gray-800 rounded-lg border border-gray-700">
                  {preview.tasks.map((t, idx) => (
                    <li
                      key={`${t.title}-${idx}`}
                      className="flex items-start justify-between gap-3 px-3 py-2 text-sm"
                    >
                      <div>
                        <p className="text-gray-100">{t.title}</p>
                        {t.milestone && (
                          <p className="text-xs text-gray-500">{t.milestone}</p>
                        )}
                      </div>
                      <span className="shrink-0 text-xs text-gray-400">
                        {formatTOffset(t.dueOffsetDays)} · {t.dueAt}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {error && (
            <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
              {error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-gray-800 px-5 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-4 py-2 text-sm text-gray-300 hover:bg-gray-800"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleCreate}
            disabled={!canCreate}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isPending && (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden={true} />
            )}
            {preview?.hasEventStart && loadedFor === templateId
              ? `Create ${preview.taskCount} tasks · ${preview.milestoneCount} milestones`
              : 'Create from Playbook'}
          </button>
        </div>
      </div>
    </div>
  );
}
