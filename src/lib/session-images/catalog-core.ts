/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export const SESSION_IMAGE_TRACKS = [
  { key: 'keynote', name: 'Keynote' },
  { key: 'deep-thoughts', name: 'Deep Thoughts' },
  { key: 'ai-users', name: 'AI Users' },
  { key: 'ai-executives', name: 'AI Executives' },
  { key: 'case-study-demo', name: 'Case Study/Demo' },
  { key: 'governance-security', name: 'AI Governance, Security & Compliance' },
  { key: 'enterprise', name: 'AI in the Enterprise' },
  { key: 'ai-engineers', name: 'AI Engineers' },
  { key: 'ai-builders', name: 'AI Builders' },
  { key: 'workshop', name: 'Workshop' },
] as const;

export type SessionImageTrackKey = (typeof SESSION_IMAGE_TRACKS)[number]['key'];

export const SESSION_IMAGE_FALLBACK_KEY = 'fallback' as const;
export const SESSION_IMAGE_CATALOG_SIZE = 200;
export const SESSION_IMAGE_SLOTS_PER_TRACK = 20;
export const DEFAULT_BATCH_PLAN_LIMIT = 10;
export const MAX_BATCH_PLAN_LIMIT = 20;

const MAX_STYLE_SUFFIX_LENGTH = 1_000;
const MAX_PROMPT_LENGTH = 2_000;
const MAX_TRACK_NAME_LENGTH = 100;
const MAX_TRACK_KEY_LENGTH = 64;
const MAX_ID_LENGTH = 64;
const MAX_FILENAME_LENGTH = 100;

export interface SessionImagePromptSlot {
  readonly id: string;
  readonly track_key: SessionImageTrackKey;
  readonly track: string;
  readonly filename: string;
  readonly prompt: string;
}

export interface SessionImageCatalog {
  readonly palette: {
    readonly nebula_blue: string;
    readonly rocket_orange: string;
    readonly bg: string;
  };
  readonly style_suffix: string;
  readonly count: number;
  readonly images: readonly SessionImagePromptSlot[];
}

export interface SessionImageBatchPlanOptions {
  readonly trackKey?: SessionImageTrackKey;
  readonly offset?: number;
  readonly limit?: number;
}

export interface SessionImageProviderRequestPlan {
  readonly requestId: string;
  readonly idempotencyKey: string;
  readonly libraryId: string;
  readonly trackKey: SessionImageTrackKey;
  readonly trackName: string;
  readonly outputFilename: string;
  readonly prompt: string;
  readonly seed: number;
  readonly aspectRatio: '16:9';
  readonly resolution: '2K';
}

export interface SessionImageBatchPlan {
  readonly kind: 'session-image-generation-plan';
  readonly version: 1;
  readonly dryRun: true;
  readonly executionEnabled: false;
  readonly offset: number;
  readonly limit: number;
  readonly count: number;
  readonly totalMatchingSlots: number;
  readonly hasMore: boolean;
  readonly nextOffset: number | null;
  readonly requests: readonly SessionImageProviderRequestPlan[];
}

export class SessionImageCatalogValidationError extends Error {
  constructor(message: string) {
    super(`Invalid session-image catalog: ${message}`);
    this.name = 'SessionImageCatalogValidationError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new SessionImageCatalogValidationError(`${label} must be an object`);
  }
  return value;
}

function assertExactKeys(
  value: Record<string, unknown>,
  expectedKeys: readonly string[],
  label: string
) {
  const actual = Object.keys(value).sort();
  const expected = [...expectedKeys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new SessionImageCatalogValidationError(
      `${label} must contain exactly: ${expected.join(', ')}`
    );
  }
}

function requireBoundedString(
  value: unknown,
  label: string,
  { min = 1, max }: { min?: number; max: number }
): string {
  if (typeof value !== 'string' || value.length < min || value.length > max) {
    throw new SessionImageCatalogValidationError(
      `${label} must be a string between ${min} and ${max} characters`
    );
  }
  if (value.trim() !== value || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new SessionImageCatalogValidationError(
      `${label} must not contain surrounding whitespace or control characters`
    );
  }
  return value;
}

function requireInteger(value: unknown, label: string, min: number, max: number): number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw new SessionImageCatalogValidationError(
      `${label} must be an integer between ${min} and ${max}`
    );
  }
  return value as number;
}

function requireHexColor(value: unknown, label: string): string {
  const color = requireBoundedString(value, label, { max: 7 });
  if (!/^#[0-9a-f]{6}$/iu.test(color)) {
    throw new SessionImageCatalogValidationError(`${label} must be a six-digit hex color`);
  }
  return color;
}

function isSessionImageTrackKey(value: string): value is SessionImageTrackKey {
  return SESSION_IMAGE_TRACKS.some((track) => track.key === value);
}

/**
 * Validate the complete source-controlled catalog before returning a typed
 * value. The exact IDs are part of the durable library contract: generated
 * assets will eventually use them as idempotency keys after #88/#89 land.
 */
export function parseSessionImageCatalog(value: unknown): SessionImageCatalog {
  const root = requireRecord(value, 'root');
  assertExactKeys(root, ['palette', 'style_suffix', 'count', 'images'], 'root');

  const palette = requireRecord(root.palette, 'palette');
  assertExactKeys(palette, ['nebula_blue', 'rocket_orange', 'bg'], 'palette');
  const parsedPalette = {
    nebula_blue: requireHexColor(palette.nebula_blue, 'palette.nebula_blue'),
    rocket_orange: requireHexColor(palette.rocket_orange, 'palette.rocket_orange'),
    bg: requireHexColor(palette.bg, 'palette.bg'),
  };

  const styleSuffix = requireBoundedString(root.style_suffix, 'style_suffix', {
    min: 40,
    max: MAX_STYLE_SUFFIX_LENGTH,
  });
  const declaredCount = requireInteger(
    root.count,
    'count',
    SESSION_IMAGE_CATALOG_SIZE,
    SESSION_IMAGE_CATALOG_SIZE
  );
  if (!Array.isArray(root.images)) {
    throw new SessionImageCatalogValidationError('images must be an array');
  }
  if (root.images.length !== declaredCount) {
    throw new SessionImageCatalogValidationError(
      `images length ${root.images.length} does not match declared count ${declaredCount}`
    );
  }

  const trackByKey = new Map(SESSION_IMAGE_TRACKS.map((track) => [track.key, track]));
  const seenIds = new Set<string>();
  const seenFilenames = new Set<string>();
  const counts = new Map<SessionImageTrackKey, number>(
    SESSION_IMAGE_TRACKS.map((track) => [track.key, 0])
  );

  const images = root.images.map((rawImage, index): SessionImagePromptSlot => {
    const label = `images[${index}]`;
    const image = requireRecord(rawImage, label);
    assertExactKeys(image, ['id', 'track_key', 'track', 'filename', 'prompt'], label);

    const id = requireBoundedString(image.id, `${label}.id`, { max: MAX_ID_LENGTH });
    const trackKey = requireBoundedString(image.track_key, `${label}.track_key`, {
      max: MAX_TRACK_KEY_LENGTH,
    });
    if (!isSessionImageTrackKey(trackKey)) {
      throw new SessionImageCatalogValidationError(`${label}.track_key is not canonical`);
    }
    const trackDefinition = trackByKey.get(trackKey);
    if (!trackDefinition) {
      throw new SessionImageCatalogValidationError(`${label}.track_key is not registered`);
    }

    const track = requireBoundedString(image.track, `${label}.track`, {
      max: MAX_TRACK_NAME_LENGTH,
    });
    if (track !== trackDefinition.name) {
      throw new SessionImageCatalogValidationError(
        `${label}.track must be ${trackDefinition.name} for ${trackKey}`
      );
    }

    const filename = requireBoundedString(image.filename, `${label}.filename`, {
      max: MAX_FILENAME_LENGTH,
    });
    if (filename !== `${id}.png`) {
      throw new SessionImageCatalogValidationError(
        `${label}.filename must be ${id}.png`
      );
    }

    const prompt = requireBoundedString(image.prompt, `${label}.prompt`, {
      min: styleSuffix.length + 20,
      max: MAX_PROMPT_LENGTH,
    });
    if (!prompt.endsWith(styleSuffix)) {
      throw new SessionImageCatalogValidationError(
        `${label}.prompt must end with the locked style_suffix`
      );
    }

    if (seenIds.has(id)) {
      throw new SessionImageCatalogValidationError(`duplicate image id: ${id}`);
    }
    if (seenFilenames.has(filename)) {
      throw new SessionImageCatalogValidationError(`duplicate image filename: ${filename}`);
    }
    seenIds.add(id);
    seenFilenames.add(filename);
    counts.set(trackKey, (counts.get(trackKey) ?? 0) + 1);

    return { id, track_key: trackKey, track, filename, prompt };
  });

  const expectedIds = new Set(
    SESSION_IMAGE_TRACKS.flatMap((track) =>
      Array.from(
        { length: SESSION_IMAGE_SLOTS_PER_TRACK },
        (_, index) => `${track.key}-${String(index + 1).padStart(2, '0')}`
      )
    )
  );
  for (const track of SESSION_IMAGE_TRACKS) {
    const count = counts.get(track.key) ?? 0;
    if (count !== SESSION_IMAGE_SLOTS_PER_TRACK) {
      throw new SessionImageCatalogValidationError(
        `${track.key} must contain exactly ${SESSION_IMAGE_SLOTS_PER_TRACK} slots, found ${count}`
      );
    }
  }
  for (const expectedId of expectedIds) {
    if (!seenIds.has(expectedId)) {
      throw new SessionImageCatalogValidationError(`missing stable image id: ${expectedId}`);
    }
  }
  for (const id of seenIds) {
    if (!expectedIds.has(id)) {
      throw new SessionImageCatalogValidationError(`unexpected image id: ${id}`);
    }
  }

  return {
    palette: parsedPalette,
    style_suffix: styleSuffix,
    count: declaredCount,
    images,
  };
}

function normalizeTrackLabel(value: string): string {
  return value
    .normalize('NFKD')
    .toLowerCase()
    .replace(/&/gu, ' and ')
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim()
    .replace(/\s+/gu, ' ');
}

const TRACK_ALIASES = new Map<string, SessionImageTrackKey>([
  ...SESSION_IMAGE_TRACKS.flatMap(
    (track) =>
      [
        [normalizeTrackLabel(track.key), track.key],
        [normalizeTrackLabel(track.name), track.key],
      ] as const
  ),
  ['closing keynote', 'keynote'],
  ['opening keynote', 'keynote'],
  ['keynotes', 'keynote'],
  ['workshops', 'workshop'],
  ['ai governance security compliance', 'governance-security'],
  ['governance security compliance', 'governance-security'],
  ['ai enterprise', 'enterprise'],
]);

/** Resolve real event track labels and SessionType fallbacks to catalog keys. */
export function resolveSessionImageTrackKey(
  trackName?: string | null,
  sessionType?: string | null
): SessionImageTrackKey | typeof SESSION_IMAGE_FALLBACK_KEY {
  if (trackName) {
    const match = TRACK_ALIASES.get(normalizeTrackLabel(trackName));
    if (match) return match;
  }

  const normalizedType = sessionType?.trim().toUpperCase();
  if (normalizedType === 'KEYNOTE') return 'keynote';
  if (normalizedType === 'WORKSHOP') return 'workshop';
  return SESSION_IMAGE_FALLBACK_KEY;
}

function stableSeed(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Produce a generic, deterministic request plan only. This function has no
 * provider client, network access, environment reads, storage, or persistence.
 */
export function buildSessionImageBatchPlan(
  catalog: SessionImageCatalog,
  options: SessionImageBatchPlanOptions = {}
): SessionImageBatchPlan {
  const limit = options.limit ?? DEFAULT_BATCH_PLAN_LIMIT;
  const offset = options.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BATCH_PLAN_LIMIT) {
    throw new RangeError(`limit must be an integer between 1 and ${MAX_BATCH_PLAN_LIMIT}`);
  }
  if (!Number.isInteger(offset) || offset < 0 || offset > SESSION_IMAGE_CATALOG_SIZE) {
    throw new RangeError(`offset must be an integer between 0 and ${SESSION_IMAGE_CATALOG_SIZE}`);
  }
  if (options.trackKey && !isSessionImageTrackKey(options.trackKey)) {
    throw new RangeError(`trackKey is not canonical: ${options.trackKey}`);
  }

  const trackOrder = new Map(SESSION_IMAGE_TRACKS.map((track, index) => [track.key, index]));
  const candidates = catalog.images
    .filter((image) => !options.trackKey || image.track_key === options.trackKey)
    .toSorted((left, right) => {
      const byTrack =
        (trackOrder.get(left.track_key) ?? Number.MAX_SAFE_INTEGER) -
        (trackOrder.get(right.track_key) ?? Number.MAX_SAFE_INTEGER);
      return byTrack || left.id.localeCompare(right.id);
    });
  const selected = candidates.slice(offset, offset + limit);
  const nextOffset = offset + selected.length;
  const hasMore = nextOffset < candidates.length;

  return {
    kind: 'session-image-generation-plan',
    version: 1,
    dryRun: true,
    executionEnabled: false,
    offset,
    limit,
    count: selected.length,
    totalMatchingSlots: candidates.length,
    hasMore,
    nextOffset: hasMore ? nextOffset : null,
    requests: selected.map((image) => ({
      requestId: `session-image:${image.id}:v1`,
      idempotencyKey: `conference-os/session-images/v1/${image.id}`,
      libraryId: image.id,
      trackKey: image.track_key,
      trackName: image.track,
      outputFilename: image.filename,
      prompt: image.prompt,
      seed: stableSeed(image.id),
      aspectRatio: '16:9',
      resolution: '2K',
    })),
  };
}
