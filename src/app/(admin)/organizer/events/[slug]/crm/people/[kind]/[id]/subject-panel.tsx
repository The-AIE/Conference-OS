'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import {
  addCrmNoteAction,
  addCrmTaskAction,
  assignCrmTagAction,
  completeCrmTaskAction,
  deleteCrmNoteAction,
  deleteCrmTaskAction,
  removeCrmTagAction,
  setPipelineStageAction,
} from '../../../actions';

interface NoteRow {
  id: string;
  body: string;
  createdAt: string;
}

interface TaskRow {
  id: string;
  title: string;
  dueAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

interface TagRow {
  assignmentId: string;
  id: string;
  name: string;
  color: string | null;
}

interface TimelineRow {
  id: string;
  kind: string;
  summary: string;
  at: string;
  source: 'system' | 'crm';
}

export default function CrmSubjectPanel({
  slug,
  kind,
  subjectId,
  notes,
  tasks,
  tags,
  timeline,
  showPipeline,
  currentStage,
  pipelineStages,
}: {
  slug: string;
  kind: string;
  subjectId: string;
  notes: NoteRow[];
  tasks: TaskRow[];
  tags: TagRow[];
  timeline: TimelineRow[];
  showPipeline: boolean;
  currentStage: string | null;
  pipelineStages: string[];
  roleLabel: string;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [noteBody, setNoteBody] = useState('');
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDue, setTaskDue] = useState('');
  const [tagName, setTagName] = useState('');

  const run = (fn: () => Promise<{ success: boolean; error?: string }>) => {
    setError(null);
    startTransition(async () => {
      const result = await fn();
      if (!result.success) {
        setError(result.error || 'Something went wrong');
      } else {
        setNoteBody('');
        setTaskTitle('');
        setTaskDue('');
        setTagName('');
        router.refresh();
      }
    });
  };

  const movePipelineStage = (stage: string) => {
    const transitionRequestId = crypto.randomUUID();
    run(() =>
      setPipelineStageAction(
        slug,
        subjectId,
        stage,
        undefined,
        undefined,
        transitionRequestId,
      ),
    );
  };

  return (
    <div className="space-y-8">
      {error ? (
        <div
          className="rounded-md border border-red-700 bg-red-950/40 px-3 py-2 text-sm text-red-200"
          role="alert"
        >
          {error}
        </div>
      ) : null}

      {showPipeline ? (
        <section className="rounded-lg border border-gray-700 bg-gray-950/40 p-4">
          <h2 className="text-lg font-semibold">Pipeline stage</h2>
          <p className="mt-1 text-sm text-gray-400">
            Current: {currentStage ?? '—'}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {pipelineStages.map((stage) => (
              <button
                key={stage}
                type="button"
                disabled={isPending || stage === currentStage}
                onClick={() => movePipelineStage(stage)}
                className={
                  stage === currentStage
                    ? 'rounded-md bg-blue-600 px-3 py-1.5 text-sm text-white'
                    : 'rounded-md border border-gray-600 px-3 py-1.5 text-sm text-gray-300 hover:border-blue-500 disabled:opacity-50'
                }
              >
                {stage}
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <section className="rounded-lg border border-gray-700 bg-gray-950/40 p-4">
        <h2 className="text-lg font-semibold">Tags</h2>
        <div className="mt-2 flex flex-wrap gap-2">
          {tags.length === 0 ? (
            <span className="text-sm text-gray-500">No tags yet</span>
          ) : (
            tags.map((tag) => (
              <span
                key={tag.assignmentId}
                className="inline-flex items-center gap-1 rounded bg-indigo-900/60 px-2 py-1 text-xs text-indigo-100"
              >
                {tag.name}
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() =>
                    run(() => removeCrmTagAction(slug, tag.assignmentId))
                  }
                  className="text-indigo-300 hover:text-white"
                  aria-label={`Remove tag ${tag.name}`}
                >
                  ×
                </button>
              </span>
            ))
          )}
        </div>
        <form
          className="mt-3 flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => assignCrmTagAction(slug, kind, subjectId, tagName));
          }}
        >
          <input
            value={tagName}
            onChange={(e) => setTagName(e.target.value)}
            placeholder="Add tag"
            className="rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white"
          />
          <button
            type="submit"
            disabled={isPending || !tagName.trim()}
            className="rounded-md bg-blue-600 px-3 py-2 text-sm text-white disabled:opacity-50"
          >
            Add tag
          </button>
        </form>
      </section>

      <section className="rounded-lg border border-gray-700 bg-gray-950/40 p-4">
        <h2 className="text-lg font-semibold">Notes</h2>
        <form
          className="mt-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => addCrmNoteAction(slug, kind, subjectId, noteBody));
          }}
        >
          <textarea
            value={noteBody}
            onChange={(e) => setNoteBody(e.target.value)}
            rows={3}
            placeholder="Add a note…"
            className="w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white"
          />
          <button
            type="submit"
            disabled={isPending || !noteBody.trim()}
            className="rounded-md bg-blue-600 px-3 py-2 text-sm text-white disabled:opacity-50"
          >
            Save note
          </button>
        </form>
        <ul className="mt-4 space-y-3">
          {notes.length === 0 ? (
            <li className="text-sm text-gray-500">No notes yet</li>
          ) : (
            notes.map((note) => (
              <li
                key={note.id}
                className="rounded-md border border-gray-700 bg-gray-900 p-3"
              >
                <p className="whitespace-pre-wrap text-sm text-gray-200">
                  {note.body}
                </p>
                <div className="mt-2 flex items-center justify-between text-xs text-gray-500">
                  <time dateTime={note.createdAt}>
                    {new Date(note.createdAt).toLocaleString()}
                  </time>
                  <button
                    type="button"
                    disabled={isPending}
                    onClick={() => run(() => deleteCrmNoteAction(slug, note.id))}
                    className="text-red-400 hover:text-red-300 disabled:opacity-50"
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))
          )}
        </ul>
      </section>

      <section className="rounded-lg border border-gray-700 bg-gray-950/40 p-4">
        <h2 className="text-lg font-semibold">Follow-up tasks</h2>
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(() =>
              addCrmTaskAction(
                slug,
                kind,
                subjectId,
                taskTitle,
                taskDue || null,
              ),
            );
          }}
        >
          <label className="flex flex-col text-xs text-gray-400">
            Title
            <input
              value={taskTitle}
              onChange={(e) => setTaskTitle(e.target.value)}
              className="mt-1 rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white"
            />
          </label>
          <label className="flex flex-col text-xs text-gray-400">
            Due (optional)
            <input
              type="date"
              value={taskDue}
              onChange={(e) => setTaskDue(e.target.value)}
              className="mt-1 rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white"
            />
          </label>
          <button
            type="submit"
            disabled={isPending || !taskTitle.trim()}
            className="rounded-md bg-blue-600 px-3 py-2 text-sm text-white disabled:opacity-50"
          >
            Add task
          </button>
        </form>
        <ul className="mt-4 space-y-2">
          {tasks.length === 0 ? (
            <li className="text-sm text-gray-500">No tasks yet</li>
          ) : (
            tasks.map((task) => {
              const done = Boolean(task.completedAt);
              return (
                <li
                  key={task.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-gray-700 bg-gray-900 px-3 py-2"
                >
                  <div>
                    <p
                      className={
                        done
                          ? 'text-sm text-gray-500 line-through'
                          : 'text-sm text-gray-100'
                      }
                    >
                      {task.title}
                    </p>
                    {task.dueAt ? (
                      <p className="text-xs text-gray-500">
                        Due {new Date(task.dueAt).toLocaleDateString()}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={isPending}
                      onClick={() =>
                        run(() =>
                          completeCrmTaskAction(slug, task.id, !done),
                        )
                      }
                      className="rounded border border-gray-600 px-2 py-1 text-xs text-gray-300 hover:border-blue-500"
                    >
                      {done ? 'Reopen' : 'Complete'}
                    </button>
                    <button
                      type="button"
                      disabled={isPending}
                      onClick={() =>
                        run(() => deleteCrmTaskAction(slug, task.id))
                      }
                      className="rounded border border-red-800 px-2 py-1 text-xs text-red-300"
                    >
                      Delete
                    </button>
                  </div>
                </li>
              );
            })
          )}
        </ul>
      </section>

      <section className="rounded-lg border border-gray-700 bg-gray-950/40 p-4">
        <h2 className="text-lg font-semibold">Activity timeline</h2>
        <ol className="mt-4 space-y-3">
          {timeline.length === 0 ? (
            <li className="text-sm text-gray-500">No activity yet</li>
          ) : (
            timeline.map((item) => (
              <li
                key={item.id}
                className="flex gap-3 border-l-2 border-gray-700 pl-3"
              >
                <div>
                  <p className="text-sm text-gray-200">{item.summary}</p>
                  <p className="text-xs text-gray-500">
                    <span className="uppercase tracking-wide">
                      {item.source}
                    </span>
                    {' · '}
                    <time dateTime={item.at}>
                      {item.at === '1970-01-01T00:00:00.000Z'
                        ? '—'
                        : new Date(item.at).toLocaleString()}
                    </time>
                    {' · '}
                    {item.kind}
                  </p>
                </div>
              </li>
            ))
          )}
        </ol>
      </section>
    </div>
  );
}
