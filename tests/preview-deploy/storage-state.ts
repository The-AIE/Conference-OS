/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
