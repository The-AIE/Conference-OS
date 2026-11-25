/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #2307 — People query must not turn Next.js redirect() into a banner
 * string, and a demo-mode rejection must be a read-only result rather
 * than an application error message.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireAdminOrDemoEvent: vi.fn(),
  requireEventPermission: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  eventFindUnique: vi.fn(),
  registrationCount: vi.fn(),
  registrationFindMany: vi.fn(),
  savedSegmentCreate: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
  requireAdminOrDemoEvent: mocks.requireAdminOrDemoEvent,
}));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    registration: {
      count: mocks.registrationCount,
      findMany: mocks.registrationFindMany,
    },
    savedSegment: {
      create: mocks.savedSegmentCreate,
    },
  },
}));

vi.mock('@/lib/demo-mode-guard', () => {
  class DemoModeMutationError extends Error {
    readonly demoMode = true as const;
    readonly status = 403 as const;
    constructor(message = 'Mutations are not permitted in Demo Mode.') {
      super(message);
      this.name = 'DemoModeMutationError';
    }
  }
  return {
    DemoModeMutationError,
    assertNotDemoEvent: mocks.assertNotDemoEvent,
  };
});

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

import { DemoModeMutationError } from '@/lib/demo-mode-guard';
import {
  createSegmentAction,
  deleteSegmentAction,
  previewSegmentCountAction,
  pushSegmentToCrmAction,
  querySegmentMatchesAction,
  updateSegmentAction,
} from '../../src/app/(admin)/organizer/events/[slug]/segments/actions';

const definition = {
  op: 'and' as const,
  conditions: [{ field: 'status' as const, op: 'eq' as const, value: 'CONFIRMED' }],
};

/** Same shape redirect() throws (message NEXT_REDIRECT plus digest). */
function redirectError(url = '/sign-in'): Error {
  const error = new Error('NEXT_REDIRECT');
  (error as { digest?: string }).digest = `NEXT_REDIRECT;replace;${url};307;`;
  return error;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin_1');
  mocks.requireAdminOrDemoEvent.mockResolvedValue({
    mode: 'admin',
    readOnly: false,
  });
  mocks.assertNotDemoEvent.mockResolvedValue(undefined);
  mocks.eventFindUnique.mockResolvedValue({
    id: 'event_1',
    slug: 'ai-space-jam',
  });
  mocks.registrationCount.mockResolvedValue(4);
  mocks.registrationFindMany.mockResolvedValue([]);
  mocks.savedSegmentCreate.mockResolvedValue({ id: 'seg_1' });
});

describe('segment actions rethrow redirect() (#2307)', () => {
  it('querySegmentMatchesAction propagates redirect() instead of returning NEXT_REDIRECT', async () => {
    mocks.requireAdmin.mockRejectedValue(redirectError('/sign-in'));

    await expect(
      querySegmentMatchesAction('ai-space-jam', 'event_1', definition, 1)
    ).rejects.toMatchObject({
      digest: expect.stringContaining('NEXT_REDIRECT;replace;/sign-in;307;'),
    });
  });

  it('previewSegmentCountAction propagates redirect()', async () => {
    mocks.requireAdmin.mockRejectedValue(redirectError('/unauthorized'));

    await expect(
      previewSegmentCountAction('ai-space-jam', 'event_1', definition)
    ).rejects.toMatchObject({
      digest: expect.stringContaining('NEXT_REDIRECT;replace;/unauthorized;307;'),
    });
  });

  it('createSegmentAction propagates redirect()', async () => {
    mocks.requireAdmin.mockRejectedValue(redirectError('/sign-in'));

    await expect(
      createSegmentAction('ai-space-jam', 'event_1', {
        name: 'VIP',
        definition,
      })
    ).rejects.toMatchObject({
      digest: expect.stringContaining('NEXT_REDIRECT'),
    });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.savedSegmentCreate).not.toHaveBeenCalled();
  });

  it('updateSegmentAction propagates redirect()', async () => {
    mocks.requireAdmin.mockRejectedValue(redirectError('/sign-in'));

    await expect(
      updateSegmentAction('ai-space-jam', 'seg_1', {
        name: 'VIP',
        definition,
      })
    ).rejects.toMatchObject({
      digest: expect.stringContaining('NEXT_REDIRECT'),
    });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'ai-space-jam',
    });
    expect(mocks.savedSegmentCreate).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it('deleteSegmentAction propagates redirect()', async () => {
    mocks.requireAdmin.mockRejectedValue(redirectError('/sign-in'));

    await expect(
      deleteSegmentAction('ai-space-jam', 'seg_1')
    ).rejects.toMatchObject({
      digest: expect.stringContaining('NEXT_REDIRECT'),
    });
  });

  it('pushSegmentToCrmAction propagates redirect()', async () => {
    mocks.requireAdmin.mockRejectedValue(redirectError('/sign-in'));

    await expect(
      pushSegmentToCrmAction('ai-space-jam', 'seg_1')
    ).rejects.toMatchObject({
      digest: expect.stringContaining('NEXT_REDIRECT'),
    });
  });
});

describe('segment reads in demo preview (#2307)', () => {
  it('querySegmentMatchesAction loads matches for a demo reader and does not call requireAdmin', async () => {
    mocks.requireAdminOrDemoEvent.mockResolvedValue({
      mode: 'demo',
      readOnly: true,
    });
    mocks.requireAdmin.mockRejectedValue(redirectError());

    const result = await querySegmentMatchesAction(
      'ai-space-jam',
      'event_1',
      definition,
      1
    );

    expect(result.success).toBe(true);
    expect(result.count).toBe(4);
    expect(result.error).toBeUndefined();
    expect(mocks.requireEventPermission).not.toHaveBeenCalled();
    expect(mocks.requireAdmin).not.toHaveBeenCalled();
    expect(mocks.registrationCount).toHaveBeenCalled();
  });

  it('previewSegmentCountAction counts for a demo reader', async () => {
    mocks.requireAdminOrDemoEvent.mockResolvedValue({
      mode: 'demo',
      readOnly: true,
    });
    mocks.requireAdmin.mockRejectedValue(redirectError());
    mocks.registrationCount.mockResolvedValue(9);

    const result = await previewSegmentCountAction(
      'ai-space-jam',
      'event_1',
      definition
    );

    expect(result).toEqual({ success: true, count: 9 });
    expect(mocks.requireEventPermission).not.toHaveBeenCalled();
    expect(mocks.requireAdmin).not.toHaveBeenCalled();
  });
});

describe('segment writes reject demo mode as read-only (#2307)', () => {
  it('createSegmentAction returns readOnly for a demo session and does not insert', async () => {
    mocks.requireAdminOrDemoEvent.mockResolvedValue({
      mode: 'demo',
      readOnly: true,
    });
    mocks.requireAdmin.mockRejectedValue(redirectError());

    const result = await createSegmentAction('ai-space-jam', 'event_1', {
      name: 'VIP',
      definition,
    });

    expect(result).toEqual({ success: false, readOnly: true });
    expect(mocks.requireEventPermission).not.toHaveBeenCalled();
    expect(mocks.savedSegmentCreate).not.toHaveBeenCalled();
  });

  it('createSegmentAction returns readOnly when the event is demoMode', async () => {
    mocks.assertNotDemoEvent.mockRejectedValue(new DemoModeMutationError());

    const result = await createSegmentAction('ai-space-jam', 'event_1', {
      name: 'VIP',
      definition,
    });

    expect(result).toEqual({ success: false, readOnly: true });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.savedSegmentCreate).not.toHaveBeenCalled();
  });

  it('deleteSegmentAction returns readOnly for a demo session', async () => {
    mocks.requireAdminOrDemoEvent.mockResolvedValue({
      mode: 'demo',
      readOnly: true,
    });
    mocks.requireAdmin.mockRejectedValue(redirectError());

    const result = await deleteSegmentAction('ai-space-jam', 'seg_1');

    expect(result).toEqual({ success: false, readOnly: true });
    expect(mocks.requireEventPermission).not.toHaveBeenCalled();
  });

  it('pushSegmentToCrmAction returns readOnly for a demo session', async () => {
    mocks.requireAdminOrDemoEvent.mockResolvedValue({
      mode: 'demo',
      readOnly: true,
    });
    mocks.requireAdmin.mockRejectedValue(redirectError());

    const result = await pushSegmentToCrmAction('ai-space-jam', 'seg_1');

    expect(result).toEqual({ success: false, readOnly: true });
    expect(mocks.requireEventPermission).not.toHaveBeenCalled();
  });
});
