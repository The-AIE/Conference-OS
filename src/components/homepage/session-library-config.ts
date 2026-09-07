/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

import { prisma } from '@/lib/db';

const MAX_ID_LENGTH = 200;
const MAX_EVENT_SLUG_LENGTH = 200;
const SAFE_ID = /^[A-Za-z0-9_-]+$/u;
const SAFE_EVENT_SLUG = /^[a-z0-9_-]+$/u;

export const MAX_SESSION_LIBRARY_LIMIT = 100;

export interface SessionLibraryConfig {
  eventSlug: string;
  limit: number;
}

export type SessionLibraryEventResolver = (
  eventSlug: string,
) => Promise<string | null>;

const MISSING = Symbol('missing-own-data-property');

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyBoundedString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLength ? trimmed : null;
}

function readOwnDataProperty(
  value: object,
  key: PropertyKey,
): unknown | typeof MISSING {
  try {
    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
      return MISSING;
    }
    return descriptor.value;
  } catch {
    return MISSING;
  }
}

function normalizeEventSlug(value: unknown): string | null {
  const slug = nonEmptyBoundedString(value, MAX_EVENT_SLUG_LENGTH)?.toLowerCase();
  return slug && SAFE_EVENT_SLUG.test(slug) ? slug : null;
}

function readExactId(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const id = nonEmptyBoundedString(readOwnDataProperty(value, 'id'), MAX_ID_LENGTH);
  return id && SAFE_ID.test(id) ? id : null;
}

/** Read the intentionally small portable config without inventing defaults. */
export function parseSessionLibraryConfig(
  config: unknown,
): SessionLibraryConfig | null {
  try {
    if (!isRecord(config)) return null;
    const eventSlug = normalizeEventSlug(readOwnDataProperty(config, 'eventSlug'));
    const limit = readOwnDataProperty(config, 'limit');
    if (
      !eventSlug ||
      typeof limit !== 'number' ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > MAX_SESSION_LIBRARY_LIMIT
    ) {
      return null;
    }
    return Object.freeze({ eventSlug, limit });
  } catch {
    return null;
  }
}

/**
 * Establish the deployment's exact organization boundary before resolving a
 * portable event slug. Event has no organization foreign key because each
 * ConferenceOS deployment/database owns exactly one Organization; if that
 * invariant is missing or ambiguous, no global Event row is safe to expose.
 */
export async function createSessionLibraryEventResolver(
  orgId: unknown,
): Promise<SessionLibraryEventResolver | null> {
  const boundedOrgId = nonEmptyBoundedString(orgId, MAX_ID_LENGTH);
  if (!boundedOrgId || !SAFE_ID.test(boundedOrgId)) return null;

  const organizations = await prisma.organization.findMany({
    select: { id: true },
    take: 2,
  });
  if (
    !Array.isArray(organizations) ||
    organizations.length !== 1 ||
    readExactId(organizations[0]) !== boundedOrgId
  ) {
    return null;
  }

  return async (eventSlug: string): Promise<string | null> => {
    if (normalizeEventSlug(eventSlug) !== eventSlug) return null;
    const matches = await prisma.event.findMany({
      where: { slug: eventSlug },
      select: { id: true, slug: true },
      take: 2,
    });
    if (
      !Array.isArray(matches) ||
      matches.length !== 1 ||
      !isRecord(matches[0])
    ) {
      return null;
    }
    const id = readExactId(matches[0]);
    const slug = readOwnDataProperty(matches[0], 'slug');
    return id && slug === eventSlug ? id : null;
  };
}
