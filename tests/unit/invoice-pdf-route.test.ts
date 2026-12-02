/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Re-enable rate limiting for this suite (vitest defaults it off).
const _prevRateLimitDisabled = process.env.RATE_LIMIT_DISABLED;
process.env.RATE_LIMIT_DISABLED = 'false';
afterAll(() => {
  if (_prevRateLimitDisabled === undefined) delete process.env.RATE_LIMIT_DISABLED;
  else process.env.RATE_LIMIT_DISABLED = _prevRateLimitDisabled;
});


const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  renderInvoicePdf: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    ticketInvoice: {
      findUnique: mocks.findUnique,
    },
  },
}));

vi.mock('@/lib/invoice-pdf', () => ({
  renderInvoicePdf: mocks.renderInvoicePdf,
}));

import { GET } from '../../src/app/api/invoices/[token]/pdf/route';
import { __resetInvoicePdfRateLimitForTests } from '@/lib/rate-limit';
import { generateAccessToken } from '@/lib/access-token';

function makeRequest(ip = '203.0.113.10') {
  return new Request('https://events.example/api/invoices/tok/pdf', {
    headers: { 'x-forwarded-for': ip },
  });
}

const sampleInvoice = {
  number: 'INV-TEST-1',
  amountCents: 10000,
  currency: 'usd',
  issuedAt: new Date('2026-07-01T00:00:00Z'),
  dueAt: new Date('2026-07-31T00:00:00Z'),
  paidAt: null,
  ticketOrder: {
    billingCompany: 'Acme',
    billingContactName: 'Ada',
    billingAddress: '1 Main',
    purchaseOrderNumber: null,
    taxId: null,
    event: {
      name: 'Test Event',
      themePrimaryColor: '#335bb2',
    },
  },
};

describe('GET /api/invoices/[token]/pdf (#507)', () => {
  beforeEach(() => {
    vi.stubEnv('VERCEL', '');
    vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
    mocks.findUnique.mockReset();
    mocks.renderInvoicePdf.mockReset();
    __resetInvoicePdfRateLimitForTests();
    mocks.renderInvoicePdf.mockReturnValue(Buffer.from('%PDF-1.4 test\n%%EOF\n'));
  });

  it('looks up invoice by accessToken and returns PDF', async () => {
    const token = generateAccessToken();
    mocks.findUnique.mockResolvedValue(sampleInvoice);

    const res = await GET(makeRequest(), {
      params: Promise.resolve({ token }),
    });

    expect(res.status).toBe(200);
    expect(mocks.findUnique).toHaveBeenCalledWith({
      where: { accessToken: token },
      include: { ticketOrder: { include: { event: true } } },
    });
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
  });

  it('still resolves legacy cuid-shaped accessToken values', async () => {
    const legacyCuid = 'clxyz0123456789abcdefghij';
    mocks.findUnique.mockResolvedValue(sampleInvoice);

    const res = await GET(makeRequest('203.0.113.20'), {
      params: Promise.resolve({ token: legacyCuid }),
    });

    expect(res.status).toBe(200);
    expect(mocks.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { accessToken: legacyCuid } })
    );
  });

  it('returns 404 for unknown token', async () => {
    mocks.findUnique.mockResolvedValue(null);
    const res = await GET(makeRequest('203.0.113.30'), {
      params: Promise.resolve({ token: generateAccessToken() }),
    });
    expect(res.status).toBe(404);
  });

  it('rate-limits by IP after 20 requests in the window', async () => {
    mocks.findUnique.mockResolvedValue(null);
    const ip = '198.51.100.7';
    const token = generateAccessToken();

    for (let i = 0; i < 20; i += 1) {
      const res = await GET(makeRequest(ip), {
        params: Promise.resolve({ token }),
      });
      expect(res.status).toBe(404);
    }

    const limited = await GET(makeRequest(ip), {
      params: Promise.resolve({ token }),
    });
    expect(limited.status).toBe(429);
    const body = await limited.json();
    expect(body.error).toMatch(/too many requests/i);
    // DB not hit past the limit
    expect(mocks.findUnique).toHaveBeenCalledTimes(20);
  });

  it('does not share rate-limit budget across IPs', async () => {
    mocks.findUnique.mockResolvedValue(null);
    const token = generateAccessToken();
    for (let i = 0; i < 20; i += 1) {
      await GET(makeRequest('198.51.100.1'), {
        params: Promise.resolve({ token }),
      });
    }
    const other = await GET(makeRequest('198.51.100.2'), {
      params: Promise.resolve({ token }),
    });
    expect(other.status).toBe(404);
  });
});

afterEach(() => vi.unstubAllEnvs());
