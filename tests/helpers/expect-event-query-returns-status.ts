/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect } from 'vitest';

/**
 * The page query returns `Event.status` only when it uses `include` (scalars
 * come back with the relations), has no top-level `select` (a select drops
 * every scalar it does not name), and does not `omit` `status`.
 *
 * A missing query, a `select`, or `omit: { status: true }` fails. Nested
 * `select`s inside `include` are the relation shape and are not this check.
 */
export function expectQueryReturnsEventStatus(query: unknown): void {
  if (query == null || typeof query !== 'object') {
    expect.fail('event findUnique was not called with a query object');
  }
  const record = query as { include?: unknown; select?: unknown; omit?: unknown };
  expect(Object.prototype.hasOwnProperty.call(record, 'include')).toBe(true);
  expect(record.include).toBeTruthy();
  expect(Object.prototype.hasOwnProperty.call(record, 'select')).toBe(false);
  const omit = record.omit;
  if (omit == null) return;
  if (typeof omit !== 'object') {
    expect.fail('event query omit must be an object when present');
  }
  expect((omit as { status?: unknown }).status).not.toBe(true);
}
