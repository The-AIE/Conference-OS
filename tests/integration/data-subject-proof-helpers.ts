/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from 'node:assert/strict';

export function proofTarget(url: string): URL {
  const target = new URL(url);
  assert.ok(['postgresql:', 'postgres:'].includes(target.protocol), 'Use PostgreSQL');
  // pg accepts destination overrides in query parameters, ahead of URL fields.
  assert.equal(target.search, '', 'Proof URL must not contain driver options');
  assert.equal(target.hostname, '127.0.0.1', 'Use disposable loopback PostgreSQL');
  assert.equal(target.pathname, '/dsar_coverage_proof', 'Use the dedicated proof database');
  return target;
}

export async function runProof(proof: () => Promise<void>, cleanup: Array<() => Promise<unknown>>, close: Array<() => Promise<unknown>>) {
  const errors: unknown[] = [];
  const attempt = async (tasks: Array<() => Promise<unknown>>) => {
    const results = await Promise.allSettled(tasks.map(task => Promise.resolve().then(task)));
    for (const result of results) if (result.status === 'rejected') errors.push(result.reason);
  };
  try { await proof(); } catch (error) { errors.push(error); }
  try { await attempt(cleanup); }
  finally { await attempt(close); }
  if (errors.length) {
    throw new AggregateError(errors, 'DSAR proof failed; original failure precedes cleanup failures');
  }
}
