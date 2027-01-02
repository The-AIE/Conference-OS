/**
 * Copyright (c) 2027 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleMcpRequest } from '@/lib/mcp-server';
import { checkPublishedProgram } from '../../plugins/conference-os-admin/skills/cos-admin-program/check-published.mjs';

const mock = vi.hoisted(() => ({ event: vi.fn(), sessions: vi.fn(), audit: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: {
  event: { findUnique: mock.event }, session: { findMany: mock.sessions },
  auditLog: { create: mock.audit },
} }));

const target = { eventId: 'event-a', slug: 'spring-show' };
const session = {
  id: 'first', title: 'Untrusted title', speakerName: 'Taylor Chen', room: { name: 'Hall', floor: '1' },
  startTime: new Date('2027-03-01T13:00:00Z'), endTime: new Date('2027-03-01T15:00:00Z'),
};

// Use the packaged helper against the real MCP dispatcher and published-only query.
async function request(method: string, params = {}) {
  const response = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method, params }, {
    keyId: 'fixture', eventId: target.eventId, role: 'event_admin', scopes: ['mcp'],
  });
  if (response.error) throw new Error(response.error.message);
  return response.result;
}
const client = {
  listTools: () => request('tools/list'),
  callTool: vi.fn((params) => request('tools/call', params)),
};

beforeEach(() => {
  vi.clearAllMocks();
  mock.event.mockResolvedValue({ id: target.eventId, slug: target.slug });
  mock.sessions.mockResolvedValue([session]);
});

describe('staff published program check (#967)', () => {
  it('flags every overlapping pair, includes nested intervals, and leaves touching endpoints alone', async () => {
    mock.sessions.mockResolvedValue([
      { ...session, id: 'later', speakerName: 'Other', startTime: '2027-03-01T14:00:00Z' },
      session,
      { ...session, id: 'early', speakerName: ' tAYLOR   chen ', endTime: '2027-03-01T09:00:00-05:00' },
    ]);
    const result = await checkPublishedProgram(client, target);
    expect(result).toMatchObject({
      coverage: 'published-only', href: '/organizer/events/spring-show/schedule', checked: 3,
      conflicts: [
        { sessions: ['first', 'early'], room: true, speaker: true, proposal: 'change-time' },
        { sessions: ['first', 'later'], room: true, speaker: false, proposal: 'change-room' },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/Untrusted title|Taylor Chen/i);
    expect(client.callTool.mock.calls.map(([arg]) => arg)).toEqual([
      { name: 'get_event_info', arguments: { eventId: target.eventId } },
      { name: 'list_sessions', arguments: { eventId: target.eventId } },
    ]);
    expect(mock.sessions).toHaveBeenCalledWith(expect.objectContaining({
      where: { eventId: target.eventId, isPublished: true },
    }));
    expect(mock.audit).toHaveBeenCalledTimes(2);
  });

  it('distinguishes floors and still catches a speaker with an unassigned room', async () => {
    mock.sessions.mockResolvedValue([
      session, { ...session, id: 'other', room: { name: 'Hall', floor: '2' }, speakerName: null },
      { ...session, id: 'remote', room: null },
    ]);
    const result = await checkPublishedProgram(client, target);
    expect(result.conflicts).toEqual([
      { sessions: ['first', 'remote'], room: false, speaker: true, proposal: 'change-time' },
    ]);
    expect(result.missingRoom).toEqual(['remote']);
    expect(result.missingSpeaker).toEqual(['other']);
  });

  it('counts invalid and duplicate records without giving a clean result', async () => {
    mock.sessions.mockResolvedValue([
      session, session, { ...session, id: 'bad', startTime: 'tomorrow' },
      { ...session, id: 'zero', endTime: session.startTime }, null,
    ]);
    expect(await checkPublishedProgram(client, target)).toMatchObject({
      coverage: 'partial', checked: 1, skipped: 4, conflicts: [],
    });
  });

  it('limits large batches and explicitly discloses truncation', async () => {
    mock.sessions.mockResolvedValue(Array.from({ length: 15 }, (_, i) => ({ ...session, id: String(i) })));
    const result = await checkPublishedProgram(client, target);
    expect(result).toMatchObject({ coverage: 'partial', truncated: true, checked: 15 });
    expect(result.conflicts).toHaveLength(100);
  });

  it('treats an unspecified floor as a possible match and rejects timezone-free times', async () => {
    mock.sessions.mockResolvedValue([
      session, { ...session, id: 'second', room: { name: 'hall', floor: null }, speakerName: 'Other' },
      { ...session, id: 'unknown-time', startTime: '2027-03-01T13:00:00' },
    ]);
    expect(await checkPublishedProgram(client, target)).toMatchObject({
      coverage: 'partial', skipped: 1, conflicts: [{ room: true, speaker: false }],
    });
  });

  it('distinguishes an empty published schedule from a missing read', async () => {
    mock.sessions.mockResolvedValue([]);
    expect(await checkPublishedProgram(client, target)).toMatchObject({ coverage: 'empty', checked: 0 });
    await expect(checkPublishedProgram({ ...client, listTools: async () => ({ tools: [] }) }, target))
      .rejects.toThrow('Cannot read published schedule');
    expect(mock.sessions).toHaveBeenCalledTimes(1);
  });

  it('checks event scope and slug before reading any sessions', async () => {
    for (const options of [{ ...target, eventId: 'other' }, { ...target, slug: 'wrong' }, { ...target, slug: '..' }]) {
      await expect(checkPublishedProgram(client, options)).rejects.toThrow();
    }
    expect(mock.sessions).not.toHaveBeenCalled();
  });

  it('rejects foreign records and malformed read results without echoing provider messages', async () => {
    mock.sessions.mockResolvedValue([{ ...session, eventId: 'foreign' }]);
    await expect(checkPublishedProgram(client, target)).rejects.toThrow('Cannot read published schedule');
    for (const response of [{ isError: true }, { content: [{ type: 'text', text: 'private' }] }]) {
      client.callTool.mockResolvedValueOnce(response);
      await expect(checkPublishedProgram(client, target)).rejects.toThrow('Cannot read published schedule');
    }
  });
});
