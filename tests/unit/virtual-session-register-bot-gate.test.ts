/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #963 (BotID Phase 3) — registerForVirtualSession had no `assertNotBot()`
 * at all despite creating a registration and dispatching ESP work. Proves
 * the gate is wired in and short-circuits before any DB read/write.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  assertNotBot: vi.fn(),
  virtualSessionFindUnique: vi.fn(),
}));

vi.mock('@/lib/bot-protection', () => ({ assertNotBot: mocks.assertNotBot }));
vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEvent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    virtualSession: { findUnique: mocks.virtualSessionFindUnique },
  },
}));
vi.mock('@/lib/esp/webinar-registrant-dispatch', () => ({
  enqueueBeehiivRegistrantPush: vi.fn(),
}));
vi.mock('@/lib/activity-write-server', () => ({
  recordVirtualRegistrationActivity: vi.fn(),
}));
vi.mock('@/lib/virtual-link-only', () => ({
  isVirtualLinkOnlyMode: vi.fn().mockReturnValue(false),
}));

import { registerForVirtualSession } from '../../src/app/(public)/events/[eventSlug]/virtual/[sessionId]/actions';

const VALID_INPUT = { firstName: 'A', lastName: 'B', email: 'a@b.com' };

describe('registerForVirtualSession (#963 bot-classification gate)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertNotBot.mockResolvedValue({ ok: true });
    mocks.virtualSessionFindUnique.mockResolvedValue(null);
  });

  it('rejects a bot-classified request before any DB read', async () => {
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });

    const result = await registerForVirtualSession('vs-1', VALID_INPUT);

    expect(result).toEqual({ success: false, error: 'blocked' });
    expect(mocks.virtualSessionFindUnique).not.toHaveBeenCalled();
  });

  it('proceeds past the bot gate when BotID classifies the request as human', async () => {
    await registerForVirtualSession('vs-1', VALID_INPUT);

    expect(mocks.assertNotBot).toHaveBeenCalledTimes(1);
    expect(mocks.virtualSessionFindUnique).toHaveBeenCalled();
  });
});
