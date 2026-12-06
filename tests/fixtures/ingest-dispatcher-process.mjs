/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from 'node:assert/strict';
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';

const mode = process.argv[2];
const sharedSlot = Symbol.for('undici.globalDispatcher.1');
const originalFetch = globalThis.fetch;
if (mode === 'no-prior') {
  assert.equal(globalThis[sharedSlot], undefined);
  // Exercise the initialization boundary before node:http loads Node's own
  // undici. No package agent may be left behind in the shared slot.
  await import('../../src/lib/ingest-undici.ts');
  assert.equal(globalThis[sharedSlot], undefined);
}
const http = await import('node:http');
const previous = globalThis[sharedSlot];
const lookups = [];
const requests = [];

const server = http.createServer((req, res) => {
  requests.push({ url: req.url, host: req.headers.host });
  if (req.url === '/redirect') {
    res.writeHead(302, { location: `http://127.0.0.1:${server.address().port}/blocked` });
  }
  res.end('pinned-body');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
// Every connection stays local, even when the unprotected control goes direct.
dns.lookup = (hostname, options, callback) => {
  lookups.push(hostname);
  assert.equal(hostname, 'public-host.example');
  callback(null, options.all ? [{ address: '127.0.0.1', family: 4 }] : '127.0.0.1', 4);
};
syncBuiltinESMExports();

const port = server.address().port;
const unrelatedUrl = `http://public-host.example:${port}/unrelated`;
const pinnedUrl = `http://pinned-host.invalid:${port}/asset.png`;

async function assertProxyFailure() {
  await assert.rejects(fetch(unrelatedUrl), (error) => {
    assert.equal(error.cause?.code, 'ECONNREFUSED');
    assert.equal(error.cause?.address, '127.0.0.1');
    assert.equal(error.cause?.port, Number(new URL(process.env.HTTP_PROXY).port));
    return true;
  });
  assert.deepEqual(requests, []);
  assert.deepEqual(lookups, []);
}

try {
  if (mode !== 'no-prior') {
    assert.equal(previous?.constructor.name, 'EnvHttpProxyAgent');
    await assertProxyFailure();
  }

  if (mode === 'unprotected-control') {
    await import('undici');
    assert.notEqual(globalThis[sharedSlot], previous);
    assert.equal(globalThis[sharedSlot].constructor.name, 'Dispatcher1Wrapper');
    const response = await fetch(unrelatedUrl);
    assert.equal(await response.text(), 'pinned-body');
    assert.equal(requests.length, 1);
    assert.deepEqual(lookups, ['public-host.example']);
  } else {
    const ingest = await import('../../src/lib/ingest-external-images.ts');
    assert.equal(globalThis[sharedSlot], previous, 'ingest must preserve the exact process dispatcher');
    assert.equal(globalThis.fetch, originalFetch);
    if (mode === 'proxy') await assertProxyFailure();

    const dispatcher = ingest.createPinnedDispatcher(['127.0.0.1']);
    assert.equal(dispatcher.constructor.name, 'Dispatcher1Wrapper');
    assert.deepEqual(ingest.pinnedAddressesOf(dispatcher), ['127.0.0.1']);
    try {
      const response = await fetch(pinnedUrl, { dispatcher });
      assert.equal(response.status, 200);
      assert.equal(await response.text(), 'pinned-body');
      assert.deepEqual(requests, [{ url: '/asset.png', host: `pinned-host.invalid:${port}` }]);

      // Exercise the production redirect gate with a real local 302. The test
      // transport maps only the first validated public hop to the local pin.
      const validations = [];
      await assert.rejects(ingest.fetchRemoteAssetBytes(`http://public-host.example:${port}/redirect`, {
        lookup: async (hostname) => {
          validations.push(hostname);
          return ['93.184.216.34'];
        },
        fetch: async (url, options) => {
          assert.equal(options.redirect, 'manual');
          assert.deepEqual(ingest.pinnedAddressesOf(options.dispatcher), ['93.184.216.34']);
          return fetch(url, { ...options, dispatcher });
        },
      }, { maxBytes: 1024 }), {
        name: 'UnsafeRemoteUrlError',
        message: "hostname '127.0.0.1' is not a public DNS name",
      });
      assert.deepEqual(validations, ['public-host.example']);
      assert.deepEqual(requests.map((request) => request.url), ['/asset.png', '/redirect']);
      assert.deepEqual(lookups, [], 'pinned fetches must never call ordinary dns.lookup');
    } finally {
      await dispatcher.close();
    }
    await assert.rejects(fetch(pinnedUrl, { dispatcher }), (error) => {
      assert.equal(error.cause?.code, 'UND_ERR_DESTROYED');
      return true;
    });
    if (mode === 'no-prior') {
      const response = await fetch(unrelatedUrl);
      assert.equal(await response.text(), 'pinned-body');
      assert.equal(globalThis[sharedSlot].constructor.name, 'Agent');
      assert.deepEqual(lookups, ['public-host.example']);
    }
  }
  console.log(`passed: ${mode}`);
} finally {
  await globalThis[sharedSlot]?.close();
  if (previous !== globalThis[sharedSlot]) await previous?.close();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
