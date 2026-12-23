/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The SSRF-pinned dispatcher is built from the `undici` npm package but is
 * consumed by `globalThis.fetch`, which runs the undici copy bundled in
 * Node. The two can be different majors (undici 8 vs Node's bundled 7), and
 * a dispatcher from a newer major is rejected by an older bundled fetch with
 * "invalid onRequestStart method". Every other test in this area injects a
 * fetch mock, so this is the only test that drives a real fetch through the
 * real pinned dispatcher.
 */

import http from 'node:http';
import { execFile } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createPinnedDispatcher,
  pinnedAddressesOf,
} from '@/lib/ingest-external-images';

describe('createPinnedDispatcher with the runtime global fetch', () => {
  let server: http.Server;
  let port: number;

  beforeAll(async () => {
    server = http.createServer((_req, res) => {
      res.setHeader('content-type', 'image/png');
      res.end(Buffer.from('pinned-body'));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve)
    );
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('connects through the pinned address, not DNS, using globalThis.fetch', async () => {
    const dispatcher = createPinnedDispatcher(['127.0.0.1']);
    try {
      const response = await globalThis.fetch(
        // The hostname never resolves; only the pin can reach the server.
        `http://pinned-host.invalid:${port}/asset.png`,
        { dispatcher } as RequestInit
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('pinned-body');
      expect(pinnedAddressesOf(dispatcher)).toEqual(['127.0.0.1']);
    } finally {
      await dispatcher.close();
    }
  });
});

describe('ingest import in an isolated Node process', () => {
  it.each(['proxy', 'no-prior', 'unprotected-control'])(
    'preserves the process egress boundary: %s',
    async (mode) => {
      const closedProxy = http.createServer();
      await new Promise<void>((resolve) => closedProxy.listen(0, '127.0.0.1', resolve));
      const proxyPort = (closedProxy.address() as AddressInfo).port;
      await new Promise<void>((resolve) => closedProxy.close(() => resolve()));
      const { stdout } = await promisify(execFile)(process.execPath, [
        '--import', 'tsx', 'tests/fixtures/ingest-dispatcher-process.mjs', mode,
      ], {
        // Do not inherit credentials, proxy bypasses, or Node preload hooks.
        env: {
          PATH: process.env.PATH,
          NODE_ENV: 'test',
          ...(mode === 'no-prior' ? {} : { NODE_USE_ENV_PROXY: '1' }),
          HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
          HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
          NO_PROXY: '',
        },
        encoding: 'utf8',
        timeout: 20_000,
      });
      expect(stdout.trim()).toBe(`passed: ${mode}`);
    },
    25_000,
  );
});
