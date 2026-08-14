/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import 'server-only';

/**
 * Provider-side cleanup for UploadThing-hosted files (#972, cross-vendor
 * review findings 1–2). Database rows reference provider files by `fileKey`;
 * whenever a row is removed (single delete, task cascade-delete) or an upload
 * is rejected after the vendor already stored it, the provider copy must be
 * deleted too or it stays downloadable forever.
 *
 * Best-effort by design: the caller's domain mutation has already committed,
 * so cleanup failure must never fail the request — it is logged loudly with
 * the orphaned keys so an operator (or a future retry job) can reap them.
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
    // UTApi.deleteFiles only reports an AGGREGATE {success, deletedCount} —
    // it never identifies which specific keys failed (round 2 review,
    // BLOCKER). A resolved promise is NOT proof every key was deleted: the
    // provider can report `success: true` with `deletedCount` short of what
    // was requested (partial failure), and the prior code logged every
    // resolved call as success regardless. Only a `deletedCount` matching
    // every requested key counts as verified success; anything short is a
    // real, loudly-logged failure. Because the API gives no per-key
    // attribution, every requested key is reported as orphaned on a partial
    // or total failure — the caller (or a future reaper) must not assume
    // any specific subset actually succeeded.
    const result = await new UTApi().deleteFiles(valid);
    if (result.success && result.deletedCount === valid.length) {
      return { attempted: valid.length, deleted: true, orphanedKeys: [] };
    }
    // eslint-disable-next-line no-console -- spy-tested (#1322)
    console.error(
      'UploadThing cleanup reported incomplete deletion; orphaned keys:',
      valid.join(','),
      `provider reported success=${result.success} deletedCount=${result.deletedCount} of ${valid.length} requested`
    );
    return { attempted: valid.length, deleted: false, orphanedKeys: valid };
  } catch (error) {
    // eslint-disable-next-line no-console -- spy-tested (#1322)
    console.error(
      'UploadThing cleanup failed; orphaned keys:',
      valid.join(','),
      error instanceof Error ? error.message : 'unknown error'
    );
    return { attempted: valid.length, deleted: false, orphanedKeys: valid };
  }
}
