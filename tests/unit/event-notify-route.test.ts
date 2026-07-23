/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  update: vi.fn(),
  checkDemoEventBySlug: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: {
      findUnique: mocks.findUnique,
      update: mocks.update,
    },
  },
}));

vi.mock('@/lib/demo-mode-guard', () => ({
  checkDemoEventBySlug: mocks.checkDemoEventBySlug,
}));

import { POST } from '../../src/app/api/events/[eventSlug]/notify/route';

function makeRequest(body: unknown) {
  return new NextRequest('https://events.example/api/events/ata-2027/notify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/events/[eventSlug]/notify (#26)', () => {
  beforeEach(() => {
    mocks.findUnique.mockReset();
    mocks.update.mockReset();
    mocks.checkDemoEventBySlug.mockReset();
    mocks.checkDemoEventBySlug.mockResolvedValue({ rejected: false });
  });

  it('stores save-the-date emails for COMING_SOON events', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'evt_1',
      earlyAccessEmails: [],
      status: 'COMING_SOON',
      cfpOpen: false,
    });
    mocks.update.mockResolvedValue({});

    const res = await POST(makeRequest({ email: 'Ada@Example.COM' }), {
      params: Promise.resolve({ eventSlug: 'ata-2027' }),
    });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.kind).toBe('save_the_date');
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: 'evt_1' },
      data: { earlyAccessEmails: { push: 'ada@example.com' } },
    });
  });

  it('stores cfp interest with prefix when CFP is closed', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'evt_1',
      earlyAccessEmails: ['other@example.com'],
      status: 'PUBLISHED',
      cfpOpen: false,
    });
    mocks.update.mockResolvedValue({});

    const res = await POST(
      makeRequest({ email: 'speaker@example.com', kind: 'cfp_interest' }),
      { params: Promise.resolve({ eventSlug: 'ata-2027' }) }
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.kind).toBe('cfp_interest');
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: 'evt_1' },
      data: { earlyAccessEmails: { push: 'cfp:speaker@example.com' } },
    });
  });

  it('rejects cfp interest when CFP is already open', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'evt_1',
      earlyAccessEmails: [],
      status: 'PUBLISHED',
      cfpOpen: true,
    });

    const res = await POST(
      makeRequest({ email: 'speaker@example.com', kind: 'cfp_interest' }),
      { params: Promise.resolve({ eventSlug: 'ata-2027' }) }
    );
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.error).toMatch(/already open/i);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('returns alreadyRegistered without double-pushing', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'evt_1',
      earlyAccessEmails: ['cfp:speaker@example.com'],
      status: 'COMING_SOON',
      cfpOpen: false,
    });

    const res = await POST(
      makeRequest({ email: 'speaker@example.com', kind: 'cfp_interest' }),
      { params: Promise.resolve({ eventSlug: 'ata-2027' }) }
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.alreadyRegistered).toBe(true);
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
