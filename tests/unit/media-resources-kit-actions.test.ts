/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  eventFindUnique: vi.fn(),
  eventUpdate: vi.fn(),
  fileCreate: vi.fn(),
  fileUpdateMany: vi.fn(),
  fileDeleteMany: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: {
      findUnique: mocks.eventFindUnique,
      update: mocks.eventUpdate,
    },
    mediaResourceFile: {
      create: mocks.fileCreate,
      updateMany: mocks.fileUpdateMany,
      deleteMany: mocks.fileDeleteMany,
    },
  },
}));

vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEvent: mocks.assertNotDemoEvent,
  DemoModeMutationError: class DemoModeMutationError extends Error {},
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

import {
  addMediaResourceFile,
  deleteMediaResourceFile,
  setMediaResourceFilePublished,
  updatePressKitBoilerplate,
} from '@/app/(admin)/organizer/events/[slug]/media/kit-actions';

describe('press-kit organizer actions (#793)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin_1');
    mocks.assertNotDemoEvent.mockResolvedValue(undefined);
    mocks.eventFindUnique.mockResolvedValue({
      id: 'evt_1',
      slug: 'test-conf',
    });
  });

  it('rejects a non-admin updating boilerplate', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('redirect unauthorized'));
    await expect(
      updatePressKitBoilerplate('test-conf', 'hello')
    ).resolves.toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'test-conf',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.eventUpdate).not.toHaveBeenCalled();
  });

  it('does not add a file when requireEventPermission denies', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('redirect unauthorized'));
    await expect(
      addMediaResourceFile('test-conf', {
        url: 'https://cdn.example/fact-sheet.pdf',
        filename: 'fact-sheet.pdf',
        kind: 'fact_sheet',
      })
    ).resolves.toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'test-conf',
    });
    expect(mocks.fileCreate).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it('does not publish a file when requireEventPermission denies', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('redirect unauthorized'));
    await expect(
      setMediaResourceFilePublished('test-conf', 'file_1', false)
    ).resolves.toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'test-conf',
    });
    expect(mocks.fileUpdateMany).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it('does not delete a file when requireEventPermission denies', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('redirect unauthorized'));
    await expect(deleteMediaResourceFile('test-conf', 'file_1')).resolves.toEqual({
      success: false,
      error: 'Unauthorized',
    });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'test-conf',
    });
    expect(mocks.fileDeleteMany).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it('saves boilerplate text', async () => {
    mocks.eventUpdate.mockResolvedValue({});
    const result = await updatePressKitBoilerplate(
      'test-conf',
      '  Press boilerplate.  '
    );
    expect(result).toEqual({ success: true });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'test-conf',
    });
    expect(mocks.eventUpdate).toHaveBeenCalledWith({
      where: { id: 'evt_1' },
      data: { pressKitBoilerplate: 'Press boilerplate.' },
    });
  });

  it('adds a published file with a validated URL', async () => {
    mocks.fileCreate.mockResolvedValue({ id: 'file_1' });
    const result = await addMediaResourceFile('test-conf', {
      url: 'https://cdn.example/fact-sheet.pdf',
      filename: 'fact-sheet.pdf',
      kind: 'fact_sheet',
    });
    expect(result).toEqual({ success: true, id: 'file_1' });
    expect(mocks.fileCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventId: 'evt_1',
        url: 'https://cdn.example/fact-sheet.pdf',
        filename: 'fact-sheet.pdf',
        kind: 'fact_sheet',
        isPublished: true,
      }),
      select: { id: true },
    });
  });

  it('rejects a non-https file URL', async () => {
    const result = await addMediaResourceFile('test-conf', {
      url: 'javascript:alert(1)',
      filename: 'x',
      kind: 'other',
    });
    expect(result.success).toBe(false);
    expect(mocks.fileCreate).not.toHaveBeenCalled();
  });

  it('hides a file by flipping isPublished', async () => {
    mocks.fileUpdateMany.mockResolvedValue({ count: 1 });
    const result = await setMediaResourceFilePublished(
      'test-conf',
      'file_1',
      false
    );
    expect(result.success).toBe(true);
    expect(mocks.fileUpdateMany).toHaveBeenCalledWith({
      where: { id: 'file_1', eventId: 'evt_1' },
      data: { isPublished: false },
    });
  });

  it('deletes a file scoped to the event', async () => {
    mocks.fileDeleteMany.mockResolvedValue({ count: 1 });
    const result = await deleteMediaResourceFile('test-conf', 'file_1');
    expect(result.success).toBe(true);
    expect(mocks.fileDeleteMany).toHaveBeenCalledWith({
      where: { id: 'file_1', eventId: 'evt_1' },
    });
  });
});
