/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1264: MCP rate limit uses the authenticatedApi preset (fail-open on
 * limiter-backend outage). Auth already ran before the limiter, so a
 * monitoring failure must not 429/503 the whole MCP surface.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  resolveMcpAuth: vi.fn(),
  validateJsonRpc: vi.fn(),
  handleMcpRequest: vi.fn(),
}));

vi.mock('@/lib/mcp-auth', () => ({
  resolveMcpAuth: mocks.resolveMcpAuth,
}));

vi.mock('@/lib/mcp-server', () => ({
  validateJsonRpc: mocks.validateJsonRpc,
  handleMcpRequest: mocks.handleMcpRequest,
}));

import {
  _resetRateLimitForTests,
  _setRateLimitStoreForTests,
  RATE_LIMIT_PRESETS,
} from '@/lib/rate-limit';
import { POST } from '@/app/api/mcp/route';

const originalDisabled = process.env.RATE_LIMIT_DISABLED;
const originalEnabled = process.env.RATE_LIMIT_ENABLED;

function makeRequest(body: unknown = { jsonrpc: '2.0', id: 1, method: 'ping' }) {
  return new NextRequest('http://localhost/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer cos_test',
    },
    body: JSON.stringify(body),
  });
}

describe('POST /api/mcp rate limit (#1264)', () => {
  beforeEach(() => {
    _resetRateLimitForTests();
    delete process.env.RATE_LIMIT_DISABLED;
    process.env.RATE_LIMIT_ENABLED = 'true';
    vi.clearAllMocks();

    mocks.resolveMcpAuth.mockResolvedValue({
      keyId: 'key_mcp_principal_1',
      eventId: null,
      scopes: ['mcp'],
      role: 'cos_admin',
      principalType: 'API_KEY',
    });
    mocks.validateJsonRpc.mockImplementation((body: unknown) => body);
    mocks.handleMcpRequest.mockResolvedValue({
      jsonrpc: '2.0',
      id: 1,
      result: { ok: true },
    });
  });

  afterEach(() => {
    _resetRateLimitForTests();
    if (originalDisabled === undefined) delete process.env.RATE_LIMIT_DISABLED;
    else process.env.RATE_LIMIT_DISABLED = originalDisabled;
    if (originalEnabled === undefined) delete process.env.RATE_LIMIT_ENABLED;
    else process.env.RATE_LIMIT_ENABLED = originalEnabled;
  });

  it('uses authenticatedApi limit (60) in response headers under normal load', async () => {
    const res = await POST(makeRequest());
    expect(res.status).toBe(200);
    expect(res.headers.get('X-RateLimit-Limit')).toBe(
      String(RATE_LIMIT_PRESETS.authenticatedApi.limit)
    );
    expect(mocks.handleMcpRequest).toHaveBeenCalled();
  });

  it('allows an authenticated request when the limiter backend fails (fail-open)', async () => {
    // Guard: authenticatedApi must be fail-open. If this flag were false the
    // request would be denied with 503 and handleMcpRequest would not run.
    expect(RATE_LIMIT_PRESETS.authenticatedApi.failOpenOnBackendError).toBe(
      true
    );

    _setRateLimitStoreForTests({
      hit: async () => {
        throw new Error('simulated durable store outage');
      },
    });

    const res = await POST(makeRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ jsonrpc: '2.0', id: 1, result: { ok: true } });
    expect(mocks.handleMcpRequest).toHaveBeenCalledTimes(1);
    // Not the old fail-closed 429/503 path
    expect(res.status).not.toBe(429);
    expect(res.status).not.toBe(503);
  });

  it('still returns 429 when the principal is actually over the limit', async () => {
    const limit = RATE_LIMIT_PRESETS.authenticatedApi.limit;
    for (let i = 0; i < limit; i++) {
      const ok = await POST(makeRequest());
      expect(ok.status).toBe(200);
    }

    const blocked = await POST(makeRequest());
    const body = await blocked.json();

    expect(blocked.status).toBe(429);
    expect(body.error?.message).toMatch(/rate limit exceeded/i);
    // Over-limit denials should not invoke the handler
    expect(mocks.handleMcpRequest).toHaveBeenCalledTimes(limit);
  });
});
