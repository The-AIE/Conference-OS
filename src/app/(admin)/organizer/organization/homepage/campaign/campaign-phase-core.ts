/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { normalizeOptionalHttpUrl } from '@/lib/url-validation';

/** Keep this aligned with the public campaign reader's defensive limits. */
export const CAMPAIGN_PHASE_ADMIN_MAX_ROWS = 100;

const MAX_ID_LENGTH = 200;
const MAX_KEY_LENGTH = 200;
const MAX_LABEL_LENGTH = 200;
const MAX_CTA_TEXT_LENGTH = 200;
const MAX_HREF_LENGTH = 2_048;
const MAX_TIMESTAMP_LENGTH = 64;
const MAX_HOMEPAGE_KEYS = 100;
const ROOT_KEYS = new Set(['organizationId', 'eventId', 'snapshot', 'rows']);
const SNAPSHOT_KEYS = new Set(['id', 'updatedAt']);
const ROW_KEYS = new Set([
  'id',
  'key',
  'label',
  'startsAt',
  'ctaText',
  'ctaHref',
  'altText',
  'altHref',
  'showKeys',
  'hideKeys',
  'updatedAt',
]);
const SAFE_HOMEPAGE_ANCHOR = /^\/?#[^\u0000-\u0020\u007f/?#]+$/u;

export interface CampaignPhaseSnapshotRow {
  id: string;
  updatedAt: string;
}

export interface CampaignPhaseAdminRow {
  id: string | null;
  key: string;
  label: string;
  startsAt: string;
  ctaText: string | null;
  ctaHref: string | null;
  altText: string | null;
  altHref: string | null;
  showKeys: string[];
  hideKeys: string[];
  updatedAt: string | null;
}

export interface CampaignPhaseSaveInput {
  organizationId: string;
  eventId: string;
  snapshot: CampaignPhaseSnapshotRow[];
  rows: CampaignPhaseAdminRow[];
}

export interface CampaignPhaseValidationContext {
  eventSlug: string;
  homepageKeys: readonly string[];
}

export type CampaignPhaseValidationResult =
  | { ok: true; value: CampaignPhaseSaveInput }
  | { ok: false; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isBoundedIdentifier(value: unknown, maxLength = MAX_ID_LENGTH): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    value.trim() === value
  );
}

function isExactIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_TIMESTAMP_LENGTH) {
    return false;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

function boundedTrimmedText(
  value: unknown,
  label: string,
  maxLength: number,
): { ok: true; value: string } | { ok: false; message: string } {
  if (typeof value !== 'string') {
    return { ok: false, message: `Every campaign phase needs a valid ${label}.` };
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) {
    return {
      ok: false,
      message: `Every campaign phase needs a ${label} between 1 and ${maxLength} characters.`,
    };
  }
  return { ok: true, value: trimmed };
}

function optionalTrimmedText(
  value: unknown,
  label: string,
): { ok: true; value: string | null } | { ok: false; message: string } {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value !== 'string') {
    return { ok: false, message: `${label} must be text.` };
  }
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > MAX_CTA_TEXT_LENGTH) {
    return {
      ok: false,
      message: `${label} must be ${MAX_CTA_TEXT_LENGTH} characters or fewer.`,
    };
  }
  return { ok: true, value: trimmed };
}

function normalizeCampaignHref(
  value: unknown,
  eventSlug: string,
  label: string,
): { ok: true; value: string | null } | { ok: false; message: string } {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value !== 'string') {
    return { ok: false, message: `${label} destination must be a URL or homepage anchor.` };
  }
  const href = value.trim();
  if (!href) return { ok: true, value: null };
  if (href.length > MAX_HREF_LENGTH) {
    return { ok: false, message: `${label} destination is too long.` };
  }
  if (SAFE_HOMEPAGE_ANCHOR.test(href)) return { ok: true, value: href };

  const localDestinations = new Set([
    `/events/${eventSlug}/register`,
    `/events/${eventSlug}/schedule`,
    `/events/${eventSlug}/cfp`,
  ]);
  if (localDestinations.has(href)) return { ok: true, value: href };
  if (href.startsWith('/')) {
    return {
      ok: false,
      message: `${label} destination must use this featured event's supported public route.`,
    };
  }

  try {
    const normalized = normalizeOptionalHttpUrl(href, {
      label: `${label} URL`,
      maxLength: MAX_HREF_LENGTH,
    });
    if (!normalized?.startsWith('https://')) {
      return { ok: false, message: `${label} URL must use HTTPS.` };
    }
    return { ok: true, value: normalized };
  } catch {
    return {
      ok: false,
      message: `${label} destination must be a safe public HTTPS URL, homepage anchor, or supported event route.`,
    };
  }
}

function normalizeHomepageKeys(
  value: unknown,
  label: string,
  knownKeys: ReadonlySet<string>,
): { ok: true; value: string[] } | { ok: false; message: string } {
  if (!Array.isArray(value) || value.length > MAX_HOMEPAGE_KEYS) {
    return { ok: false, message: `${label} homepage keys must be a bounded list.` };
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const key of value) {
    if (!isBoundedIdentifier(key, MAX_KEY_LENGTH)) {
      return { ok: false, message: `${label} homepage keys must be valid.` };
    }
    if (!knownKeys.has(key)) {
      return { ok: false, message: `${label} contains an unknown homepage key.` };
    }
    if (seen.has(key)) {
      return { ok: false, message: `${label} homepage keys must be unique.` };
    }
    seen.add(key);
    result.push(key);
  }
  return { ok: true, value: result };
}

function invalid(message: string): CampaignPhaseValidationResult {
  return { ok: false, message };
}

function validateCampaignPhaseSaveInputUnsafe(
  input: unknown,
  context: CampaignPhaseValidationContext,
): CampaignPhaseValidationResult {
  if (!isRecord(input) || Object.keys(input).some((key) => !ROOT_KEYS.has(key))) {
    return invalid('Invalid campaign phase payload.');
  }
  if (!isBoundedIdentifier(input.organizationId)) return invalid('Invalid organization.');
  if (!isBoundedIdentifier(input.eventId)) return invalid('Invalid featured event.');
  if (!Array.isArray(input.snapshot) || input.snapshot.length > CAMPAIGN_PHASE_ADMIN_MAX_ROWS) {
    return invalid('Campaign phase snapshot must be a bounded list.');
  }
  if (!Array.isArray(input.rows) || input.rows.length > CAMPAIGN_PHASE_ADMIN_MAX_ROWS) {
    return invalid(`A campaign can contain at most ${CAMPAIGN_PHASE_ADMIN_MAX_ROWS} phases.`);
  }

  const snapshot: CampaignPhaseSnapshotRow[] = [];
  const snapshotIds = new Set<string>();
  for (const candidate of input.snapshot) {
    if (!isRecord(candidate) || Object.keys(candidate).some((key) => !SNAPSHOT_KEYS.has(key))) {
      return invalid('Invalid campaign phase snapshot.');
    }
    if (!isBoundedIdentifier(candidate.id) || !isExactIsoTimestamp(candidate.updatedAt)) {
      return invalid('Every snapshot row needs a valid id and version timestamp.');
    }
    if (snapshotIds.has(candidate.id)) return invalid('Snapshot ids must be unique.');
    snapshotIds.add(candidate.id);
    snapshot.push({ id: candidate.id, updatedAt: candidate.updatedAt });
  }

  const knownHomepageKeys = new Set(context.homepageKeys);
  const ids = new Set<string>();
  const keys = new Set<string>();
  const rows: CampaignPhaseAdminRow[] = [];

  for (const candidate of input.rows) {
    if (!isRecord(candidate) || Object.keys(candidate).some((key) => !ROW_KEYS.has(key))) {
      return invalid('Invalid campaign phase row.');
    }
    let id: string | null;
    let updatedAt: string | null;
    if (candidate.id === null && candidate.updatedAt === null) {
      id = null;
      updatedAt = null;
    } else if (
      isBoundedIdentifier(candidate.id) &&
      isExactIsoTimestamp(candidate.updatedAt)
    ) {
      id = candidate.id;
      updatedAt = candidate.updatedAt;
    } else {
      return invalid(
        candidate.id === null
          ? 'A new phase cannot include a version timestamp.'
          : 'Every existing phase needs a valid id and version timestamp.',
      );
    }
    if (id !== null && updatedAt !== null) {
      if (!snapshotIds.has(id)) {
        return invalid('Every existing phase must be present in the loaded snapshot.');
      }
      const snapshotRow = snapshot.find((row) => row.id === id);
      if (snapshotRow?.updatedAt !== updatedAt) {
        return invalid('Existing phase versions must match the loaded snapshot.');
      }
      if (ids.has(id)) return invalid('Campaign phase ids must be unique.');
      ids.add(id);
    }

    const key = boundedTrimmedText(candidate.key, 'key', MAX_KEY_LENGTH);
    if (!key.ok) return invalid(key.message);
    if (keys.has(key.value)) return invalid('Campaign phase keys must be unique.');
    keys.add(key.value);

    const label = boundedTrimmedText(candidate.label, 'label', MAX_LABEL_LENGTH);
    if (!label.ok) return invalid(label.message);
    if (!isExactIsoTimestamp(candidate.startsAt)) {
      return invalid('Every campaign phase needs a valid activation date and time.');
    }

    const ctaText = optionalTrimmedText(candidate.ctaText, 'Primary CTA text');
    if (!ctaText.ok) return invalid(ctaText.message);
    const ctaHref = normalizeCampaignHref(candidate.ctaHref, context.eventSlug, 'Primary CTA');
    if (!ctaHref.ok) return invalid(ctaHref.message);
    if ((ctaText.value === null) !== (ctaHref.value === null)) {
      return invalid('Primary CTA must include both text and destination, or neither.');
    }

    const altText = optionalTrimmedText(candidate.altText, 'Secondary CTA text');
    if (!altText.ok) return invalid(altText.message);
    const altHref = normalizeCampaignHref(candidate.altHref, context.eventSlug, 'Secondary CTA');
    if (!altHref.ok) return invalid(altHref.message);
    if ((altText.value === null) !== (altHref.value === null)) {
      return invalid('Secondary CTA must include both text and destination, or neither.');
    }

    const showKeys = normalizeHomepageKeys(candidate.showKeys, 'Show', knownHomepageKeys);
    if (!showKeys.ok) return invalid(showKeys.message);
    const hideKeys = normalizeHomepageKeys(candidate.hideKeys, 'Hide', knownHomepageKeys);
    if (!hideKeys.ok) return invalid(hideKeys.message);
    if (showKeys.value.some((homepageKey) => hideKeys.value.includes(homepageKey))) {
      return invalid('A homepage section cannot be both shown and hidden in one phase.');
    }

    rows.push({
      id,
      key: key.value,
      label: label.value,
      startsAt: candidate.startsAt,
      ctaText: ctaText.value,
      ctaHref: ctaHref.value,
      altText: altText.value,
      altHref: altHref.value,
      showKeys: showKeys.value,
      hideKeys: hideKeys.value,
      updatedAt,
    });
  }

  return {
    ok: true,
    value: {
      organizationId: input.organizationId,
      eventId: input.eventId,
      snapshot,
      rows,
    },
  };
}

/** Parse a Server Action payload as hostile input and fail closed. */
export function validateCampaignPhaseSaveInput(
  input: unknown,
  context: CampaignPhaseValidationContext,
): CampaignPhaseValidationResult {
  try {
    return validateCampaignPhaseSaveInputUnsafe(input, context);
  } catch {
    return invalid('Invalid campaign phase payload.');
  }
}

/** Read only the bounded identifiers needed to enter the scoped transaction. */
export function readCampaignPhaseSaveTarget(
  input: unknown,
): { organizationId: string; eventId: string } | null {
  try {
    if (!isRecord(input)) return null;
    if (!isBoundedIdentifier(input.organizationId) || !isBoundedIdentifier(input.eventId)) {
      return null;
    }
    return { organizationId: input.organizationId, eventId: input.eventId };
  } catch {
    return null;
  }
}

/**
 * Campaign phases are ordered by startsAt in the existing storage model.
 * Moving a row therefore swaps the adjacent rows and their activation times.
 */
export function moveCampaignPhaseRow(
  rows: readonly CampaignPhaseAdminRow[],
  index: number,
  direction: -1 | 1,
): CampaignPhaseAdminRow[] {
  const target = index + direction;
  if (index < 0 || index >= rows.length || target < 0 || target >= rows.length) {
    return rows.map((row) => ({ ...row, showKeys: [...row.showKeys], hideKeys: [...row.hideKeys] }));
  }
  const next = rows.map((row) => ({
    ...row,
    showKeys: [...row.showKeys],
    hideKeys: [...row.hideKeys],
  }));
  const source = next[index]!;
  const destination = next[target]!;
  const sourceStartsAt = source.startsAt;
  source.startsAt = destination.startsAt;
  destination.startsAt = sourceStartsAt;
  [next[index], next[target]] = [destination, source];
  return next;
}
