/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { PROD_ENDPOINT } from "../fixtures/operator-identifiers.mjs";


/**
 * #1106 ingest-external-images: dry-run reporting, live rewrite, partial
 * failure, re-run idempotency, SSRF (fetch must not run), never-delete-source.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  ASSET_SOURCES,
  assertSafeRemoteUrl,
  classifyAssetUrl,
  createPinnedDnsLookup,
  createPrismaAssetDb,
  fetchRemoteAsset,
  formatIngestReport,
  getUploadThingAppId,
  ingestExternalImages,
  isBlockedIpAddress,
  isInstallOwnedUploadThingUrl,
  parseFetchableUrl,
  parseIngestArgs,
  pinnedAddressesOf,
  runIngestCli,
  UnsafeRemoteUrlError,
  type DbAdapter,
  type IngestDeps,
  type ListedAsset,
} from '@/lib/ingest-external-images';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

const PUBLIC_IP = '93.184.216.34';
const TEST_APP_ID = 'app-test';
const UT_HOSTED = `https://${TEST_APP_ID}.ufs.sh/f/already-migrated.png`;
const FOREIGN_UT = 'https://app-a.ufs.sh/f/from-other-install.png';
const LEGACY_A = 'https://assets.example.org/speakers/ada.png';
const LEGACY_B = 'https://assets.example.org/sponsors/acme.png';
const LEGACY_C = 'https://cdn.example.org/banners/hero.png';
const BLOB_SLIDES =
  'https://sosvp9xfgksz7366.public.blob.vercel-storage.com/2026/talk.pptx';

function testToken(appId = TEST_APP_ID): string {
  return Buffer.from(
    JSON.stringify({ apiKey: 'sk_test', appId, regions: ['sea1'] })
  ).toString('base64');
}

function memoryDb(seed: ListedAsset[]): DbAdapter & { rows: ListedAsset[] } {
  const rows = seed.map((row) => ({ ...row }));
  return {
    rows,
    async listAll() {
      return rows.map((row) => ({ ...row }));
    },
    async rewriteUrl({ table, column, id, fromUrl, toUrl }) {
      const row = rows.find(
        (candidate) =>
          candidate.table === table &&
          candidate.column === column &&
          candidate.id === id
      );
      if (!row || row.url !== fromUrl) return false;
      row.url = toUrl;
      return true;
    },
  };
}

function asset(
  partial: Partial<ListedAsset> & Pick<ListedAsset, 'id' | 'url'>
): ListedAsset {
  return {
    table: 'SessionSpeaker',
    column: 'imageUrl',
    kind: 'image',
    ...partial,
  };
}

function pngResponse(): Response {
  return new Response(PNG, {
    status: 200,
    headers: { 'content-type': 'image/png' },
  });
}

function makeDeps(options?: {
  failDownloadFor?: string[];
  failUploadFor?: string[];
  lookupAddresses?: Record<string, string[]>;
}): {
  deps: IngestDeps;
  fetchMock: ReturnType<typeof vi.fn>;
  lookupMock: ReturnType<typeof vi.fn>;
  uploadMock: ReturnType<typeof vi.fn>;
} {
  const failDownload = new Set(options?.failDownloadFor ?? []);
  const failUpload = new Set(options?.failUploadFor ?? []);
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (failDownload.has(url)) {
      return new Response('nope', { status: 404 });
    }
    return pngResponse();
  });
  const lookupMock = vi.fn(async (hostname: string) => {
    if (options?.lookupAddresses?.[hostname]) {
      return options.lookupAddresses[hostname];
    }
    return [PUBLIC_IP];
  });
  const uploadMock = vi.fn(
    async (input: { bytes: Uint8Array; filename: string; contentType: string }) => {
      if (failUpload.has(input.filename) || failUpload.has('ALL')) {
        throw new Error('upload exploded');
      }
      const key = input.filename.replace(/[^a-zA-Z0-9._-]+/g, '-');
      return { url: `https://${TEST_APP_ID}.ufs.sh/f/${key}` };
    }
  );
  return {
    deps: {
      fetch: fetchMock as unknown as typeof fetch,
      lookup: lookupMock,
      uploadFile: uploadMock,
      uploadThingAppId: TEST_APP_ID,
    },
    fetchMock,
    lookupMock,
    uploadMock,
  };
}

describe('parseIngestArgs', () => {
  it('defaults to dry-run', () => {
    expect(parseIngestArgs([])).toMatchObject({ dryRun: true, json: false });
  });

  it('treats --live as a write, but --dry-run always wins when both are present', () => {
    expect(parseIngestArgs(['--live']).dryRun).toBe(false);
    expect(parseIngestArgs(['--live', '--dry-run']).dryRun).toBe(true);
    expect(parseIngestArgs(['--dry-run', '--live']).dryRun).toBe(true);
  });

  it('rejects unknown flags', () => {
    expect(() => parseIngestArgs(['--explode'])).toThrow(/Unknown argument/);
  });
});

describe('classifyAssetUrl', () => {
  it('treats this install\'s UploadThing app as already install-owned', () => {
    expect(classifyAssetUrl(UT_HOSTED, TEST_APP_ID).kind).toBe('install-owned');
    expect(classifyAssetUrl(`https://${TEST_APP_ID}.ufs.sh/f/x.png`, TEST_APP_ID).kind).toBe(
      'install-owned'
    );
  });

  it('treats a foreign UploadThing app as external (portability: re-ingest)', () => {
    expect(classifyAssetUrl(FOREIGN_UT, TEST_APP_ID).kind).toBe('external');
    expect(classifyAssetUrl('https://abc.ufs.sh/f/x.png', TEST_APP_ID).kind).toBe(
      'external'
    );
    expect(classifyAssetUrl('https://utfs.io/f/unverified.png', TEST_APP_ID).kind).toBe(
      'external'
    );
  });

  it('treats unverifiable UploadThing URLs as external when app id is unknown', () => {
    expect(classifyAssetUrl(UT_HOSTED, null).kind).toBe('external');
    expect(classifyAssetUrl(FOREIGN_UT, null).kind).toBe('external');
  });

  it('treats app-relative paths as install-local, not external', () => {
    expect(classifyAssetUrl('/avatars/space-jam/ada.webp')).toEqual({
      kind: 'relative',
      path: '/avatars/space-jam/ada.webp',
    });
  });

  it('flags third-party hosts as external', () => {
    const classified = classifyAssetUrl(LEGACY_A);
    expect(classified).toMatchObject({
      kind: 'external',
      host: 'assets.example.org',
    });
  });

  it('flags private/internal URLs as unsafe without fetching', () => {
    expect(classifyAssetUrl('http://127.0.0.1/secret.png').kind).toBe('unsafe');
    expect(classifyAssetUrl('http://169.254.169.254/latest/meta-data').kind).toBe(
      'unsafe'
    );
    expect(classifyAssetUrl('http://10.1.2.3/logo.png').kind).toBe('unsafe');
    expect(classifyAssetUrl('http://192.168.0.9/logo.png').kind).toBe('unsafe');
    expect(classifyAssetUrl('file:///etc/passwd').kind).toBe('unsafe');
  });
});

describe('SSRF guard', () => {
  it('rejects private IP literals before DNS or fetch', async () => {
    const lookup = vi.fn();
    const fetchMock = vi.fn();
    for (const url of [
      'http://127.0.0.1/secret',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.4/x',
      'http://192.168.1.20/x',
      'http://[::1]/x',
    ]) {
      expect(() => parseFetchableUrl(url)).toThrow(UnsafeRemoteUrlError);
      await expect(assertSafeRemoteUrl(url, lookup)).rejects.toThrow(
        UnsafeRemoteUrlError
      );
      await expect(
        fetchRemoteAsset(url, { fetch: fetchMock, lookup }, 'image')
      ).rejects.toThrow(UnsafeRemoteUrlError);
    }
    expect(lookup).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a public hostname that resolves to a private address before fetch', async () => {
    const lookup = vi.fn(async () => ['10.0.0.8']);
    const fetchMock = vi.fn();
    await expect(
      fetchRemoteAsset(
        'https://metadata.attacker.example/latest',
        { fetch: fetchMock, lookup },
        'image'
      )
    ).rejects.toThrow(/blocked address/);
    expect(lookup).toHaveBeenCalledWith('metadata.attacker.example');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('httpsOnly rejects http before DNS or fetch', async () => {
    const lookup = vi.fn();
    const fetchMock = vi.fn();
    await expect(
      fetchRemoteAsset(
        'http://cdn.example.org/a.png',
        { fetch: fetchMock, lookup },
        'image',
        0,
        { httpsOnly: true }
      )
    ).rejects.toThrow(/not https/);
    expect(lookup).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('cancels the stream once an explicit byte cap is exceeded', async () => {
    let cancelled = false;
    let sent = 0;
    const lookup = vi.fn(async () => [PUBLIC_IP]);
    // More than one chunk past the cap, so the source is still open when
    // the reader cancels. A body that ends on the overflowing chunk can
    // close before cancel() and would hide a missing abort.
    const total = 20_000;
    const fetchMock = vi.fn(async () => {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent >= total) {
            controller.close();
            return;
          }
          const n = Math.min(1000, total - sent);
          const chunk = new Uint8Array(n);
          if (sent === 0) chunk.set(PNG.subarray(0, Math.min(PNG.length, n)));
          controller.enqueue(chunk);
          sent += n;
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    });
    await expect(
      fetchRemoteAsset(
        'https://cdn.example.org/a.png',
        { fetch: fetchMock as unknown as typeof fetch, lookup },
        'image',
        0,
        { maxBytes: 2048 }
      )
    ).rejects.toThrow(/2048 byte cap/);
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThan(total);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not follow a redirect onto a private address', async () => {
    const lookup = vi.fn(async (hostname: string) => {
      if (hostname === 'cdn.example.org') return [PUBLIC_IP];
      throw new Error(`unexpected lookup ${hostname}`);
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('https://cdn.example.org/')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data/' },
        });
      }
      return pngResponse();
    });
    await expect(
      fetchRemoteAsset(
        'https://cdn.example.org/photo.png',
        { fetch: fetchMock as unknown as typeof fetch, lookup },
        'image'
      )
    ).rejects.toThrow(UnsafeRemoteUrlError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      'https://cdn.example.org/photo.png'
    );
  });

  it('isBlockedIpAddress covers loopback, RFC1918, and link-local', () => {
    expect(isBlockedIpAddress('127.0.0.1')).toBe(true);
    expect(isBlockedIpAddress('10.1.2.3')).toBe(true);
    expect(isBlockedIpAddress('192.168.0.1')).toBe(true);
    expect(isBlockedIpAddress('169.254.169.254')).toBe(true);
    expect(isBlockedIpAddress('::1')).toBe(true);
    expect(isBlockedIpAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isBlockedIpAddress(PUBLIC_IP)).toBe(false);
  });

  it('isBlockedIpAddress decodes IPv4-mapped IPv6 in dotted and hex form', () => {
    // dotted mapped form
    expect(isBlockedIpAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isBlockedIpAddress('::ffff:169.254.169.254')).toBe(true);
    expect(isBlockedIpAddress('::ffff:10.0.0.1')).toBe(true);
    expect(isBlockedIpAddress(`::ffff:${PUBLIC_IP}`)).toBe(false);
    // hexadecimal mapped form (::ffff:7f00:1 = 127.0.0.1)
    expect(isBlockedIpAddress('::ffff:7f00:1')).toBe(true);
    expect(isBlockedIpAddress('::ffff:7f00:0001')).toBe(true);
    expect(isBlockedIpAddress('0:0:0:0:0:ffff:7f00:1')).toBe(true);
    expect(isBlockedIpAddress('[::ffff:7f00:1]')).toBe(true);
    // hexadecimal mapped form (::ffff:a9fe:a9fe = 169.254.169.254)
    expect(isBlockedIpAddress('::ffff:a9fe:a9fe')).toBe(true);
    expect(isBlockedIpAddress('::FFFF:A9FE:A9FE')).toBe(true);
    expect(isBlockedIpAddress('0:0:0:0:0:ffff:a9fe:a9fe')).toBe(true);
    // public IPv4 via hex mapped form (93.184.216.34 = 5db8:d822)
    expect(isBlockedIpAddress('::ffff:5db8:d822')).toBe(false);
  });

  it('blocks deprecated/special-use/transition IPv6 ranges beyond the mapped (::ffff:0:0/96) form', () => {
    // deprecated site-local (fec0::/10)
    expect(isBlockedIpAddress('fec0::1')).toBe(true);
    // deprecated IPv4-compatible embedding (::/96, distinct from ::ffff:0:0/96)
    expect(isBlockedIpAddress('::7f00:1')).toBe(true);
    // NAT64 well-known prefix (RFC 6052) — the exact attack this range
    // exists to catch: a public hostname's AAAA record translates through
    // 64:ff9b::/96 into a link-local/metadata destination.
    expect(isBlockedIpAddress('64:ff9b::a9fe:a9fe')).toBe(true);
    // NAT64 local-use prefix (RFC 8215) — always blocked, no global-only carve-out
    expect(isBlockedIpAddress('64:ff9b:1::a9fe:a9fe')).toBe(true);
    // 6to4 (RFC 3056)
    expect(isBlockedIpAddress('2002:7f00:1::')).toBe(true);
    // A genuine public IPv6 address (Cloudflare 1.1.1.1's AAAA) must still
    // be allowed -- the new ranges must not over-block real traffic.
    expect(isBlockedIpAddress('2606:4700:4700::1111')).toBe(false);
  });

  it('rejects a hostname that resolves to a hex-form IPv4-mapped loopback before fetch', async () => {
    const lookup = vi.fn(async () => ['::ffff:7f00:1']);
    const fetchMock = vi.fn();
    await expect(
      fetchRemoteAsset(
        'https://mapped.attacker.example/latest',
        { fetch: fetchMock as unknown as typeof fetch, lookup },
        'image'
      )
    ).rejects.toThrow(/blocked address/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('pins the validated IP so a later DNS answer cannot rebind the connection', async () => {
    let n = 0;
    const lookup = vi.fn(async () => {
      n += 1;
      return n === 1 ? [PUBLIC_IP] : ['127.0.0.1'];
    });
    const validated = await assertSafeRemoteUrl(
      'https://cdn.example.org/photo.png',
      lookup
    );
    expect(validated.addresses).toEqual([PUBLIC_IP]);

    const pinned = createPinnedDnsLookup(validated.addresses);
    const connected = await new Promise<string>((resolve, reject) => {
      pinned('cdn.example.org', {}, (err, address) => {
        if (err) reject(err);
        else resolve(address as string);
      });
    });
    expect(connected).toBe(PUBLIC_IP);

    // Raw resolver rebinds on the second call; the pin must not.
    expect(await lookup()).toEqual(['127.0.0.1']);
    const stillPinned = await new Promise<string>((resolve, reject) => {
      pinned('cdn.example.org', {}, (err, address) => {
        if (err) reject(err);
        else resolve(address as string);
      });
    });
    expect(stillPinned).toBe(PUBLIC_IP);
    expect(stillPinned).not.toBe('127.0.0.1');
  });

  it('binds fetch to a dispatcher pinned to the validated IP (not a second DNS lookup)', async () => {
    let n = 0;
    const lookup = vi.fn(async () => {
      n += 1;
      return n === 1 ? [PUBLIC_IP] : ['169.254.169.254'];
    });
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const dispatcher = (init as { dispatcher?: unknown } | undefined)
          ?.dispatcher;
        expect(pinnedAddressesOf(dispatcher)).toEqual([PUBLIC_IP]);
        const pin = createPinnedDnsLookup(pinnedAddressesOf(dispatcher)!);
        const connected = await new Promise<string>((resolve, reject) => {
          pin('cdn.example.org', {}, (err, address) => {
            if (err) reject(err);
            else resolve(address as string);
          });
        });
        expect(connected).toBe(PUBLIC_IP);
        return pngResponse();
      }
    );
    await fetchRemoteAsset(
      'https://cdn.example.org/photo.png',
      { fetch: fetchMock as unknown as typeof fetch, lookup },
      'image'
    );
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(await lookup()).toEqual(['169.254.169.254']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('re-validates and re-pins each redirect hop independently', async () => {
    const lookup = vi.fn(async (hostname: string) => {
      if (hostname === 'cdn.example.org' || hostname === 'images.example.org') {
        return [PUBLIC_IP];
      }
      throw new Error(`unexpected lookup ${hostname}`);
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const dispatcher = (init as { dispatcher?: unknown } | undefined)
        ?.dispatcher;
      expect(pinnedAddressesOf(dispatcher)).toEqual([PUBLIC_IP]);
      if (url === 'https://cdn.example.org/photo.png') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://images.example.org/photo.png' },
        });
      }
      return pngResponse();
    });
    const result = await fetchRemoteAsset(
      'https://cdn.example.org/photo.png',
      { fetch: fetchMock as unknown as typeof fetch, lookup },
      'image'
    );
    expect(result.finalUrl).toBe('https://images.example.org/photo.png');
    expect(lookup).toHaveBeenCalledWith('cdn.example.org');
    expect(lookup).toHaveBeenCalledWith('images.example.org');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects a body whose magic bytes do not match a recognized image signature', async () => {
    const lookup = vi.fn(async () => [PUBLIC_IP]);
    const fetchMock = vi.fn(
      async () =>
        new Response('<html>error</html>', {
          status: 200,
          headers: { 'content-type': 'image/png' },
        })
    );
    await expect(
      fetchRemoteAsset(
        'https://cdn.example.org/x.png',
        { fetch: fetchMock as unknown as typeof fetch, lookup },
        'image'
      )
    ).rejects.toThrow(/recognized image signature/);
  });

  it('rejects a body whose declared content-type is application/pdf but whose magic bytes are not %PDF-', async () => {
    const lookup = vi.fn(async () => [PUBLIC_IP]);
    const fetchMock = vi.fn(
      async () =>
        new Response('<html>error page, not a real PDF</html>', {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        })
    );
    await expect(
      fetchRemoteAsset(
        'https://cdn.example.org/deck.pdf',
        { fetch: fetchMock as unknown as typeof fetch, lookup },
        'slides'
      )
    ).rejects.toThrow(/recognized PDF signature/);
  });

  it('rejects a declared application/pdf with fake bytes even at a .pptx/.ppt URL (no extension-fallback upgrade)', async () => {
    const lookup = vi.fn(async () => [PUBLIC_IP]);
    const pptxFetch = vi.fn(
      async () =>
        new Response('<html>error page, not a real file</html>', {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        })
    );
    await expect(
      fetchRemoteAsset(
        'https://cdn.example.org/deck.pptx',
        { fetch: pptxFetch as unknown as typeof fetch, lookup },
        'slides'
      )
    ).rejects.toThrow(/recognized PDF signature/);

    const pptFetch = vi.fn(
      async () =>
        new Response('<html>error page, not a real file</html>', {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        })
    );
    await expect(
      fetchRemoteAsset(
        'https://cdn.example.org/deck.ppt',
        { fetch: pptFetch as unknown as typeof fetch, lookup },
        'slides'
      )
    ).rejects.toThrow(/recognized PDF signature/);
  });

  it('rejects a declared .pptx/.ppt Content-Type whose bytes match no real signature (round-3 finding: header alone was trusted when sniffing found nothing)', async () => {
    const lookup = vi.fn(async () => [PUBLIC_IP]);
    const pptxFetch = vi.fn(
      async () =>
        new Response('<html>error page, not a real pptx</html>', {
          status: 200,
          headers: {
            'content-type':
              'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          },
        })
    );
    await expect(
      fetchRemoteAsset(
        'https://cdn.example.org/deck.pptx',
        { fetch: pptxFetch as unknown as typeof fetch, lookup },
        'slides'
      )
    ).rejects.toThrow(/recognized ZIP\/OOXML signature/);

    const pptFetch = vi.fn(
      async () =>
        new Response('<html>error page, not a real ppt</html>', {
          status: 200,
          headers: { 'content-type': 'application/vnd.ms-powerpoint' },
        })
    );
    await expect(
      fetchRemoteAsset(
        'https://cdn.example.org/deck.ppt',
        { fetch: pptFetch as unknown as typeof fetch, lookup },
        'slides'
      )
    ).rejects.toThrow(/recognized OLE\/Compound-File signature/);
  });

  it('accepts a genuine ZIP/OOXML signature for a .pptx slides download', async () => {
    const lookup = vi.fn(async () => [PUBLIC_IP]);
    // Real .pptx files are ZIP archives -- 'PK' magic bytes plus padding.
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new Array(16).fill(0)]);
    const fetchMock = vi.fn(
      async () =>
        new Response(zipBytes, {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        })
    );
    const result = await fetchRemoteAsset(
      'https://cdn.example.org/deck.pptx',
      { fetch: fetchMock as unknown as typeof fetch, lookup },
      'slides'
    );
    expect(result.contentType).toBe(
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    );
  });

  it('accepts a genuine OLE/Compound-File signature for a legacy .ppt slides download', async () => {
    const lookup = vi.fn(async () => [PUBLIC_IP]);
    const oleBytes = new Uint8Array([
      0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1,
      ...new Array(16).fill(0),
    ]);
    const fetchMock = vi.fn(
      async () =>
        new Response(oleBytes, {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        })
    );
    const result = await fetchRemoteAsset(
      'https://cdn.example.org/deck.ppt',
      { fetch: fetchMock as unknown as typeof fetch, lookup },
      'slides'
    );
    expect(result.contentType).toBe('application/vnd.ms-powerpoint');
  });

  it('does NOT upgrade an unsniffed body to pptx/ppt on extension alone (round-3 finding: only a real signature narrows to a PowerPoint variant)', async () => {
    const lookup = vi.fn(async () => [PUBLIC_IP]);
    const unknownBytes = new Uint8Array([0x00, 0x01, 0x02, 0x03]);
    const fetchMock = vi.fn(
      async () =>
        new Response(unknownBytes, {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        })
    );
    await expect(
      fetchRemoteAsset(
        'https://cdn.example.org/deck.pptx',
        { fetch: fetchMock as unknown as typeof fetch, lookup },
        'slides'
      )
    ).rejects.toThrow(/unsupported slides content type/);
  });

  it('rejects a bare declared application/zip whose bytes match no real ZIP signature (round-4 finding: generic zip header was trusted unverified)', async () => {
    const lookup = vi.fn(async () => [PUBLIC_IP]);
    const fetchMock = vi.fn(
      async () =>
        new Response('<html>error page, not a real zip</html>', {
          status: 200,
          headers: { 'content-type': 'application/zip' },
        })
    );
    await expect(
      fetchRemoteAsset(
        'https://cdn.example.org/deck.pptx',
        { fetch: fetchMock as unknown as typeof fetch, lookup },
        'slides'
      )
    ).rejects.toThrow(/recognized ZIP\/OOXML signature/);
  });

  it('rejects a 2-byte "PK" prefix that is not a real ZIP record signature (round-4 finding: sniffContentType only checked 2 bytes)', async () => {
    const lookup = vi.fn(async () => [PUBLIC_IP]);
    // 'PK' followed by garbage, NOT the real local-file-header bytes (03 04).
    const notReallyZip = new TextEncoder().encode('PKnot-a-zip-file-at-all');
    const fetchMock = vi.fn(
      async () =>
        new Response(notReallyZip, {
          status: 200,
          headers: {
            'content-type':
              'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          },
        })
    );
    await expect(
      fetchRemoteAsset(
        'https://cdn.example.org/deck.pptx',
        { fetch: fetchMock as unknown as typeof fetch, lookup },
        'slides'
      )
    ).rejects.toThrow(/recognized ZIP\/OOXML signature/);
  });

  it('keeps the specific declared+verified PowerPoint MIME at an extensionless URL (round-4 finding: promotion depended entirely on the URL suffix)', async () => {
    const lookup = vi.fn(async () => [PUBLIC_IP]);
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new Array(16).fill(0)]);
    const fetchMock = vi.fn(
      async () =>
        new Response(zipBytes, {
          status: 200,
          headers: {
            'content-type':
              'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          },
        })
    );
    // No .pptx/.ppt suffix at all -- a signed CDN URL commonly looks like this.
    const result = await fetchRemoteAsset(
      'https://cdn.example.org/asset/abc123',
      { fetch: fetchMock as unknown as typeof fetch, lookup },
      'slides'
    );
    expect(result.contentType).toBe(
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    );

    const oleBytes = new Uint8Array([
      0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1,
      ...new Array(16).fill(0),
    ]);
    const pptFetch = vi.fn(
      async () =>
        new Response(oleBytes, {
          status: 200,
          headers: { 'content-type': 'application/vnd.ms-powerpoint' },
        })
    );
    const pptResult = await fetchRemoteAsset(
      'https://cdn.example.org/asset/def456',
      { fetch: pptFetch as unknown as typeof fetch, lookup },
      'slides'
    );
    expect(pptResult.contentType).toBe('application/vnd.ms-powerpoint');
  });

  it('redacts embedded URL credentials in addition to query/fragment (round-4 finding: only search/hash were stripped)', async () => {
    const signedUrl = 'https://user:SECRET-PASS@cdn.example.org/deck.pdf?token=SECRET-TOKEN';
    const db = memoryDb([asset({ id: 'bad', url: signedUrl, kind: 'slides' })]);
    const fetchMock = vi.fn(async () => new Response('nope', { status: 404 }));
    const lookupMock = vi.fn(async () => [PUBLIC_IP]);
    const report = await ingestExternalImages({
      db,
      dryRun: false,
      deps: {
        fetch: fetchMock as unknown as typeof fetch,
        lookup: lookupMock,
        uploadFile: vi.fn(),
        uploadThingAppId: TEST_APP_ID,
      },
    });
    expect(report.failed).toHaveLength(1);
    expect(report.failed[0]?.url).not.toContain('SECRET-PASS');
    expect(report.failed[0]?.url).not.toContain('SECRET-TOKEN');
    expect(report.failed[0]?.url).toBe('https://cdn.example.org/deck.pdf');
  });

  it('rejects declared docx/xlsx/doc/xls headers with unverified bytes, and accepts them when the signature genuinely matches (round-5 finding: only pptx/ppt/pdf/zip had a verify-and-return guard, but docx/xlsx/doc/xls are ALSO in the shared attachment allowlist and share the same OOXML/OLE container formats)', async () => {
    const lookup = vi.fn(async () => [PUBLIC_IP]);
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new Array(16).fill(0)]);
    const oleBytes = new Uint8Array([
      0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1,
      ...new Array(16).fill(0),
    ]);

    const cases: {
      header: string;
      bytes: Uint8Array;
      shouldAccept: boolean;
      errorMatch?: RegExp;
    }[] = [
      {
        header:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        bytes: new TextEncoder().encode('<html>not a real docx</html>'),
        shouldAccept: false,
        errorMatch: /recognized ZIP\/OOXML signature/,
      },
      {
        header:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        bytes: zipBytes,
        shouldAccept: true,
      },
      {
        header: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        bytes: new TextEncoder().encode('<html>not a real xlsx</html>'),
        shouldAccept: false,
        errorMatch: /recognized ZIP\/OOXML signature/,
      },
      {
        header: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        bytes: zipBytes,
        shouldAccept: true,
      },
      {
        header: 'application/msword',
        bytes: new TextEncoder().encode('<html>not a real doc</html>'),
        shouldAccept: false,
        errorMatch: /recognized OLE\/Compound-File signature/,
      },
      {
        header: 'application/msword',
        bytes: oleBytes,
        shouldAccept: true,
      },
      {
        header: 'application/vnd.ms-excel',
        bytes: new TextEncoder().encode('<html>not a real xls</html>'),
        shouldAccept: false,
        errorMatch: /recognized OLE\/Compound-File signature/,
      },
      {
        header: 'application/vnd.ms-excel',
        bytes: oleBytes,
        shouldAccept: true,
      },
    ];

    for (const testCase of cases) {
      const fetchMock = vi.fn(
        async () =>
          new Response(testCase.bytes as BodyInit, {
            status: 200,
            headers: { 'content-type': testCase.header },
          })
      );
      const promise = fetchRemoteAsset(
        'https://cdn.example.org/doc',
        { fetch: fetchMock as unknown as typeof fetch, lookup },
        'slides'
      );
      if (testCase.shouldAccept) {
        const result = await promise;
        expect(result.contentType).toBe(testCase.header);
      } else {
        await expect(promise).rejects.toThrow(testCase.errorMatch);
      }
    }
  });

  it('accepts a genuine %PDF- signature for a declared application/pdf slides download', async () => {
    const lookup = vi.fn(async () => [PUBLIC_IP]);
    const fetchMock = vi.fn(
      async () =>
        new Response(new TextEncoder().encode('%PDF-1.7\n%…rest of file'), {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        })
    );
    const result = await fetchRemoteAsset(
      'https://cdn.example.org/deck.pdf',
      { fetch: fetchMock as unknown as typeof fetch, lookup },
      'slides'
    );
    expect(result.contentType).toBe('application/pdf');
  });
});

describe('ingestExternalImages', () => {
  it('dry-run reports every external host by table without mutating or fetching', async () => {
    const db = memoryDb([
      asset({ id: 'sp1', url: LEGACY_A }),
      asset({ id: 'sp2', url: LEGACY_A }),
      asset({
        id: 'spon1',
        table: 'Sponsor',
        column: 'logoUrl',
        url: LEGACY_B,
      }),
      asset({
        id: 'ev1',
        table: 'Event',
        column: 'bannerUrl',
        url: LEGACY_C,
      }),
      asset({
        id: 'sess1',
        table: 'Session',
        column: 'slidesUrl',
        kind: 'slides',
        url: BLOB_SLIDES,
      }),
      asset({ id: 'done', url: UT_HOSTED }),
      asset({ id: 'local', url: '/avatars/ada.webp' }),
    ]);
    const snapshot = db.rows.map((row) => row.url);
    const { deps, fetchMock, lookupMock, uploadMock } = makeDeps();

    const report = await ingestExternalImages({ db, dryRun: true, deps });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(lookupMock).not.toHaveBeenCalled();
    expect(uploadMock).not.toHaveBeenCalled();
    expect(db.rows.map((row) => row.url)).toEqual(snapshot);
    expect(report.migrated).toBe(0);
    expect(report.external).toBe(5);
    expect(report.installOwned).toBe(1);
    expect(report.relative).toBe(1);
    expect(report.byHostAndTable).toEqual([
      {
        host: 'assets.example.org',
        table: 'SessionSpeaker',
        column: 'imageUrl',
        count: 2,
      },
      {
        host: 'assets.example.org',
        table: 'Sponsor',
        column: 'logoUrl',
        count: 1,
      },
      {
        host: 'cdn.example.org',
        table: 'Event',
        column: 'bannerUrl',
        count: 1,
      },
      {
        host: 'sosvp9xfgksz7366.public.blob.vercel-storage.com',
        table: 'Session',
        column: 'slidesUrl',
        count: 1,
      },
    ]);
    expect(formatIngestReport(report)).toContain('assets.example.org');
    expect(formatIngestReport(report)).toContain('SessionSpeaker.imageUrl');
  });

  it('dry-run then live against an already-migrated dataset is a no-op', async () => {
    const db = memoryDb([
      asset({ id: 'a', url: UT_HOSTED }),
      asset({
        id: 'b',
        table: 'Sponsor',
        column: 'logoUrl',
        url: `https://${TEST_APP_ID}.ufs.sh/f/sponsor.png`,
      }),
    ]);
    const snapshot = db.rows.map((row) => row.url);
    const { deps, fetchMock, lookupMock, uploadMock } = makeDeps();

    const dry = await ingestExternalImages({ db, dryRun: true, deps });
    expect(dry.external).toBe(0);
    expect(dry.migrated).toBe(0);
    expect(db.rows.map((row) => row.url)).toEqual(snapshot);

    const live = await ingestExternalImages({ db, dryRun: false, deps });
    expect(live.migrated).toBe(0);
    expect(live.installOwned).toBe(2);
    expect(live.failed).toEqual([]);
    expect(db.rows.map((row) => row.url)).toEqual(snapshot);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(lookupMock).not.toHaveBeenCalled();
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it('live run rewrites durable URLs and a second run is a no-op', async () => {
    const db = memoryDb([
      asset({ id: 'sp1', url: LEGACY_A }),
      asset({
        id: 'spon1',
        table: 'Sponsor',
        column: 'logoUrl',
        url: LEGACY_B,
      }),
      asset({ id: 'done', url: UT_HOSTED }),
    ]);
    const { deps, fetchMock, uploadMock } = makeDeps();

    const first = await ingestExternalImages({ db, dryRun: false, deps });
    expect(first.migrated).toBe(2);
    expect(first.failed).toEqual([]);
    expect(db.rows.find((row) => row.id === 'sp1')?.url).toMatch(
      new RegExp(`^https://${TEST_APP_ID}\\.ufs\\.sh/f/`)
    );
    expect(db.rows.find((row) => row.id === 'spon1')?.url).toMatch(
      new RegExp(`^https://${TEST_APP_ID}\\.ufs\\.sh/f/`)
    );
    expect(db.rows.find((row) => row.id === 'done')?.url).toBe(UT_HOSTED);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(uploadMock).toHaveBeenCalledTimes(2);

    const fetched = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(fetched).toEqual(expect.arrayContaining([LEGACY_A, LEGACY_B]));

    fetchMock.mockClear();
    uploadMock.mockClear();
    const rewritten = db.rows.map((row) => row.url);

    const second = await ingestExternalImages({ db, dryRun: false, deps });
    expect(second.migrated).toBe(0);
    expect(second.installOwned).toBe(3);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(uploadMock).not.toHaveBeenCalled();
    expect(db.rows.map((row) => row.url)).toEqual(rewritten);
  });

  it('logs a per-row download failure and continues the rest of the batch', async () => {
    const db = memoryDb([
      asset({ id: 'ok1', url: LEGACY_A }),
      asset({ id: 'bad', url: LEGACY_C }),
      asset({
        id: 'ok2',
        table: 'Sponsor',
        column: 'logoUrl',
        url: LEGACY_B,
      }),
    ]);
    const { deps } = makeDeps({ failDownloadFor: [LEGACY_C] });

    const report = await ingestExternalImages({ db, dryRun: false, deps });
    expect(report.migrated).toBe(2);
    expect(report.failed).toHaveLength(1);
    expect(report.failed[0]).toMatchObject({
      id: 'bad',
      url: LEGACY_C,
    });
    expect(report.failed[0]?.error).toMatch(/HTTP 404/);
    expect(db.rows.find((row) => row.id === 'bad')?.url).toBe(LEGACY_C);
    expect(db.rows.find((row) => row.id === 'ok1')?.url).toMatch(
      new RegExp(`^https://${TEST_APP_ID}\\.ufs\\.sh/f/`)
    );
    expect(db.rows.find((row) => row.id === 'ok2')?.url).toMatch(
      new RegExp(`^https://${TEST_APP_ID}\\.ufs\\.sh/f/`)
    );
  });

  it('does not rewrite the original URL when upload fails after a successful download', async () => {
    const db = memoryDb([asset({ id: 'sp1', url: LEGACY_A })]);
    const rewrite = vi.spyOn(db, 'rewriteUrl');
    const { deps, fetchMock, uploadMock } = makeDeps({ failUploadFor: ['ALL'] });

    const report = await ingestExternalImages({ db, dryRun: false, deps });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(rewrite).not.toHaveBeenCalled();
    expect(db.rows[0]?.url).toBe(LEGACY_A);
    expect(report.migrated).toBe(0);
    expect(report.failed).toHaveLength(1);
    expect(report.failed[0]?.error).toMatch(/upload exploded/);
  });

  it('rejects private-address rows in a live batch without fetching them', async () => {
    const db = memoryDb([
      asset({ id: 'ssrf', url: 'http://127.0.0.1/admin' }),
      asset({ id: 'meta', url: 'http://169.254.169.254/latest/meta-data/' }),
      asset({ id: 'ok', url: LEGACY_A }),
    ]);
    const { deps, fetchMock, lookupMock } = makeDeps();

    const report = await ingestExternalImages({ db, dryRun: false, deps });
    expect(report.migrated).toBe(1);
    expect(report.failed).toHaveLength(2);
    expect(report.failed.map((row) => row.id).sort()).toEqual(['meta', 'ssrf']);
    expect(db.rows.find((row) => row.id === 'ssrf')?.url).toBe(
      'http://127.0.0.1/admin'
    );
    expect(db.rows.find((row) => row.id === 'meta')?.url).toBe(
      'http://169.254.169.254/latest/meta-data/'
    );
    expect(lookupMock).not.toHaveBeenCalledWith('127.0.0.1');
    expect(lookupMock).not.toHaveBeenCalledWith('169.254.169.254');
    const fetched = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(fetched).toEqual([LEGACY_A]);
    expect(fetched.some((url) => url.includes('127.0.0.1'))).toBe(false);
    expect(fetched.some((url) => url.includes('169.254.169.254'))).toBe(false);
  });

  it('re-hosts a foreign UploadThing app URL instead of skipping it as install-owned', async () => {
    const db = memoryDb([asset({ id: 'foreign', url: FOREIGN_UT })]);
    const { deps, fetchMock, uploadMock } = makeDeps();

    const report = await ingestExternalImages({ db, dryRun: false, deps });
    expect(report.installOwned).toBe(0);
    expect(report.external).toBe(1);
    expect(report.migrated).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(db.rows[0]?.url).toMatch(
      new RegExp(`^https://${TEST_APP_ID}\\.ufs\\.sh/f/`)
    );
    expect(db.rows[0]?.url).not.toBe(FOREIGN_UT);
  });

  it('uploads a repeated source URL once and rewrites every column', async () => {
    const db = memoryDb([
      asset({ id: 'sp1', url: LEGACY_A }),
      asset({
        id: 'sess1',
        table: 'Session',
        column: 'speakerPhoto',
        url: LEGACY_A,
      }),
    ]);
    const { deps, fetchMock, uploadMock } = makeDeps();

    const report = await ingestExternalImages({ db, dryRun: false, deps });
    expect(report.migrated).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(db.rows[0]?.url).toBe(db.rows[1]?.url);
    expect(db.rows[0]?.url).toMatch(
      new RegExp(`^https://${TEST_APP_ID}\\.ufs\\.sh/f/`)
    );
  });

  it('does NOT reuse an upload across kinds sharing a URL -- an image column cannot inherit an unvalidated slides upload (round-3 finding)', async () => {
    const sharedUrl = 'https://cdn.example.org/asset/123';
    const db = memoryDb([
      asset({
        id: 'slides1',
        table: 'Session',
        column: 'slidesUrl',
        kind: 'slides',
        url: sharedUrl,
      }),
      asset({
        id: 'img1',
        table: 'SessionSpeaker',
        column: 'imageUrl',
        kind: 'image',
        url: sharedUrl,
      }),
    ]);
    // The shared URL serves a genuine PPTX (ZIP magic bytes) -- a valid
    // slides file, but NOT a valid image. If the image row wrongly reused
    // the slides row's cached upload instead of independently validating
    // against image signature rules, it would "succeed" without ever
    // proving the bytes are actually an image.
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new Array(16).fill(0)]);
    const fetchMock = vi.fn(
      async () =>
        new Response(zipBytes, {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        })
    );
    const lookupMock = vi.fn(async () => [PUBLIC_IP]);
    const uploadMock = vi.fn(
      async (input: { filename: string }) => ({
        url: `https://${TEST_APP_ID}.ufs.sh/f/${input.filename}`,
      })
    );
    const report = await ingestExternalImages({
      db,
      dryRun: false,
      deps: {
        fetch: fetchMock as unknown as typeof fetch,
        lookup: lookupMock,
        uploadFile: uploadMock,
        uploadThingAppId: TEST_APP_ID,
      },
    });
    expect(report.migrated).toBe(1);
    expect(report.failed).toHaveLength(1);
    expect(report.failed[0]?.id).toBe('img1');
    expect(report.failed[0]?.error).toMatch(/recognized image signature/);
    // Both rows were independently downloaded -- no cache short-circuit.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(uploadMock).toHaveBeenCalledTimes(1);
  });

  it('redacts query strings from a failed row\'s URL in the report (round-3 finding: signed CDN URLs must not leak into --json output)', async () => {
    const signedUrl = 'https://cdn.example.org/deck.pdf?token=SECRET-VALUE';
    const db = memoryDb([asset({ id: 'bad', url: signedUrl, kind: 'slides' })]);
    const fetchMock = vi.fn(
      async () => new Response('nope', { status: 404 })
    );
    const lookupMock = vi.fn(async () => [PUBLIC_IP]);
    const report = await ingestExternalImages({
      db,
      dryRun: false,
      deps: {
        fetch: fetchMock as unknown as typeof fetch,
        lookup: lookupMock,
        uploadFile: vi.fn(),
        uploadThingAppId: TEST_APP_ID,
      },
    });
    expect(report.failed).toHaveLength(1);
    expect(report.failed[0]?.url).not.toContain('SECRET-VALUE');
    expect(report.failed[0]?.url).toBe('https://cdn.example.org/deck.pdf');
    expect(report.failed[0]?.error).not.toContain('SECRET-VALUE');
  });
});

describe('isInstallOwnedUploadThingUrl', () => {
  it('matches this install\'s ufs.sh subdomain and rejects another app', () => {
    expect(
      isInstallOwnedUploadThingUrl(
        `https://${TEST_APP_ID}.ufs.sh/f/file.png`,
        TEST_APP_ID
      )
    ).toBe(true);
    expect(isInstallOwnedUploadThingUrl(FOREIGN_UT, TEST_APP_ID)).toBe(false);
    expect(
      isInstallOwnedUploadThingUrl('https://utfs.io/f/file.png', TEST_APP_ID)
    ).toBe(false);
  });

  it('decodes app id from a base64 UPLOADTHING_TOKEN', () => {
    expect(getUploadThingAppId({ UPLOADTHING_TOKEN: testToken('app-xyz') })).toBe(
      'app-xyz'
    );
    expect(getUploadThingAppId({ UPLOADTHING_APP_ID: 'legacy-id' })).toBe(
      'legacy-id'
    );
    expect(getUploadThingAppId({})).toBe(null);
  });

  it('rejects a malformed/partial UPLOADTHING_TOKEN instead of trusting a bare appId', () => {
    const partial = Buffer.from(JSON.stringify({ appId: 'foreign' })).toString(
      'base64'
    );
    expect(getUploadThingAppId({ UPLOADTHING_TOKEN: partial })).toBe(null);

    const emptyRegions = Buffer.from(
      JSON.stringify({ apiKey: 'sk_test', appId: 'foreign', regions: [] })
    ).toString('base64');
    expect(getUploadThingAppId({ UPLOADTHING_TOKEN: emptyRegions })).toBe(null);

    const nonStringRegion = Buffer.from(
      JSON.stringify({ apiKey: 'sk_test', appId: 'foreign', regions: [1] })
    ).toString('base64');
    expect(getUploadThingAppId({ UPLOADTHING_TOKEN: nonStringRegion })).toBe(
      null
    );

    // A malformed UPLOADTHING_TOKEN must not silently fall through to a
    // stale/unrelated UPLOADTHING_APP_ID left over from a different
    // config -- a present-but-invalid token is a config error to fail
    // closed on, not a signal to trust the dedicated env var instead.
    expect(
      getUploadThingAppId({ UPLOADTHING_TOKEN: partial, UPLOADTHING_APP_ID: 'foreign' })
    ).toBe(null);
  });

  it('uses UPLOADTHING_APP_ID only when no token was supplied at all', () => {
    expect(getUploadThingAppId({ UPLOADTHING_APP_ID: 'legacy-id' })).toBe(
      'legacy-id'
    );
    expect(
      getUploadThingAppId({ UPLOADTHING_TOKEN: '', UPLOADTHING_APP_ID: 'legacy-id' })
    ).toBe('legacy-id');
  });
});

describe('createPrismaAssetDb.rewriteUrl', () => {
  it('uses updateMany on id AND current column value (CAS), not find+update', async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const prisma = {
      sessionSpeaker: {
        updateMany,
        findUnique: vi.fn(),
        update: vi.fn(),
      },
      $transaction: vi.fn(),
    };
    const db = createPrismaAssetDb(prisma as never);
    await expect(
      db.rewriteUrl({
        table: 'SessionSpeaker',
        column: 'imageUrl',
        id: 'spk_1',
        fromUrl: 'https://cdn.example.org/a.png',
        toUrl: `https://${TEST_APP_ID}.ufs.sh/f/new.png`,
      })
    ).resolves.toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'spk_1', imageUrl: 'https://cdn.example.org/a.png' },
      data: { imageUrl: `https://${TEST_APP_ID}.ufs.sh/f/new.png` },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.sessionSpeaker.update).not.toHaveBeenCalled();
    expect(prisma.sessionSpeaker.findUnique).not.toHaveBeenCalled();
  });

  it('returns false (skippedUnchanged) when updateMany matches zero rows', async () => {
    const updateMany = vi.fn(async () => ({ count: 0 }));
    const prisma = {
      sessionSpeaker: { updateMany },
      $transaction: vi.fn(),
    };
    const db = createPrismaAssetDb(prisma as never);
    await expect(
      db.rewriteUrl({
        table: 'SessionSpeaker',
        column: 'imageUrl',
        id: 'spk_1',
        fromUrl: 'https://cdn.example.org/a.png',
        toUrl: `https://${TEST_APP_ID}.ufs.sh/f/new.png`,
      })
    ).resolves.toBe(false);
  });
});

describe('ASSET_SOURCES', () => {
  it('covers the issue-named columns plus slide decks', () => {
    const keys = ASSET_SOURCES.map((source) => `${source.table}.${source.column}`);
    expect(keys).toEqual(
      expect.arrayContaining([
        'SessionSpeaker.imageUrl',
        'Session.speakerPhoto',
        'Sponsor.logoUrl',
        'Event.bannerUrl',
        'Event.logoUrl',
        'Organization.logoUrl',
        'EventAttendeeOrganization.logoUrl',
        'Session.slidesUrl',
        'Session.slidesBaseUrl',
        'CfpSubmission.slidesUrl',
      ])
    );
  });
});

describe('runIngestCli', () => {
  it('prints help and does not touch the database', async () => {
    const stdout: string[] = [];
    const code = await runIngestCli(['--help'], {
      stdout: (text) => stdout.push(text),
      stderr: () => undefined,
    });
    expect(code).toBe(0);
    expect(stdout.join('')).toMatch(/--dry-run/);
  });

  it('refuses --live against a protected database without --allow-protected-db', async () => {
    const stderr: string[] = [];
    const code = await runIngestCli(['--live'], {
      databaseUrl:
        `postgresql://user:pass@${PROD_ENDPOINT}.us-east-1.aws.neon.tech/neondb`,
      stdout: () => undefined,
      stderr: (text) => stderr.push(text),
    });
    expect(code).toBe(2);
    expect(stderr.join('')).toMatch(/allow-protected-db/);
  });
});
