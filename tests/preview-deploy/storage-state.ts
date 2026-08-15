/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Credential-bearing Playwright storage state belongs outside the repository,
 * test-results, and uploaded report paths.
 */
export function previewStorageStatePath(): string {
  return (
    process.env.PREVIEW_STORAGE_STATE_PATH ??
    join(tmpdir(), 'conference-os-preview-storage-state.json')
  );
}
