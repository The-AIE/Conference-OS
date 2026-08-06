'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Archive, ArchiveRestore, BookOpen, FolderKanban, Plus, Users, X } from 'lucide-react';
import type { ProjectFormInput } from '@/lib/project-task-forms';
import { createProjectAction, setProjectStatusAction } from './actions';
import PlaybookModal, {
  type PlaybookTemplateOption,
} from './playbook-modal';

export interface ProjectRow {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  status: 'ACTIVE' | 'ARCHIVED';
  taskCount: number;
  doneCount: number;
}

const EMPTY_FORM: ProjectFormInput = { name: '', description: '' };

export default function ProjectsListManager({
  eventId,
  slug,
  readOnly,
  projects,
  templates = [],
  eventStartDate = null,
}: {
  eventId: string;
  slug: string;
  readOnly: boolean;
  projects: ProjectRow[];
  /** Curated + custom Playbook templates (#973). */
  templates?: PlaybookTemplateOption[];
  /** YYYY-MM-DD event start for T-offset preview; null if unset. */
  eventStartDate?: string | null;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [showForm, setShowForm] = useState(false);
  const [showPlaybook, setShowPlaybook] = useState(false);
  const [form, setForm] = useState<ProjectFormInput>(EMPTY_FORM);
  const [showArchived, setShowArchived] = useState(false);

  const visible = projects.filter((p) =>
    showArchived ? p.status === 'ARCHIVED' : p.status === 'ACTIVE'
  );

  const submitForm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!(form.name ?? '').toString().trim()) {
      setError('Project name is required');
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await createProjectAction(slug, eventId, form);
      if (!result.success) {
        setError(result.error || 'Failed to create project');
        return;
      }
      setShowForm(false);
      setForm(EMPTY_FORM);
      router.refresh();
      if (result.data?.id) {
        router.push(`/organizer/events/${slug}/projects/${result.data.id}`);
      }
    });
  };

  const toggleArchive = (project: ProjectRow) => {
    const next = project.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE';
    startTransition(async () => {
      const result = await setProjectStatusAction(slug, project.id, next);
      if (!result.success) {
        setError(result.error || 'Failed to update project');
        return;
      }
      router.refresh();
    });
  };

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <FolderKanban className="h-6 w-6 text-blue-400" aria-hidden={true} />
            Projects
          </h1>
          <p className="text-sm text-gray-400 mt-1">
            Production projects for the organizing team — boards, tasks, and
            milestones for everything behind the scenes.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href={`/organizer/events/${slug}/projects/team`}
            className="flex items-center gap-2 rounded-lg border border-gray-600 px-4 py-2 text-sm font-medium text-gray-200 hover:bg-gray-800"
          >
            <Users className="h-4 w-4" aria-hidden={true} />
            Team
          </Link>
          {!readOnly && (
            <>
              <button
                type="button"
                onClick={() => {
                  setShowPlaybook(true);
                  setShowForm(false);
                  setError(null);
                }}
                className="flex items-center gap-2 rounded-lg border border-blue-500/50 bg-blue-500/10 px-4 py-2 text-sm font-medium text-blue-100 hover:bg-blue-500/20"
              >
                <BookOpen className="h-4 w-4" aria-hidden={true} />
                New from Playbook
              </button>
              <button
                type="button"
                onClick={() => {
                  setForm(EMPTY_FORM);
                  setShowForm(true);
                  setShowPlaybook(false);
                  setError(null);
                }}
                className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
              >
                <Plus className="h-4 w-4" aria-hidden={true} />
                New project
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss error">
            <X className="h-4 w-4" aria-hidden={true} />
          </button>
        </div>
      )}

      {showForm && !readOnly && (
        <form
          onSubmit={submitForm}
          className="rounded-xl border border-gray-700 bg-gray-800/60 p-4 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">New project</h2>
            <button type="button" onClick={() => setShowForm(false)} aria-label="Cancel">
              <X className="h-4 w-4 text-gray-400" aria-hidden={true} />
            </button>
          </div>
          <div>
            <label className="text-xs font-medium text-gray-400" htmlFor="project-name">
              Name
            </label>
            <input
              id="project-name"
              value={(form.name ?? '') as string}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-gray-100 focus:border-blue-500 focus:outline-none"
              placeholder="Conference Production"
              maxLength={160}
            />
          </div>
          <div>
            <label className="text-xs font-medium text-gray-400" htmlFor="project-description">
              Description
            </label>
            <textarea
              id="project-description"
              value={(form.description ?? '') as string}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              className="mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-gray-100 focus:border-blue-500 focus:outline-none"
              rows={2}
              maxLength={2000}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-lg px-4 py-2 text-sm text-gray-300 hover:bg-gray-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isPending}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              Create project
            </button>
          </div>
        </form>
      )}

      <div className="flex items-center gap-2 text-xs">
        <button
          type="button"
          onClick={() => setShowArchived(false)}
          className={`rounded-md px-3 py-1 ${!showArchived ? 'bg-gray-800 text-white' : 'text-gray-400 hover:text-gray-200'}`}
        >
          Active
        </button>
        <button
          type="button"
          onClick={() => setShowArchived(true)}
          className={`rounded-md px-3 py-1 ${showArchived ? 'bg-gray-800 text-white' : 'text-gray-400 hover:text-gray-200'}`}
        >
          Archived
        </button>
      </div>

      {visible.length === 0 ? (
        <p className="text-sm text-gray-500">
          {showArchived
            ? 'No archived projects.'
            : readOnly
              ? 'No projects yet.'
              : 'No projects yet — create one to get started.'}
        </p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {visible.map((project) => (
            <div
              key={project.id}
              className="group relative rounded-xl border border-gray-700 bg-gray-800/60 p-4 hover:border-gray-500"
            >
              <Link
                href={`/organizer/events/${slug}/projects/${project.id}`}
                className="block"
              >
                <div className="flex items-center gap-2">
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: project.color || '#3b82f6' }}
                    aria-hidden={true}
                  />
                  <h3 className="font-medium text-white">{project.name}</h3>
                </div>
                {project.description && (
                  <p className="mt-1 line-clamp-2 text-xs text-gray-400">
                    {project.description}
                  </p>
                )}
                <p className="mt-3 text-xs text-gray-500">
                  {project.doneCount}/{project.taskCount} tasks done
                </p>
              </Link>
              {!readOnly && (
                <button
                  type="button"
                  onClick={() => toggleArchive(project)}
                  title={project.status === 'ACTIVE' ? 'Archive project' : 'Restore project'}
                  className="absolute right-3 top-3 rounded-md p-1 text-gray-500 opacity-0 hover:bg-gray-700 hover:text-gray-200 group-hover:opacity-100 focus-visible:opacity-100"
                >
                  {project.status === 'ACTIVE' ? (
                    <Archive className="h-4 w-4" aria-hidden={true} />
                  ) : (
                    <ArchiveRestore className="h-4 w-4" aria-hidden={true} />
                  )}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {showPlaybook && !readOnly && (
        <PlaybookModal
          slug={slug}
          eventId={eventId}
          templates={templates}
          eventStartDate={eventStartDate}
          onClose={() => setShowPlaybook(false)}
        />
      )}
    </div>
  );
}
