/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { addressReadViolations, scanClientAddressReads } from './check-client-address.mjs';

test('only the exact shared resolver may read forwarding addresses', () => {
  assert.deepEqual(scanClientAddressReads(), []);
});

for (const source of [
  'h.get("x-forwarded-for")',
  'headers.get("X-Real-IP")',
  'req.headers["cf-connecting-ip"]',
  'h.get(`forwarded`)',
  'headers.get("true-client-ip")',
  'const name = "x-vercel-forwarded-for"; h.get(name)',
  'h.get("x-forwarded" + "-for")',
  'request.ip',
  'req["ip"]',
]) {
  test(`rejects a new address reader: ${source}`, () => {
    assert.equal(addressReadViolations('src/app/api/new/route.ts', source).length, 1);
    assert.equal(addressReadViolations('src/lib/client-address.ts', source).length, 0);
    assert.equal(addressReadViolations('src/lib/client-address-copy.ts', source).length, 1);
  });
}

test('ignores comments and unrelated forwarded host handling', () => {
  assert.deepEqual(addressReadViolations('src/lib/other.ts', '// x-forwarded-for\nh.get("x-forwarded-host")'), []);
});
