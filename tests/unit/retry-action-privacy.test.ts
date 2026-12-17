/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
const m = vi.hoisted(() => ({ read: vi.fn(), transaction: vi.fn(), effect: vi.fn(), log: vi.fn(), active: false }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: m.read }, session: { findFirst: m.read }, $transaction: m.transaction } }));
vi.mock('@/lib/auth', () => ({ requirePageActor: async () => ({ id: 'actor', email: 'actor@example.com' }) }));
vi.mock('@/lib/event-member', () => ({ requireEventMemberAction: async () => ({ actorId: 'actor', clerkUserId: 'actor' }), listEventMembers: vi.fn() }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: async () => 'actor' }));
vi.mock('@/lib/rate-limit', () => ({ assertPublicActionRateLimit: async () => ({ ok: true }) }));
vi.mock('@/lib/bot-protection', () => ({ assertNotBot: async () => ({ ok: true }) }));
vi.mock('@/lib/demo-mode-guard', async original => ({ ...await original<typeof import('@/lib/demo-mode-guard')>(), assertNotDemoEventBySlug: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: m.effect }));
vi.mock('@/lib/logger', async original => ({ ...await original<typeof import('@/lib/logger')>(), createLogger: () => ({ error: m.log, warn: m.log }) }));
import * as projects from '@/app/(admin)/organizer/events/[slug]/projects/actions';
import * as plans from '@/app/(admin)/organizer/events/[slug]/projects/plan-actions';
import * as playbooks from '@/app/(admin)/organizer/events/[slug]/projects/playbook-actions';
import * as milestones from '@/app/(admin)/organizer/events/[slug]/projects/milestone-actions';
import * as collaboration from '@/app/(admin)/organizer/events/[slug]/projects/task-collab-actions';
import { signUpForSession, cancelSessionSignup } from '@/app/(public)/events/[eventSlug]/schedule/actions';
import { saveOrganizerEmailSettings } from '@/app/(admin)/organizer/events/[slug]/settings/actions/email-notifications';
import { applySpeakerPackTemplateAction, generateSponsorDeliverablesAction } from '@/app/(admin)/organizer/events/[slug]/crm/actions';
const canary = 'SYNTHETIC_PRIVATE_429';
function diagnostic(code?: string) {
  const error = code ? new Prisma.PrismaClientKnownRequestError(canary, { code, clientVersion: 'test' }) : new Error(canary);
  return Object.assign(error, { stack: canary, cause: { message: canary }, payload: { nested: [canary] }, eventId: canary });
}
const fallback: Record<string, string> = {
  createProjectAction: 'Failed to create project', updateProjectAction: 'Failed to update project', setProjectStatusAction: 'Failed to update project status',
  createTaskAction: 'Failed to create task', updateTaskAction: 'Failed to update task', deleteTaskAction: 'Failed to delete task', moveTaskAction: 'Failed to move task',
  addTeamMemberAction: 'Failed to add team member', removeTeamMemberAction: 'Failed to remove team member',
  acknowledgePlanFigureAction: 'Failed to acknowledge figure', markPlanOfRecordAction: 'Failed to mark plan of record', supersedeTaskAction: 'Failed to supersede task', recordPlanDocumentAction: 'Failed to record document',
  createProjectFromPlaybookAction: 'Failed to create from Playbook', saveProjectAsTemplateAction: 'Failed to save project as template', previewPlaybookAction: 'Preview failed',
  previewPlaybookReanchorAction: 'Re-anchor preview failed', applyPlaybookReanchorAction: 'Failed to re-anchor Playbook dates',
  createMilestoneAction: 'Failed to create milestone', updateMilestoneAction: 'Failed to update milestone', deleteMilestoneAction: 'Failed to delete milestone', rescheduleTaskDatesAction: 'Failed to reschedule task',
  addTaskNoteAction: 'Failed to add note', deleteTaskAttachmentAction: 'Failed to remove attachment', listTaskCollabAction: 'Failed to load task activity',
};
const calls = Object.entries({ ...projects, ...plans, ...playbooks, ...milestones, ...collaboration }).map(([name, fn]) =>
  [name, () => name === 'moveTaskAction' ? projects.moveTaskAction('event', 'event', 'project', 'task', 'TODO', ['task']) : (fn as (...args: unknown[]) => Promise<unknown>)('event', 'event', 'subject', 'subject', 'subject'), fallback[name]] as const);
calls.push(
  ['signup', () => signUpForSession('event', { sessionId: 'session', name: 'Attendee', email: 'actor@example.com' }), 'Sign-up failed. Please try again.'],
  ['cancel', () => cancelSessionSignup('event', 'signup'), 'Could not cancel sign-up. Please try again.'],
  ['email', () => saveOrganizerEmailSettings('event', { recipients: ['actor@example.com'], registrations: true, cfp: true }), 'Failed to save email notification settings'],
  ['CRM speaker template', () => applySpeakerPackTemplateAction('event', 'SPEAKER', 'speaker'), 'Failed to apply template'],
  ['CRM sponsor templates', () => generateSponsorDeliverablesAction('event', 'sponsor'), 'Failed to generate deliverables'],
);
beforeEach(() => { vi.resetAllMocks(); m.active = false; });
async function expectRejectedPath(name: string, failure: Error) {
  const path = name === 'applyPlaybookReanchorAction' ? m.transaction : m.read;
  expect(path, `${name} must reach its rejected database path`).toHaveBeenCalledTimes(1);
  await expect(path.mock.results[0].value).rejects.toBe(failure);
  if (path === m.read) expect(path).toHaveBeenCalledWith(expect.objectContaining({ where: { slug: 'event' } }));
}
it.each(calls)('%s returns fixed copy and logs only a bounded marker for nested diagnostics', async (_name, call, message) => {
  const failure = diagnostic();
  m.read.mockRejectedValue(failure);
  m.transaction.mockRejectedValue(failure);
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const result = await call();
    await expectRejectedPath(_name, failure);
    expect(result).toEqual({ success: false, error: message });
    expect(JSON.stringify([result, m.log.mock.calls, consoleError.mock.calls])).not.toContain(canary);
    expect(m.log).toHaveBeenCalledTimes(1);
    expect(m.log.mock.calls[0]).toEqual([expect.any(String), undefined, { name: 'Error', code: 'UNKNOWN' }]);
    expect(m.transaction).toHaveBeenCalledTimes(_name === 'applyPlaybookReanchorAction' ? 1 : 0); expect(m.effect).not.toHaveBeenCalled();
  } finally { consoleError.mockRestore(); }
});
it.each(['email', 'cancel', 'signup'])('%s exhausts its original retry cap before one safe observation', async name => {
  m.read.mockResolvedValue({ id: 'event', slug: 'event', scheduleStatus: 'PUBLISHED', sessionSignupsEnabled: true, signupsEnabled: true, capacityOverride: 1 });
  let attempts = 0;
  const query = vi.fn().mockRejectedValue(diagnostic('P2034'));
  const tx = new Proxy({}, { get: (_target, key) => key === '$queryRaw' ? query : new Proxy({}, { get: () => query }) });
  m.transaction.mockImplementation(async run => { m.active = true; attempts++; try { return await run(tx); } finally { m.active = false; } });
  const phases: boolean[] = []; m.log.mockImplementation(() => phases.push(m.active));
  const [, call, message] = calls.find(([label]) => label === name)!;
  expect(await call()).toEqual({ success: false, error: message });
  expect(attempts).toBe(name === 'email' ? 3 : 5);
  expect(phases).toEqual([false]); expect(m.effect).not.toHaveBeenCalled();
  expect(JSON.stringify(m.log.mock.calls)).not.toContain(canary);
});
it.each([
  ['delete', () => projects.deleteTaskAction('event', 'event', 'task'), 'Failed to delete task'],
  ['move', () => projects.moveTaskAction('event', 'event', 'project', 'task', 'TODO', ['task']), 'Failed to move task'],
] as const)('%s does not mislabel a committed cache failure as a task conflict', async (_name, call, message) => {
  m.read.mockResolvedValue({ id: 'event', slug: 'event' });
  m.transaction.mockResolvedValue({ ok: true, projectId: 'project', fileKeys: [] });
  m.effect.mockImplementation(() => { throw diagnostic('P2034'); });
  expect(await call()).toEqual({ success: false, error: message });
  expect(m.transaction).toHaveBeenCalledTimes(1);
  expect(m.effect).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(m.log.mock.calls)).not.toContain(canary);
});

it('rejects a diagnostic proof when argument handling short-circuits the database path', async () => {
  const failure = diagnostic();
  m.read.mockRejectedValue(failure);
  m.transaction.mockRejectedValue(failure);
  // An invalid argument returns before the event read; it cannot prove diagnostic privacy.
  const status = 'INVALID';
  const result = await projects.moveTaskAction('event', 'event', 'project', 'task', status as unknown as 'TODO', ['task']);
  expect(result).toEqual({ success: false, error: 'Invalid status' });
  expect(m.log).not.toHaveBeenCalled();
  expect(m.transaction).not.toHaveBeenCalled();
  expect(m.effect).not.toHaveBeenCalled();
  await expect(expectRejectedPath('moveTaskAction', failure)).rejects.toThrow('must reach its rejected database path');
});

it.each(['P1001', 'P2002', 'P2034'])('every action classifies %s without copying diagnostic fields', async code => {
  for (const [name, call] of calls) {
    vi.resetAllMocks();
    const failure = diagnostic(code);
    m.read.mockRejectedValue(failure); m.transaction.mockRejectedValue(failure);
    await call();
    if (name === 'applyPlaybookReanchorAction' && code === 'P2034') {
      expect(m.transaction).toHaveBeenCalledTimes(3);
      await expect(m.transaction.mock.results[2].value).rejects.toBe(failure);
    } else await expectRejectedPath(name, failure);
    expect(m.log.mock.calls).toEqual([[expect.any(String), undefined, { name: 'PrismaClientKnownRequestError', code }]]);
    expect(JSON.stringify(m.log.mock.calls)).not.toContain(canary);
  }
});

it.each([
  [Object.assign(new Error(canary), { name: 'ProviderFailure', code: canary, cause: { payload: canary } }), 'Error'],
  [{ name: 'AppError', code: 'ERR_API_006', message: canary, payload: { eventId: canary } }, 'Unknown'],
  [new Prisma.PrismaClientKnownRequestError(canary, { code: 'P2999', clientVersion: 'test' }), 'PrismaClientKnownRequestError'],
] as const)('unknown/provider diagnostics cannot supply log names or codes (%s)', async (failure, name) => {
  m.read.mockRejectedValue(failure);
  expect(await projects.createProjectAction('event', 'event', { name: 'Project' })).toEqual({ success: false, error: 'Failed to create project' });
  expect(m.log.mock.calls).toEqual([['createProjectAction failed:', undefined, { name, code: 'UNKNOWN' }]]);
  expect(JSON.stringify(m.log.mock.calls)).not.toContain(canary); expect(m.effect).not.toHaveBeenCalled();
});
