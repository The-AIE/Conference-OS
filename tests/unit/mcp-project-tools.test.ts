/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpAuthContext } from '@/lib/mcp-acl';

const mocks = vi.hoisted(() => ({
  projects: vi.fn(), project: vi.fn(), tasks: vi.fn(), milestones: vi.fn(), done: vi.fn(),
  templates: vi.fn(), upsert: vi.fn(), plan: vi.fn(), event: vi.fn(), tickets: vi.fn(),
  rooms: vi.fn(), audit: vi.fn(), error: vi.fn(), warn: vi.fn(), logger: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ prisma: {
  project: { findMany: mocks.projects, findFirst: mocks.project },
  projectTask: { findMany: mocks.tasks, groupBy: mocks.done },
  projectMilestone: { findMany: mocks.milestones },
  projectTemplate: { findMany: mocks.templates, upsert: mocks.upsert },
  eventPlan: { findUnique: mocks.plan }, event: { findUnique: mocks.event },
  ticketType: { findMany: mocks.tickets }, room: { findMany: mocks.rooms },
  auditLog: { create: mocks.audit },
} }));
vi.mock('@/lib/logger', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/logger')>(),
  createLogger: (scope: string) => {
    mocks.logger(scope);
    return { error: (...args: unknown[]) => mocks.error(scope, ...args), warn: mocks.warn };
  },
}));
import { handleMcpRequest } from '@/lib/mcp-server';
import { BY_NAME } from '@/lib/mcp-tools/registry';

const ctx: McpAuthContext = { keyId: 'test-key', eventId: 'event-a', scopes: ['mcp'], role: 'event_admin' };
const system: McpAuthContext = { ...ctx, eventId: null, role: 'cos_admin' };
const names = ['list_projects', 'get_project', 'list_project_templates', 'get_event_plan'] as const;
const date = new Date('2027-01-02T03:04:05.000Z');
const listRow = { id: 'project-a', eventId: 'event-a', name: 'Launch', description: null, color: null, status: 'ACTIVE', createdAt: date, _count: { tasks: 2 }, extra: 'private' };
const projectRow = { id: 'project-a', eventId: 'event-a', name: 'Launch', description: null, status: 'ACTIVE', templateId: 'template-a', playbookAppliedAnchorAt: date, template: { itemsJson: ['private'] }, extra: 'private' };
const taskRow = { id: 'task-a', title: 'Prepare', description: null, status: 'DONE', priority: 'HIGH', assigneeClerkId: null, milestoneId: null, startAt: date, dueAt: null, completedAt: date, blockedReason: null, sortOrder: 1, tags: ['launch'], createdAt: date, playbookGenerated: true, sectionId: 'section-a', supersededById: 'task-b', sourceNumber: '1.1', section: { sectionNumber: '1', title: 'Start', extra: 'private' }, extra: 'private' };
const milestoneRow = { id: 'milestone-a', name: 'Ready', dueAt: date, status: 'OPEN', sortOrder: 1, playbookGenerated: true, extra: 'private' };
const expectedList = { projects: [{ id: 'project-a', name: 'Launch', description: null, color: null, status: 'ACTIVE', createdAt: '2027-01-02T03:04:05.000Z', taskCount: 2, doneTaskCount: 1 }] };
const expectedDetail = {
  project: { id: 'project-a', name: 'Launch', description: null, status: 'ACTIVE', templateId: 'template-a', playbookAppliedAnchorAt: '2027-01-02T03:04:05.000Z' },
  tasks: [{ id: 'task-a', title: 'Prepare', description: null, status: 'DONE', priority: 'HIGH', assigneeClerkId: null, milestoneId: null, startAt: '2027-01-02T03:04:05.000Z', dueAt: null, completedAt: '2027-01-02T03:04:05.000Z', blockedReason: null, sortOrder: 1, tags: ['launch'], createdAt: '2027-01-02T03:04:05.000Z', playbookGenerated: true, sectionId: 'section-a', supersededById: 'task-b', sourceNumber: '1.1', section: { sectionNumber: '1', title: 'Start' } }],
  milestones: [{ id: 'milestone-a', name: 'Ready', dueAt: '2027-01-02T03:04:05.000Z', status: 'OPEN', sortOrder: 1, playbookGenerated: true }],
};
function call(name: string, args: Record<string, unknown> = {}, auth = ctx) {
  return handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, auth);
}
async function success(name: string, args: Record<string, unknown> = {}, auth = ctx) {
  const response = await call(name, args, auth);
  expect(response.error).toBeUndefined();
  const result = response.result as { content: [{ type: string; text: string }] };
  expect(result.content).toHaveLength(1);
  expect(result.content[0].type).toBe('text');
  expect(mocks.audit.mock.calls).toStrictEqual([[{ data: {
    actorType: 'AGENT', actorId: 'test-key', action: 'MCP_TOOL_CALL', entityType: 'mcp_tool', entityId: name,
    diff: { eventId: auth.eventId ?? args.eventId, params: args, principalType: 'API_KEY' },
  } }]]);
  expect(mocks.upsert).not.toHaveBeenCalled();
  return JSON.parse(result.content[0].text);
}
async function failure(name: string, args: Record<string, unknown>, code: number, message: string, auth = ctx, hidden?: string) {
  const response = await call(name, args, auth);
  expect(response).toStrictEqual({ jsonrpc: '2.0', id: 1, error: { code, message } });
  if (hidden) expect(JSON.stringify(response)).not.toContain(hidden);
  expect(mocks.audit).not.toHaveBeenCalled();
  expect(mocks.upsert).not.toHaveBeenCalled();
}
function noReads() {
  for (const key of ['projects', 'project', 'tasks', 'milestones', 'done', 'templates', 'plan', 'event', 'tickets', 'rooms'] as const) expect(mocks[key]).not.toHaveBeenCalled();
}
beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.projects.mockImplementation(async ({ where }) => where.eventId === 'event-a' ? [listRow] : []);
  mocks.project.mockImplementation(async ({ where }) => where.id === 'project-a' && where.eventId === 'event-a' ? projectRow : null);
  mocks.tasks.mockResolvedValue([taskRow]);
  mocks.milestones.mockResolvedValue([milestoneRow]);
  mocks.done.mockResolvedValue([{ projectId: 'project-a', _count: { _all: 1 } }]);
  mocks.templates.mockResolvedValue([{ id: 'template-a', name: 'Playbook', description: null, itemsJson: [1, 2], extra: 'private' }]);
  mocks.plan.mockResolvedValue(null);
  mocks.event.mockResolvedValue({ id: 'event-a', totalCapacity: 100, venueId: null });
  mocks.tickets.mockResolvedValue([]);
});
describe('MCP project reads (#179)', () => {
  it('lists the exact project DTO and audits once', async () => {
    expect(await success('list_projects')).toStrictEqual(expectedList);
  });
  it('returns the exact detail DTO including superseded tasks', async () => {
    expect(await success('get_project', { projectId: 'project-a' })).toStrictEqual(expectedDetail);
  });
  it('reads templates without seeding, even on the first call', async () => {
    expect(await success('list_project_templates')).toStrictEqual({ templates: [{ id: 'template-a', name: 'Playbook', description: null, itemCount: 2 }] });
  });
  it('returns null for an authorized project without a plan', async () => {
    expect(await success('get_event_plan', { projectId: 'project-a' })).toStrictEqual({ plan: null });
  });
});

import { loadProjectList, loadProjectDetail, listProjectTemplates } from '@/lib/project-loaders';
import { toProjectListPage, toProjectDetailPage } from '@/lib/project-page-adapters';
import { listProjects, toMcpProjectList, toMcpProjectDetail, toMcpEventPlan } from '@/lib/mcp-tools/projects';
import { loadResolvedEventPlan } from '@/lib/event-plan-server';

const planRow = {
  id: 'plan-a', eventId: 'event-a', name: 'Launch plan', revision: 2, isOfRecord: true,
  ofRecordAt: date, ofRecordByClerkId: null, anchorAt: null, sourceKey: null, extra: 'private',
  sections: [
    { id: 'section-a', sectionNumber: '1', title: 'Start', prose: 'Prepare.', tablesJson: [{ headers: ['Item', 'Owner'], rows: [['Venue', 'Team'], ['Food', 'Staff']] }], extra: 'private' },
    { id: 'section-b', sectionNumber: '2', title: 'Finish', prose: '', tablesJson: [], extra: 'private' },
  ],
  figures: [
    { id: 'figure-a', key: 'capacity', label: 'Capacity', bindingJson: { kind: 'event_capacity' }, acknowledgedValue: 90,
      refs: [{ section: { id: 'section-a', sectionNumber: '1', title: 'Start' }, task: null }, { section: null, task: { id: 'task-a', title: 'Prepare' } }] },
    { id: 'figure-b', key: 'rooms', label: 'Rooms', bindingJson: { kind: 'capacity', day: 'monday' }, acknowledgedValue: null, refs: [] },
  ],
  documents: [
    { id: 'doc-a', title: 'Prospectus', kind: 'prospectus', url: 'https://example.test/plan', notes: 'private notes', generatedAt: date },
    { id: 'doc-b', title: 'Letter', kind: 'letter', url: null, notes: 'private notes', generatedAt: new Date('2027-01-01T00:00:00.000Z') },
  ],
};
const expectedPlan = { plan: {
  id: 'plan-a', name: 'Launch plan', revision: 2, isOfRecord: true,
  ofRecordAt: '2027-01-02T03:04:05.000Z', ofRecordByClerkId: null, anchorAt: null, sourceKey: null,
  sections: [
    { id: 'section-a', sectionNumber: '1', title: 'Start', prose: 'Prepare.', tables: [{ headers: ['Item', 'Owner'], rows: [['Venue', 'Team'], ['Food', 'Staff']] }] },
    { id: 'section-b', sectionNumber: '2', title: 'Finish', prose: '', tables: [] },
  ],
  figures: [
    { id: 'figure-a', key: 'capacity', label: 'Capacity', value: 100, unit: 'count', display: '100', staleState: 'stale', acknowledgedValue: 90, acknowledgedDisplay: '90',
      dependants: [{ kind: 'section', id: 'section-a', label: '§1 Start' }, { kind: 'task', id: 'task-a', label: 'Prepare' }], meta: null, unavailable: false },
    { id: 'figure-b', key: 'rooms', label: 'Rooms', value: null, unit: 'count', display: 'Workshop', staleState: 'unacked', acknowledgedValue: null, acknowledgedDisplay: '—',
      dependants: [], meta: 'Configure Monday rooms, or rebind this figure to all days.', unavailable: true },
  ],
  documents: [
    { id: 'doc-a', title: 'Prospectus', kind: 'prospectus', url: 'https://example.test/plan', generatedAt: '2027-01-02T03:04:05.000Z' },
    { id: 'doc-b', title: 'Letter', kind: 'letter', url: null, generatedAt: '2027-01-01T00:00:00.000Z' },
  ],
} };

describe('adapter parity and canonical query contract', () => {
  it('projects the same canonical list fixture into literal page and MCP objects', async () => {
    const data = await loadProjectList('event-a');
    expect(data.projects[0].createdAt).toBe(date);
    expect(data.projects[0]._count).toStrictEqual({ tasks: 2 });
    expect(data.doneByProject).toStrictEqual(new Map([['project-a', 1]]));
    expect(toProjectListPage(data)).toStrictEqual([{ id: 'project-a', name: 'Launch', description: null, color: null, status: 'ACTIVE', taskCount: 2, doneCount: 1 }]);
    expect(JSON.parse(JSON.stringify(toMcpProjectList(data, 50)))).toStrictEqual(expectedList);
    expect(mocks.projects.mock.calls).toStrictEqual([[{
      where: { eventId: 'event-a' }, orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
      select: { id: true, name: true, description: true, color: true, status: true, createdAt: true, _count: { select: { tasks: true } } },
    }]]);
    expect(mocks.done.mock.calls).toStrictEqual([[{ by: ['projectId'], where: { projectId: { in: ['project-a'] }, status: 'DONE' }, _count: { _all: true } }]]);
    expect(mocks.projects.mock.invocationCallOrder[0]).toBeLessThan(mocks.done.mock.invocationCallOrder[0]);
  });
  it('projects the same canonical detail fixture into literal page and MCP objects', async () => {
    const data = (await loadProjectDetail('event-a', 'project-a'))!;
    expect(data.tasks[0].createdAt).toBe(date);
    expect(data.project.playbookAppliedAnchorAt).toBe(date);
    expect(toProjectDetailPage(data)).toStrictEqual({
      project: { id: 'project-a', name: 'Launch', description: null, status: 'ACTIVE' },
      tasks: [{ id: 'task-a', title: 'Prepare', description: null, status: 'DONE', priority: 'HIGH', assigneeClerkId: null, milestoneId: null, startAt: '2027-01-02T03:04:05.000Z', dueAt: null, completedAt: '2027-01-02T03:04:05.000Z', blockedReason: null, sortOrder: 1, tags: ['launch'], createdAt: '2027-01-02T03:04:05.000Z', sectionId: 'section-a', sectionNumber: '1', sectionTitle: 'Start', supersededById: 'task-b', sourceNumber: '1.1' }],
      milestones: [{ id: 'milestone-a', name: 'Ready', dueAt: '2027-01-02T03:04:05.000Z', status: 'OPEN', sortOrder: 1 }],
    });
    expect(JSON.parse(JSON.stringify(toMcpProjectDetail(data)))).toStrictEqual(expectedDetail);
    expect(mocks.project.mock.calls).toStrictEqual([[{ where: { id: 'project-a', eventId: 'event-a' }, select: {
      id: true, name: true, description: true, status: true, templateId: true, playbookAppliedAnchorAt: true, template: { select: { itemsJson: true } },
    } }]]);
    expect(mocks.tasks.mock.calls).toStrictEqual([[{ where: { projectId: 'project-a' }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }], select: {
      id: true, title: true, description: true, status: true, priority: true, assigneeClerkId: true, milestoneId: true,
      startAt: true, dueAt: true, completedAt: true, blockedReason: true, sortOrder: true, tags: true, createdAt: true,
      playbookGenerated: true, sectionId: true, supersededById: true, sourceNumber: true, section: { select: { sectionNumber: true, title: true } },
    } }]]);
    expect(mocks.milestones.mock.calls).toStrictEqual([[{ where: { projectId: 'project-a' }, orderBy: [{ sortOrder: 'asc' }, { dueAt: 'asc' }], select: { id: true, name: true, dueAt: true, status: true, sortOrder: true, playbookGenerated: true } }]]);
    expect(mocks.project.mock.invocationCallOrder[0]).toBeLessThan(mocks.tasks.mock.invocationCallOrder[0]);
    expect(mocks.project.mock.invocationCallOrder[0]).toBeLessThan(mocks.milestones.mock.invocationCallOrder[0]);
  });
  it('keeps template mapping, name ordering and query count without dates', async () => {
    expect(await listProjectTemplates()).toStrictEqual([{ id: 'template-a', name: 'Playbook', description: null, itemCount: 2 }]);
    expect(mocks.templates.mock.calls).toStrictEqual([[{ orderBy: [{ name: 'asc' }], select: { id: true, name: true, description: true, itemsJson: true } }]]);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
  it('returns only the declared plan fields through the real loader', async () => {
    mocks.plan.mockResolvedValue(planRow);
    expect(await success('get_event_plan', { projectId: 'project-a' })).toStrictEqual(expectedPlan);
    expect(mocks.project.mock.calls).toStrictEqual([[{ where: { id: 'project-a', eventId: 'event-a' }, select: { id: true } }]]);
    expect(mocks.project.mock.invocationCallOrder[0]).toBeLessThan(mocks.plan.mock.invocationCallOrder[0]);
    expect(mocks.plan.mock.calls).toStrictEqual([[{ where: { projectId: 'project-a' }, include: {
      sections: { orderBy: { sortOrder: 'asc' } },
      figures: { include: { refs: { include: { section: { select: { id: true, title: true, sectionNumber: true } }, task: { select: { id: true, title: true } } } } } },
      documents: { orderBy: { generatedAt: 'desc' } },
    } }]]);
    expect(mocks.tasks).not.toHaveBeenCalled();
    expect(mocks.milestones).not.toHaveBeenCalled();
  });
  it('converts view-model string dates explicitly and checks runtime figure fields', async () => {
    mocks.plan.mockResolvedValue(planRow);
    const plan = (await loadResolvedEventPlan({ eventId: 'event-a', projectId: 'project-a' }))!;
    plan.ofRecordAt = '2027-01-02T04:04:05+01:00';
    expect(toMcpEventPlan(plan)).toStrictEqual(expectedPlan.plan);
    expect(() => toMcpEventPlan({ ...plan, figures: [{ ...plan.figures[0], meta: undefined } as typeof plan.figures[number]] })).toThrow('Invalid plan figure presentation');
  });
});

describe.each(names)('%s authorization, validation and audit', (name) => {
  it('advertises exactly the event-tier read inputs', () => {
    const tool = BY_NAME.get(name)!;
    expect(tool.tier).toBe('event'); expect(tool.write).toBe(false); expect(tool.noEventTarget).toBeUndefined();
    expect(Object.keys(tool.def.inputSchema.properties)).toStrictEqual(name === 'list_projects' ? ['eventId', 'limit'] : name === 'list_project_templates' ? ['eventId'] : ['eventId', 'projectId']);
    expect(tool.def.inputSchema.required ?? []).toStrictEqual(name === 'get_project' || name === 'get_event_plan' ? ['projectId'] : []);
  });
  it('rejects conflicting events before any query', async () => {
    await failure(name, { eventId: 'event-b', projectId: 'project-a' }, -32602, "eventId does not match this API key's event scope."); noReads();
  });
  it.each([undefined, null, ''])('requires a system-wide event target: %j', async (eventId) => {
    await failure(name, { eventId, projectId: 'project-a' }, -32602, 'eventId is required for this tool when using a system-wide key.', system); noReads();
  });
  it.each([null, '', 7, [], {}])('rejects a malformed explicit scoped event: %j', async (eventId) => {
    await failure(name, { eventId, projectId: 'project-a' }, -32000, 'Internal server error', ctx, 'Missing required parameter: eventId'); noReads();
  });
  it('refuses speaker administrators before any query', async () => {
    await failure(name, { projectId: 'project-a' }, -32003, 'This tool requires the Event Administrator role or higher.', { ...ctx, role: 'speaker_admin' }); noReads();
  });
  it.each([ctx, system])('allows an explicit same-event target for %j', async (auth) => {
    const expected = name === 'list_projects' ? expectedList : name === 'get_project' ? expectedDetail : name === 'get_event_plan' ? { plan: null } : { templates: [{ id: 'template-a', name: 'Playbook', description: null, itemCount: 2 }] };
    expect(await success(name, { eventId: 'event-a', projectId: 'project-a' }, auth)).toStrictEqual(expected);
  });
  it('sanitizes loader failures and logs only bounded original error metadata', async () => {
    const target = name === 'list_projects' ? mocks.projects : name === 'list_project_templates' ? mocks.templates : mocks.project;
    target.mockRejectedValueOnce(new TypeError('Prisma ProjectTask SELECT failed: private details'));
    await failure(name, { projectId: 'project-a' }, -32000, 'Internal server error', ctx, 'Project data unavailable');
    expect(mocks.error.mock.calls).toStrictEqual([['mcp-projects', 'Project data unavailable', undefined, { operation: name, errorType: 'TypeError' }]]);
  });
});

describe.each(['get_project', 'get_event_plan'])('%s project existence boundary', (name) => {
  it.each([undefined, null, '', 42, [], {}])('requires a project id before queries: %j', async (projectId) => {
    await failure(name, { projectId }, -32000, 'Internal server error', ctx, 'Missing required parameter: projectId'); noReads();
  });
  it.each(['unknown', 'project-b'])('does not distinguish unknown and cross-event projects: %s', async (projectId) => {
    // The fixture contains a foreign project, but only an event-scoped predicate may return it.
    mocks.project.mockImplementation(async ({ where }) => {
      if (where.id === 'project-b' && (!where.eventId || where.eventId === 'event-b')) return { ...projectRow, id: 'project-b', eventId: 'event-b' };
      return null;
    });
    await failure(name, { projectId }, -32000, 'Internal server error', ctx, 'Project not found');
    expect(mocks.project.mock.calls[0][0].where).toStrictEqual({ id: projectId, eventId: 'event-a' });
    for (const mock of [mocks.tasks, mocks.milestones, mocks.plan, mocks.event, mocks.tickets]) expect(mock).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
  });
});

describe('empty, malformed and limited project reads', () => {
  it.each(['50', 1.5, 0, -1, 201, null, '', false])('rejects invalid JSON limits before reading: %j', async (limit) => {
    await failure('list_projects', { limit }, -32000, 'Internal server error', ctx, 'Invalid limit: expected an integer from 1 to 200'); noReads();
  });
  it('rejects JavaScript NaN at the handler boundary', async () => {
    await expect(listProjects({ limit: NaN }, ctx, 'event-a')).rejects.toThrow('Invalid limit: expected an integer from 1 to 200'); noReads(); expect(mocks.audit).not.toHaveBeenCalled();
  });
  it('groups DONE counts even when the event has no projects', async () => {
    expect(await success('list_projects', {}, { ...ctx, eventId: 'event-b' })).toStrictEqual({ projects: [] });
    expect(mocks.done.mock.calls).toStrictEqual([[{ by: ['projectId'], where: { projectId: { in: [] }, status: 'DONE' }, _count: { _all: true } }]]);
  });
  it.each([undefined, 1, 200])('slices only after loading the ordered list: %j', async (limit) => {
    mocks.projects.mockResolvedValue(Array.from({ length: 201 }, () => listRow));
    expect(await success('list_projects', { limit })).toStrictEqual({ projects: Array.from({ length: limit ?? 50 }, () => expectedList.projects[0]) });
    expect(mocks.projects.mock.calls[0][0].take).toBeUndefined();
    expect(mocks.done.mock.calls[0][0].where.projectId.in).toHaveLength(201);
  });
  it('returns an empty template list with no seed write', async () => {
    mocks.templates.mockResolvedValue([]);
    expect(await success('list_project_templates')).toStrictEqual({ templates: [] });
  });
  it('returns empty tasks and milestones and null project provenance', async () => {
    mocks.project.mockResolvedValue({ ...projectRow, templateId: null, playbookAppliedAnchorAt: null });
    mocks.tasks.mockResolvedValue([]); mocks.milestones.mockResolvedValue([]);
    expect(await success('get_project', { projectId: 'project-a' })).toStrictEqual({ project: { id: 'project-a', name: 'Launch', description: null, status: 'ACTIVE', templateId: null, playbookAppliedAnchorAt: null }, tasks: [], milestones: [] });
  });
  it('maps null task sections and dates in both adapters', async () => {
    mocks.tasks.mockResolvedValue([{ ...taskRow, section: null, startAt: null, completedAt: null }]);
    mocks.milestones.mockResolvedValue([{ ...milestoneRow, dueAt: null }]);
    const data = (await loadProjectDetail('event-a', 'project-a'))!;
    expect(toProjectDetailPage(data).tasks[0]).toStrictEqual({ id: 'task-a', title: 'Prepare', description: null, status: 'DONE', priority: 'HIGH', assigneeClerkId: null, milestoneId: null, startAt: null, dueAt: null, completedAt: null, blockedReason: null, sortOrder: 1, tags: ['launch'], createdAt: '2027-01-02T03:04:05.000Z', sectionId: 'section-a', sectionNumber: null, sectionTitle: null, supersededById: 'task-b', sourceNumber: '1.1' });
    expect(await success('get_project', { projectId: 'project-a' })).toStrictEqual({
      project: expectedDetail.project,
      tasks: [{ id: 'task-a', title: 'Prepare', description: null, status: 'DONE', priority: 'HIGH', assigneeClerkId: null, milestoneId: null, startAt: null, dueAt: null, completedAt: null, blockedReason: null, sortOrder: 1, tags: ['launch'], createdAt: '2027-01-02T03:04:05.000Z', playbookGenerated: true, sectionId: 'section-a', supersededById: 'task-b', sourceNumber: '1.1', section: null }],
      milestones: [{ id: 'milestone-a', name: 'Ready', dueAt: null, status: 'OPEN', sortOrder: 1, playbookGenerated: true }],
    });
  });
  it('preserves malformed-table and malformed-binding success behavior', async () => {
    mocks.plan.mockResolvedValue({ ...planRow, sections: [{ ...planRow.sections[0], tablesJson: { invalid: true } }], figures: [{ ...planRow.figures[0], bindingJson: { kind: 'bad' } }] });
    expect(await success('get_event_plan', { projectId: 'project-a' })).toStrictEqual({ plan: {
      id: 'plan-a', name: 'Launch plan', revision: 2, isOfRecord: true, ofRecordAt: '2027-01-02T03:04:05.000Z', ofRecordByClerkId: null, anchorAt: null, sourceKey: null,
      sections: [{ id: 'section-a', sectionNumber: '1', title: 'Start', prose: 'Prepare.', tables: [] }], figures: [], documents: expectedPlan.plan.documents,
    } });
    expect(mocks.warn).toHaveBeenCalledOnce();
    expect(mocks.error).not.toHaveBeenCalled();
  });
  it.each(['plan', 'event', 'tickets', 'rooms'] as const)('sanitizes plan and live snapshot failures: %s', async (key) => {
    mocks.plan.mockResolvedValue(planRow);
    mocks.event.mockResolvedValue({ id: 'event-a', totalCapacity: 100, venueId: 'venue-a' });
    mocks[key].mockRejectedValueOnce(new Error('Prisma EventPlan internal table failure'));
    await failure('get_event_plan', { projectId: 'project-a' }, -32000, 'Internal server error', ctx, 'Project data unavailable');
    expect(mocks.error.mock.calls).toStrictEqual([['mcp-projects', 'Project data unavailable', undefined, { operation: 'get_event_plan', errorType: 'Error' }]]);
  });
  it('keeps the handler behind the read-only loader boundary', () => {
    const source = readFileSync('src/lib/mcp-tools/projects.ts', 'utf8');
    expect(source).not.toMatch(/(?:from\s*|import\s*\()['"]@\/lib\/db['"]/);
    expect(source).not.toContain('prisma.');
    expect(source).not.toContain('ensureAndListProjectTemplates');
  });
});

describe('ordered multi-row response sensitivity', () => {
  it('preserves project order and computes each count independently', async () => {
    mocks.projects.mockResolvedValue([listRow, { ...listRow, id: 'project-z', name: 'Wrap', status: 'ARCHIVED', createdAt: new Date('2027-01-01T00:00:00Z'), _count: { tasks: 0 } }]);
    expect(await success('list_projects')).toStrictEqual({ projects: [
      { id: 'project-a', name: 'Launch', description: null, color: null, status: 'ACTIVE', createdAt: '2027-01-02T03:04:05.000Z', taskCount: 2, doneTaskCount: 1 },
      { id: 'project-z', name: 'Wrap', description: null, color: null, status: 'ARCHIVED', createdAt: '2027-01-01T00:00:00.000Z', taskCount: 0, doneTaskCount: 0 },
    ] });
  });
  it('preserves task and milestone order rather than re-sorting by id', async () => {
    mocks.tasks.mockResolvedValue([{ ...taskRow, id: 'task-z' }, taskRow]);
    mocks.milestones.mockResolvedValue([{ ...milestoneRow, id: 'milestone-z' }, milestoneRow]);
    expect(await success('get_project', { projectId: 'project-a' })).toStrictEqual({
      project: expectedDetail.project,
      tasks: [
        { id: 'task-z', title: 'Prepare', description: null, status: 'DONE', priority: 'HIGH', assigneeClerkId: null, milestoneId: null, startAt: '2027-01-02T03:04:05.000Z', dueAt: null, completedAt: '2027-01-02T03:04:05.000Z', blockedReason: null, sortOrder: 1, tags: ['launch'], createdAt: '2027-01-02T03:04:05.000Z', playbookGenerated: true, sectionId: 'section-a', supersededById: 'task-b', sourceNumber: '1.1', section: { sectionNumber: '1', title: 'Start' } },
        { id: 'task-a', title: 'Prepare', description: null, status: 'DONE', priority: 'HIGH', assigneeClerkId: null, milestoneId: null, startAt: '2027-01-02T03:04:05.000Z', dueAt: null, completedAt: '2027-01-02T03:04:05.000Z', blockedReason: null, sortOrder: 1, tags: ['launch'], createdAt: '2027-01-02T03:04:05.000Z', playbookGenerated: true, sectionId: 'section-a', supersededById: 'task-b', sourceNumber: '1.1', section: { sectionNumber: '1', title: 'Start' } },
      ],
      milestones: [
        { id: 'milestone-z', name: 'Ready', dueAt: '2027-01-02T03:04:05.000Z', status: 'OPEN', sortOrder: 1, playbookGenerated: true },
        { id: 'milestone-a', name: 'Ready', dueAt: '2027-01-02T03:04:05.000Z', status: 'OPEN', sortOrder: 1, playbookGenerated: true },
      ],
    });
  });
  it('keeps template order and maps malformed stored items to zero', async () => {
    mocks.templates.mockResolvedValue([
      { id: 'template-z', name: 'Alpha', description: 'First', itemsJson: {} },
      { id: 'template-a', name: 'Beta', description: null, itemsJson: [1] },
    ]);
    expect(await success('list_project_templates')).toStrictEqual({ templates: [
      { id: 'template-z', name: 'Alpha', description: 'First', itemCount: 0 },
      { id: 'template-a', name: 'Beta', description: null, itemCount: 1 },
    ] });
  });
});
