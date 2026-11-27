/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it } from 'vitest';
import { proofTarget, runProof } from '../integration/data-subject-proof-helpers';

it('rejects driver destination overrides before opening a client', () => {
  const url = 'postgresql://proof@127.0.0.1/dsar_coverage_proof';
  expect(proofTarget(url).hostname).toBe('127.0.0.1');
  for (const suffix of ['?host=remote.invalid', '?hostaddr=8.8.8.8', '?dbname=production', '?database=production']) {
    expect(() => proofTarget(url + suffix)).toThrow(/options/);
  }
  expect(() => proofTarget(url.replace('127.0.0.1', 'remote.invalid'))).toThrow(/loopback/);
  expect(() => proofTarget(url.replace('dsar_coverage_proof', 'production'))).toThrow(/dedicated/);
});

it('attempts all cleanup and closes even when proof, cleanup, and closing fail', async () => {
  const calls: string[] = [];
  const original = new Error('original proof failure');
  const cleanup = new Error('cleanup failed');
  const close = new Error('close failed');
  const result = runProof(async () => { throw original; }, [
    async () => { calls.push('delete audit'); throw cleanup; },
    async () => { calls.push('delete domain'); },
  ], [
    async () => { calls.push('disconnect'); throw close; },
    async () => { calls.push('end'); },
  ]).catch(error => error);
  expect((await result).errors).toEqual([original, cleanup, close]);
  expect(calls).toEqual(['delete audit', 'delete domain', 'disconnect', 'end']);
});
