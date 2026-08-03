/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #972 round-2 review, BLOCKER finding: `deleteUploadThingFiles` must not
 * log a resolved `UTApi.deleteFiles()` call as success without checking the
 * provider's real per-call `{success, deletedCount}` — the provider can
 * resolve successfully while reporting fewer deletions than requested
 * (partial failure), which the round-1 code silently treated as a full
 * success.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = {
  deleteFiles: vi.fn(),
};

vi.mock('uploadthing/server', () => ({
  UTApi: function UTApi(this: { deleteFiles: typeof mocks.deleteFiles }) {
    this.deleteFiles = mocks.deleteFiles;
  },
}));

import { deleteUploadThingFiles } from '@/lib/uploadthing-cleanup';

describe('deleteUploadThingFiles (round 2 BLOCKER — real per-call success)', () => {
  const originalToken = process.env.UPLOADTHING_TOKEN;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.UPLOADTHING_TOKEN = 'ut_test_token';
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('reports deleted:true only when the provider confirms every requested key', async () => {
    mocks.deleteFiles.mockResolvedValue({ success: true, deletedCount: 2 });
    const result = await deleteUploadThingFiles(['key_a', 'key_b']);
    expect(result).toEqual({ attempted: 2, deleted: true, orphanedKeys: [] });
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('treats a resolved call with a short deletedCount as a real failure, not success', async () => {
    // Provider resolves success:true but only actually removed 1 of 2 keys —
    // the exact partial-failure shape the round-1 code silently swallowed.
    mocks.deleteFiles.mockResolvedValue({ success: true, deletedCount: 1 });
    const result = await deleteUploadThingFiles(['key_a', 'key_b']);
    expect(result.deleted).toBe(false);
    expect(result.orphanedKeys).toEqual(['key_a', 'key_b']);
    expect(errorSpy).toHaveBeenCalledWith(
      'UploadThing cleanup reported incomplete deletion; orphaned keys:',
      'key_a,key_b',
      expect.stringContaining('deletedCount=1 of 2 requested')
    );
  });

  it('treats an explicit success:false as a real failure', async () => {
    mocks.deleteFiles.mockResolvedValue({ success: false, deletedCount: 0 });
    const result = await deleteUploadThingFiles(['key_a']);
    expect(result.deleted).toBe(false);
    expect(result.orphanedKeys).toEqual(['key_a']);
  });

  it('still catches a thrown provider error as a failure', async () => {
    mocks.deleteFiles.mockRejectedValue(new Error('network down'));
    const result = await deleteUploadThingFiles(['key_a']);
    expect(result.deleted).toBe(false);
    expect(result.orphanedKeys).toEqual(['key_a']);
    expect(errorSpy).toHaveBeenCalledWith(
      'UploadThing cleanup failed; orphaned keys:',
      'key_a',
      'network down'
    );
  });

  it('skips null/legacy keys without calling the provider', async () => {
    const result = await deleteUploadThingFiles([null, undefined, '  ']);
    expect(result).toEqual({ attempted: 0, deleted: true, orphanedKeys: [] });
    expect(mocks.deleteFiles).not.toHaveBeenCalled();
  });

  it('logs and skips cleanup when UPLOADTHING_TOKEN is unset', async () => {
    process.env.UPLOADTHING_TOKEN = '';
    const result = await deleteUploadThingFiles(['key_a']);
    expect(result).toEqual({
      attempted: 1,
      deleted: false,
      orphanedKeys: ['key_a'],
    });
    expect(mocks.deleteFiles).not.toHaveBeenCalled();
  });

  afterAll(() => {
    process.env.UPLOADTHING_TOKEN = originalToken;
  });
});
