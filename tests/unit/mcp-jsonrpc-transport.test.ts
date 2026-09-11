/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * MCP clients (Claude Code among them) open a session with
 * `initialize` at JSON-RPC id 0, then send `notifications/initialized`
 * with no id, then may GET the endpoint asking for an event stream.
 * The route rejected id 0 and the notification with 400, so those clients
 * could not connect at all.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type * as McpServer from '@/lib/mcp-server';

const mocks = vi.hoisted(() => ({
  resolveMcpAuth: vi.fn(),
  handleMcpRequest: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/mcp-auth', () => ({ resolveMcpAuth: mocks.resolveMcpAuth }));
vi.mock('@/lib/mcp-server', async (importOriginal) => {
  const actual = await importOriginal<typeof McpServer>();
  return { ...actual, handleMcpRequest: mocks.handleMcpRequest };
});

import { validateJsonRpc } from '@/lib/mcp-server';
import { GET, POST } from '@/app/api/mcp/route';

const originalDisabled = process.env.RATE_LIMIT_DISABLED;

function post(body: unknown) {
  return new NextRequest('http://localhost/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: 'Bearer cos_test',
    },
    body: JSON.stringify(body),
  });
}

describe('validateJsonRpc ids and notifications', () => {
  it('accepts id 0 and string ids as requests', () => {
    expect(validateJsonRpc({ jsonrpc: '2.0', id: 0, method: 'initialize' })).toEqual({
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
    });
    expect(validateJsonRpc({ jsonrpc: '2.0', id: 'abc', method: 'tools/list' })).toMatchObject({
      id: 'abc',
    });
  });

  it('treats a message without an id as a notification', () => {
    expect(
      validateJsonRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    ).toEqual({ notification: 'notifications/initialized' });
  });

  it.each([[null], [true], [{}], [[]]])('rejects id %j as an invalid request', (id) => {
    expect(validateJsonRpc({ jsonrpc: '2.0', id, method: 'tools/list' })).toEqual({
      error: {
        jsonrpc: '2.0',
        id: 0,
        error: { code: -32600, message: 'Invalid Request' },
      },
    });
  });

  it('still rejects a wrong version or a missing method', () => {
    expect(validateJsonRpc({ jsonrpc: '1.0', id: 1, method: 'x' })).toHaveProperty('error');
    expect(validateJsonRpc({ jsonrpc: '2.0', id: 1 })).toHaveProperty('error');
    expect(validateJsonRpc({ jsonrpc: '2.0' })).toHaveProperty('error');
  });
});

describe('POST /api/mcp session handshake', () => {
  beforeEach(() => {
    process.env.RATE_LIMIT_DISABLED = 'true';
    vi.clearAllMocks();
    mocks.resolveMcpAuth.mockResolvedValue({
      keyId: 'key_handshake',
      eventId: null,
      scopes: ['mcp'],
      role: 'event_admin',
      principalType: 'API_KEY',
    });
    mocks.handleMcpRequest.mockImplementation(async (request: { id: unknown }) => ({
      jsonrpc: '2.0',
      id: request.id,
      result: { ok: true },
    }));
  });

  afterEach(() => {
    if (originalDisabled === undefined) delete process.env.RATE_LIMIT_DISABLED;
    else process.env.RATE_LIMIT_DISABLED = originalDisabled;
  });

  it('answers initialize at id 0 and echoes the id', async () => {
    const res = await POST(post({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ jsonrpc: '2.0', id: 0, result: { ok: true } });
    expect(mocks.handleMcpRequest).toHaveBeenCalledTimes(1);
  });

  it('accepts notifications/initialized with 202 and no body', async () => {
    const res = await POST(post({ jsonrpc: '2.0', method: 'notifications/initialized' }));
    expect(res.status).toBe(202);
    expect(await res.text()).toBe('');
    expect(mocks.handleMcpRequest).not.toHaveBeenCalled();
  });
});

describe('GET /api/mcp', () => {
  it('returns 405 to a client asking for an event stream', async () => {
    const res = await GET(
      new NextRequest('http://localhost/api/mcp', {
        headers: { accept: 'text/event-stream' },
      }),
    );
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
  });

  it('still describes the endpoint to a plain GET', async () => {
    const res = await GET(new NextRequest('http://localhost/api/mcp'));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ name: 'Conference OS MCP Server' });
  });
});
