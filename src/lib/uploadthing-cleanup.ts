/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';

/**
 * Delete UploadThing provider files whenever a referenced database row is removed or a post-upload
 * rejection occurs, otherwise committed domain deletion leaves downloadable orphaned content.
 * Cleanup is best-effort after the domain mutation commits, so provider failure must not fail the
 * request but must log every orphaned key for operator or retry-job recovery.
 */

import { createLogger } from "@/lib/logger";
import { UTApi } from 'uploadthing/server';

const log = createLogger("lib-uploadthing-cleanup");

export function isUploadThingConfigured(): boolean {
  return Boolean(process.env.UPLOADTHING_TOKEN?.trim());
}

export type UploadThingCleanupResult = {
  attempted: number;
  deleted: boolean;
  /** Keys that could not be deleted (orphaned at the provider). */
  orphanedKeys: string[];
};

/**
 * Delete provider files by key. Null/empty keys (legacy rows created before
 * the fileKey column existed) are skipped silently.
 */
export async function deleteUploadThingFiles(
  keys: ReadonlyArray<string | null | undefined>
): Promise<UploadThingCleanupResult> {
  const valid = keys.filter(
    (k): k is string => typeof k === 'string' && k.trim().length > 0
  );
  if (valid.length === 0) {
    return { attempted: 0, deleted: true, orphanedKeys: [] };
  }
  if (!isUploadThingConfigured()) {
    log.error(
      'UploadThing cleanup skipped (UPLOADTHING_TOKEN unset); orphaned keys:',
      valid.join(',')
    );
    return { attempted: valid.length, deleted: false, orphanedKeys: valid };
  }
  try {
    // Treat UploadThing deletion as verified only when deletedCount equals every requested key because
    // a resolved call, even with success true, may represent a partial failure and the API provides no
    // per-key result. On any short count or failure, log loudly and report every requested key as
    // orphaned so callers and future reapers never assume which subset was removed.
    const result = await new UTApi().deleteFiles(valid);
    if (result.success && result.deletedCount === valid.length) {
      return { attempted: valid.length, deleted: true, orphanedKeys: [] };
    }
    // eslint-disable-next-line no-console -- incomplete cleanup is covered by a console spy
    console.error(
      'UploadThing cleanup reported incomplete deletion; orphaned keys:',
      valid.join(','),
      `provider reported success=${result.success} deletedCount=${result.deletedCount} of ${valid.length} requested`
    );
    return { attempted: valid.length, deleted: false, orphanedKeys: valid };
  } catch (error) {
    // eslint-disable-next-line no-console -- cleanup failure is covered by a console spy
    console.error(
      'UploadThing cleanup failed; orphaned keys:',
      valid.join(','),
      error instanceof Error ? error.message : 'unknown error'
    );
    return { attempted: valid.length, deleted: false, orphanedKeys: valid };
  }
}
