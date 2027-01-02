/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import ProjectBoardManager, { type TaskRow } from '@/app/(admin)/organizer/events/[slug]/projects/[projectId]/project-board-manager';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/(admin)/organizer/events/[slug]/projects/actions', () => ({}));
vi.mock('@/app/(admin)/organizer/events/[slug]/projects/playbook-actions', () => ({}));
vi.mock('@/app/(admin)/organizer/events/[slug]/projects/[projectId]/task-drawer', () => ({ default: () => null }));
vi.mock('@/app/(admin)/organizer/events/[slug]/projects/[projectId]/milestone-modal', () => ({ default: () => null }));
vi.mock('@/app/(admin)/organizer/events/[slug]/projects/[projectId]/event-plan-view', () => ({ default: () => null }));

function task(id: string, dueAt: string | null): TaskRow {
  return {
    id, title: id, status: 'TODO', priority: 'MEDIUM', description: null,
    assigneeClerkId: null, milestoneId: null, startAt: null, dueAt, completedAt: null,
    blockedReason: null, sortOrder: 0, tags: [], createdAt: '2026-12-01T00:00:00.000Z',
    sectionId: null, sectionNumber: null, sectionTitle: null, supersededById: null, sourceNumber: null,
  };
}

it('renders the entered calendar day on task cards in Eastern time, including the year boundary', () => {
  // Supply a deterministic browser default even when the CI machine runs in UTC.
  const original = Date.prototype.toLocaleDateString;
  const formatter = vi.spyOn(Date.prototype, 'toLocaleDateString').mockImplementation(function (
    this: Date, locales, options,
  ) {
    return original.call(this, locales ?? 'en-US', { timeZone: 'America/New_York', ...options });
  });
  try {
    const html = renderToStaticMarkup(createElement(ProjectBoardManager, {
      eventId: 'event', slug: 'test', eventStartAt: '2027-03-01T00:00:00.000Z',
      readOnly: false, viewerClerkUserId: null, initialTaskId: null,
      project: { id: 'project', name: 'Readiness', description: null, status: 'ACTIVE' },
      tasks: [
        task('Sponsor onboarding', '2027-01-01T00:00:00.000Z'),
        task('Registration check', '2027-01-04T00:00:00.000Z'),
        task('Undated', null),
      ],
      members: [], milestones: [], plan: null,
    }));
    expect(html.match(/· due [^<]+/g)?.sort()).toEqual(['· due 1/1/2027', '· due 1/4/2027']);
  } finally {
    formatter.mockRestore();
  }
});
