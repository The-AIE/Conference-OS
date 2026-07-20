/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import 'server-only';

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  parseSessionImageCatalog,
  type SessionImageCatalog,
} from './catalog-core';

let catalogPromise: Promise<SessionImageCatalog> | undefined;

async function readCatalog(): Promise<SessionImageCatalog> {
  const filename = path.join(
    process.cwd(),
    'docs',
    'session-images',
    'prompt-library.json'
  );
  const source = await readFile(filename, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch (error) {
    throw new Error(
      `Session-image catalog is not valid JSON: ${error instanceof Error ? error.message : 'unknown parse error'}`
    );
  }
  return parseSessionImageCatalog(parsed);
}

/** Lazily load and validate the source-controlled catalog on the server. */
export function loadSessionImageCatalog(): Promise<SessionImageCatalog> {
  catalogPromise ??= readCatalog();
  return catalogPromise;
}

export {
  DEFAULT_BATCH_PLAN_LIMIT,
  MAX_BATCH_PLAN_LIMIT,
  SESSION_IMAGE_CATALOG_SIZE,
  SESSION_IMAGE_FALLBACK_KEY,
  SESSION_IMAGE_SLOTS_PER_TRACK,
  SESSION_IMAGE_TRACKS,
  SessionImageCatalogValidationError,
  buildSessionImageBatchPlan,
  parseSessionImageCatalog,
  resolveSessionImageTrackKey,
} from './catalog-core';

export type {
  SessionImageBatchPlan,
  SessionImageBatchPlanOptions,
  SessionImageCatalog,
  SessionImagePromptSlot,
  SessionImageProviderRequestPlan,
  SessionImageTrackKey,
} from './catalog-core';
