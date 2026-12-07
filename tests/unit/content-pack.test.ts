/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { chmodSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PERMISSION_MATRIX } from '@/lib/authz';
import {
  CONTENT_PACK_ASSET_CSP,
  CONTENT_PACK_GIT_URL_ENV,
  ContentPackError,
  MAX_CONTENT_PACK_NODES,
  MAX_PACK_JSON_BYTES,
  escapeHtml,
  neutralContentPack,
  prospectusFor,
} from '@/lib/content-pack';
import { loadContentPack, readContentPackAsset } from '@/lib/content-pack-load';
import { isProtectedRouteFallback, PROTECTED_ROUTE_PATTERNS } from '@/lib/middleware/routes';
import { buildSecurityHeaders } from '@/lib/security-headers';
import { loadSiteChrome } from '@/lib/site-chrome-load';
import { GET as getPackAsset } from '@/app/content-pack/[...path]/route';
import { register } from '../../instrumentation';

const EXAMPLE = join(process.cwd(), 'config/examples/content-pack');
const RESIDUE = /allthingsai|all things ai|all-things-ai|\batai\b|\batai_\b/i;

function env(values: Record<string, string | undefined>): NodeJS.ProcessEnv {
  return values as NodeJS.ProcessEnv;
}

function copyExample(): string {
  const dir = mkdtempSync(join(tmpdir(), 'content-pack-'));
  cpSync(EXAMPLE, dir, { recursive: true });
  return dir;
}

function writeJson(file: string, value: unknown) {
  writeFileSync(file, JSON.stringify(value));
}

describe('content pack loader', () => {
  const cleanups: string[] = [];
  afterEach(() => {
    for (const dir of cleanups.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function tempPack(): string {
    const dir = copyExample();
    cleanups.push(dir);
    return dir;
  }

  // The freshness stamp is mtime, ctime and size. File timestamps come from
  // the kernel's coarse clock (a few milliseconds per tick on ext4), so a
  // change made in the same tick as the pack copy leaves the stamp
  // unchanged. Call this before a mutation the loader must detect: it returns
  // once a write lands in a later tick than every entry in `dir`. The probe
  // lives beside the pack, not inside it, so it cannot invalidate the cache.
  function nextFsTick(dir: string): void {
    let newest = BigInt(0);
    const visit = (path: string) => {
      const st = lstatSync(path, { bigint: true });
      for (const ns of [st.mtimeNs, st.ctimeNs]) if (ns > newest) newest = ns;
      if (st.isDirectory()) for (const entry of readdirSync(path)) visit(join(path, entry));
    };
    visit(dir);
    const probe = `${dir}.tick`;
    cleanups.push(probe);
    const deadline = Date.now() + 5_000;
    for (;;) {
      writeFileSync(probe, '');
      const st = statSync(probe, { bigint: true });
      if (st.mtimeNs > newest && st.ctimeNs > newest) return;
      if (Date.now() > deadline) throw new Error('filesystem timestamps did not advance');
    }
  }

  it('uses a fresh neutral pack when CONTENT_PACK_DIR is unset or blank', () => {
    for (const values of [{}, { CONTENT_PACK_DIR: '' }, { CONTENT_PACK_DIR: '   ' }, { CONTENT_PACK_GIT_URL: '  ', CONTENT_PACK_DIR: '' }]) {
      const pack = loadContentPack({ env: env(values) });
      expect(pack.configured).toBe(false);
      expect(pack.id).toBeNull();
      expect(pack.siteChrome).toBeNull();
      expect(pack.homepage).toBeNull();
      expect(pack.prospectuses).toEqual({});
      expect(pack.assets).toBeNull();
    }
    const first = neutralContentPack();
    first.prospectuses = { mutated: {} as never };
    expect(neutralContentPack().prospectuses).toEqual({});
  });

  it('refuses a git URL instead of fetching or ignoring it', () => {
    expect(() =>
      loadContentPack({
        env: env({ CONTENT_PACK_GIT_URL: 'https://example.com/pack.git', CONTENT_PACK_DIR: EXAMPLE }),
      }),
    ).toThrow(ContentPackError);
    try {
      loadContentPack({ env: env({ [CONTENT_PACK_GIT_URL_ENV]: 'https://example.com/pack.git' }) });
      expect.fail('git url should throw');
    } catch (error) {
      expect(error).toBeInstanceOf(ContentPackError);
      expect((error as ContentPackError).code).toBe('invalid');
      expect((error as ContentPackError).message).toMatch(/does not fetch a private repository/);
    }
  });

  it('fails closed when the directory is missing, not a directory, or a URL', () => {
    const missing = join(tmpdir(), 'content-pack-missing-dir');
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: missing }) });
      expect.fail('missing directory should throw');
    } catch (error) {
      expect((error as ContentPackError).code).toBe('missing');
      expect((error as ContentPackError).message).toMatch(/is missing/);
    }
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: join(EXAMPLE, 'pack.json') }) });
      expect.fail('file path should throw');
    } catch (error) {
      expect((error as ContentPackError).code).toBe('not-directory');
    }
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: 'https://example.com/pack' }) });
      expect.fail('url should throw');
    } catch (error) {
      expect((error as ContentPackError).code).toBe('invalid');
      expect((error as ContentPackError).message).toMatch(/filesystem path/);
    }
  });

  it('fails closed on malformed JSON and does not return the neutral pack', () => {
    const dir = tempPack();
    writeFileSync(join(dir, 'pack.json'), '{');
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: dir }) });
      expect.fail('malformed pack should throw');
    } catch (error) {
      expect(error).toBeInstanceOf(ContentPackError);
      expect((error as ContentPackError).code).toBe('malformed');
      expect((error as ContentPackError).message).toMatch(/not valid JSON/);
    }
    writeFileSync(join(dir, 'pack.json'), '   ');
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: dir }) });
      expect.fail('empty pack should throw');
    } catch (error) {
      expect((error as ContentPackError).code).toBe('malformed');
      expect((error as ContentPackError).message).toMatch(/empty/);
    }
  });

  it('does not read a pack.json that is over the size cap', () => {
    const dir = mkdtempSync(join(tmpdir(), 'content-pack-big-'));
    cleanups.push(dir);
    writeFileSync(join(dir, 'pack.json'), Buffer.alloc(MAX_PACK_JSON_BYTES + 1, 0x61));
    let read = false;
    try {
      loadContentPack({
        env: env({ CONTENT_PACK_DIR: dir }),
        readText: () => {
          read = true;
          return '{}';
        },
      });
      expect.fail('oversize pack should throw');
    } catch (error) {
      expect((error as ContentPackError).message).toMatch(/too large/);
    }
    expect(read).toBe(false);
  });

  it('fails closed when a pack file cannot be read', () => {
    try {
      loadContentPack({
        env: env({ CONTENT_PACK_DIR: EXAMPLE }),
        readText: () => {
          const error = new Error('denied') as NodeJS.ErrnoException;
          error.code = 'EACCES';
          throw error;
        },
      });
      expect.fail('unreadable pack should throw');
    } catch (error) {
      expect((error as ContentPackError).code).toBe('unreadable');
      expect((error as ContentPackError).message).toMatch(/cannot be read/);
    }
  });

  it('rejects too many fields before it reports an unknown field', () => {
    const dir = tempPack();
    const value: Record<string, unknown> = { schemaVersion: 1, id: 'example-install' };
    for (let index = 0; index < MAX_CONTENT_PACK_NODES + 1; index += 1) value[`k${index}`] = 1;
    writeJson(join(dir, 'pack.json'), value);
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: dir }) });
      expect.fail('huge manifest should throw');
    } catch (error) {
      expect((error as ContentPackError).message).toMatch(/too many fields/);
      expect((error as ContentPackError).message).not.toMatch(/unknown field/);
    }
  });

  it('loads the example pack and drops homepage fields the section parser does not own', () => {
    const raw = readFileSync(join(EXAMPLE, 'config/homepage.json'), 'utf8');
    expect(raw).toContain('motto');
    const pack = loadContentPack({ env: env({ CONTENT_PACK_DIR: EXAMPLE }) });
    expect(Object.keys(pack).sort()).toEqual(['assets', 'configured', 'homepage', 'id', 'prospectuses', 'siteChrome']);
    expect(pack.configured).toBe(true);
    expect(pack.id).toBe('example-install');
    expect(pack.assets).toBe('assets');
    expect(pack.siteChrome?.header.homeAriaLabel).toBe('Example install home');
    expect(pack.homepage?.sections[0]).toMatchObject({
      key: 'tickets',
      type: 'TICKETS',
      isVisible: true,
      config: { publishFloorPrice: true, publishOnSaleDate: false },
    });
    expect(JSON.stringify(pack.homepage)).not.toContain('motto');
    expect(pack.homepage?.sections[1]?.type).toBe('PHOTO_COLLAGE');
    expect(pack.prospectuses['northwind-summit']?.title).toBe('Northwind Summit sponsorships');
    expect(JSON.stringify(pack)).not.toMatch(RESIDUE);
  });

  it('rejects a forbidden override key at the top level and nested inside accepted content', () => {
    const top = tempPack();
    const manifest = JSON.parse(readFileSync(join(top, 'pack.json'), 'utf8')) as Record<string, unknown>;
    manifest.auth = { role: 'admin' };
    writeJson(join(top, 'pack.json'), manifest);
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: top }) });
      expect.fail('top-level auth should throw');
    } catch (error) {
      expect((error as ContentPackError).code).toBe('forbidden');
      expect((error as ContentPackError).message).toMatch(/cannot override security headers or auth config/);
    }

    const nested = tempPack();
    const homepage = JSON.parse(readFileSync(join(nested, 'config/homepage.json'), 'utf8')) as {
      sections: { config: Record<string, unknown> }[];
    };
    homepage.sections[0].config.note = { Auth: true };
    writeJson(join(nested, 'config/homepage.json'), homepage);
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: nested }) });
      expect.fail('nested Auth key should throw');
    } catch (error) {
      expect((error as ContentPackError).code).toBe('forbidden');
      expect((error as ContentPackError).message).toMatch(/cannot override security headers or auth config/);
    }
  });

  it('rejects a forbidden filename even when the case does not match and even under docs/', () => {
    for (const name of ['docs/security-headers.json', 'Auth.json', '.env']) {
      const dir = tempPack();
      const file = join(dir, name);
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, '{}\n');
      let thrown: unknown;
      try {
        loadContentPack({ env: env({ CONTENT_PACK_DIR: dir }) });
      } catch (error) {
        thrown = error;
      }
      expect(thrown, name).toBeInstanceOf(ContentPackError);
      expect((thrown as ContentPackError).code).toBe('forbidden');
      expect((thrown as ContentPackError).message).toMatch(/cannot override security headers or auth config/);
    }
  });

  it('does not parse docs and does not let them change security headers or auth config', () => {
    const dir = tempPack();
    writeFileSync(join(dir, 'docs/broken.json'), '{');
    const note = readFileSync(join(dir, 'docs/ops-note.json'), 'utf8');
    expect(note).toContain('ALLOWALL');
    const previousDir = process.env.CONTENT_PACK_DIR;
    process.env.CONTENT_PACK_DIR = dir;
    try {
      const headersBefore = buildSecurityHeaders();
      const routesBefore = [...PROTECTED_ROUTE_PATTERNS];
      const matrixBefore = PERMISSION_MATRIX;
      const clerkBefore = process.env.CLERK_SECRET_KEY;
      const pack = loadContentPack({ env: env({ CONTENT_PACK_DIR: dir }) });
      expect(pack.id).toBe('example-install');
      expect(pack.prospectuses['northwind-summit']?.lede).toContain('X-Frame-Options');
      expect(buildSecurityHeaders()).toEqual(headersBefore);
      expect(buildSecurityHeaders().find((header) => header.key === 'X-Frame-Options')?.value).toBe('DENY');
      expect(JSON.stringify(buildSecurityHeaders())).not.toContain('ALLOWALL');
      expect([...PROTECTED_ROUTE_PATTERNS]).toEqual(routesBefore);
      expect(PROTECTED_ROUTE_PATTERNS).toContain('/organizer');
      expect(isProtectedRouteFallback('/organizer')).toBe(true);
      expect(isProtectedRouteFallback('/events/northwind-summit/sponsors/prospectus')).toBe(false);
      expect(isProtectedRouteFallback('/content-pack/mark.svg')).toBe(false);
      expect(PERMISSION_MATRIX.attendee).toEqual(['attendee:home']);
      expect(PERMISSION_MATRIX).toBe(matrixBefore);
      expect(process.env.CLERK_SECRET_KEY).toBe(clerkBefore);
    } finally {
      if (previousDir === undefined) delete process.env.CONTENT_PACK_DIR;
      else process.env.CONTENT_PACK_DIR = previousDir;
    }
  });

  it('does not treat an inherited prospectus key as a document', () => {
    const pack = loadContentPack({ env: env({ CONTENT_PACK_DIR: EXAMPLE }) });
    expect(pack.configured).toBe(true);
    expect(prospectusFor(pack, 'constructor')).toBeNull();
    expect(prospectusFor(pack, 'toString')).toBeNull();
    expect(prospectusFor(neutralContentPack(), 'constructor')).toBeNull();
    expect(prospectusFor(pack, 'northwind-summit')?.title).toBe('Northwind Summit sponsorships');
  });

  it('rejects an asset symlink whose canonical path is under docs', () => {
    const blocked = tempPack();
    mkdirSync(join(blocked, 'docs/ops'), { recursive: true });
    writeFileSync(join(blocked, 'docs/ops/runbook.txt'), 'OPS-NOTE-SENTINEL\n');
    symlinkSync('../docs/ops/runbook.txt', join(blocked, 'assets/runbook.txt'));
    const deps = { env: env({ CONTENT_PACK_DIR: blocked }) };
    expect(() => loadContentPack(deps)).toThrow(ContentPackError);
    try {
      loadContentPack(deps);
      expect.fail('docs alias should throw');
    } catch (error) {
      expect((error as ContentPackError).code).toBe('escape');
      expect((error as ContentPackError).message).toMatch(/docs/);
    }
    expect(() => readContentPackAsset(['runbook.txt'], deps)).toThrow(ContentPackError);
    try {
      readContentPackAsset(['runbook.txt'], deps);
    } catch (error) {
      expect((error as ContentPackError).message).not.toMatch(/OPS-NOTE-SENTINEL/);
    }
  });

  it('serves an asset symlink that stays on a public file', () => {
    const aliased = tempPack();
    symlinkSync('mark.svg', join(aliased, 'assets/alias.svg'));
    const deps = { env: env({ CONTENT_PACK_DIR: aliased }) };
    expect(loadContentPack(deps).id).toBe('example-install');
    const asset = readContentPackAsset(['alias.svg'], deps);
    expect(asset?.headers['Content-Type']).toBe('image/svg+xml');
    expect(asset?.body.toString()).toContain('<rect');
    expect(asset?.body.toString()).not.toContain('OPS-NOTE-SENTINEL');
  });

  it('rejects an asset alias whose served type differs from its target', () => {
    const dir = tempPack();
    symlinkSync('mark.svg', join(dir, 'assets/cover.png'));
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: dir }) });
      expect.fail('png alias of an svg should throw');
    } catch (error) {
      expect(error).toBeInstanceOf(ContentPackError);
      expect((error as ContentPackError).code).toBe('invalid');
      expect((error as ContentPackError).message).toMatch(/type/);
    }
  });

  it('serves an asset alias whose extensions share a content type', () => {
    const dir = tempPack();
    writeFileSync(join(dir, 'assets/photo.jpeg'), 'jpeg-bytes');
    symlinkSync('photo.jpeg', join(dir, 'assets/photo.jpg'));
    const deps = { env: env({ CONTENT_PACK_DIR: dir }) };
    expect(loadContentPack(deps).id).toBe('example-install');
    const asset = readContentPackAsset(['photo.jpg'], deps);
    expect(asset?.headers['Content-Type']).toBe('image/jpeg');
    expect(asset?.body.toString()).toBe('jpeg-bytes');
  });

  it('rejects a declared JSON file whose canonical path is under docs', () => {
    const dir = tempPack();
    const homepage = readFileSync(join(dir, 'config/homepage.json'));
    rmSync(join(dir, 'config/homepage.json'));
    writeFileSync(join(dir, 'docs/homepage-note.json'), homepage);
    symlinkSync('../docs/homepage-note.json', join(dir, 'config/homepage.json'));
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: dir }) });
      expect.fail('homepage alias into docs should throw');
    } catch (error) {
      expect(error).toBeInstanceOf(ContentPackError);
      expect((error as ContentPackError).code).toBe('escape');
      expect((error as ContentPackError).message).toMatch(/docs/);
    }
  });

  it('loads a declared JSON file aliased to a path outside docs', () => {
    const dir = tempPack();
    const homepage = readFileSync(join(dir, 'config/homepage.json'));
    rmSync(join(dir, 'config/homepage.json'));
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.git/homepage.json'), homepage);
    symlinkSync('../.git/homepage.json', join(dir, 'config/homepage.json'));
    expect(loadContentPack({ env: env({ CONTENT_PACK_DIR: dir }) }).id).toBe('example-install');
  });

  it('reloads the inventory when an empty directory gains a file', () => {
    const dir = tempPack();
    mkdirSync(join(dir, 'assets/gallery'));
    let reads = 0;
    const readText = (path: string) => {
      reads += 1;
      return readFileSync(path, 'utf8');
    };
    const deps = { env: env({ CONTENT_PACK_DIR: dir }), readText };
    expect(readContentPackAsset(['mark.svg'], deps)?.body.toString()).toContain('<rect');
    const parsedOnce = reads;
    nextFsTick(dir);
    writeFileSync(join(dir, 'assets/gallery/cover.svg'), readFileSync(join(dir, 'assets/mark.svg')));
    const cover = readContentPackAsset(['gallery', 'cover.svg'], deps);
    expect(cover?.body.toString()).toContain('<rect');
    expect(reads).toBeGreaterThan(parsedOnce);
  });

  it('does not keep an inventory that missed a file written during the pack read', () => {
    const dir = tempPack();
    mkdirSync(join(dir, 'assets/gallery'));
    const coverBytes = readFileSync(join(dir, 'assets/mark.svg'));
    nextFsTick(dir);
    let planted = false;
    const readText = (path: string) => {
      // load() lists the pack before it reads pack JSON. A file created in
      // that gap is absent from the inventory. The stamp must not treat that
      // inventory as fresh.
      if (!planted) {
        planted = true;
        writeFileSync(join(dir, 'assets/gallery/cover.svg'), coverBytes);
      }
      return readFileSync(path, 'utf8');
    };
    const deps = { env: env({ CONTENT_PACK_DIR: dir }), readText };
    expect(readContentPackAsset(['gallery', 'cover.svg'], deps)).toBeNull();
    const cover = readContentPackAsset(['gallery', 'cover.svg'], deps);
    expect(cover?.headers['Content-Type']).toBe('image/svg+xml');
    expect(cover?.body.toString()).toContain('<rect');
  });

  it("reloads the inventory when a pack file's status changes", () => {
    const dir = tempPack();
    let reads = 0;
    const readText = (path: string) => {
      reads += 1;
      return readFileSync(path, 'utf8');
    };
    const deps = { env: env({ CONTENT_PACK_DIR: dir }), readText };
    expect(readContentPackAsset(['mark.svg'], deps)?.body.toString()).toContain('<rect');
    const parsedOnce = reads;
    nextFsTick(dir);
    chmodSync(join(dir, 'pack.json'), 0o640);
    expect(readContentPackAsset(['mark.svg'], deps)?.body.toString()).toContain('<rect');
    expect(reads).toBeGreaterThan(parsedOnce);
  });

  it('rejects an asset name the browser would treat as a fragment', () => {
    const dir = tempPack();
    writeFileSync(join(dir, 'assets/cover#draft.png'), 'not-a-png');
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: dir }) });
      expect.fail('fragment asset name should throw');
    } catch (error) {
      expect(error).toBeInstanceOf(ContentPackError);
      expect((error as ContentPackError).message).toMatch(/ambiguous|served/);
    }
    expect(loadContentPack({ env: env({ CONTENT_PACK_DIR: EXAMPLE }) }).id).toBe('example-install');
  });

  it('does not cache a pack parsed before an in-place rewrite', () => {
    const dir = tempPack();
    let rewritten = false;
    const readText = (path: string) => {
      const text = readFileSync(path, 'utf8');
      if (!rewritten && path.endsWith('homepage.json')) {
        rewritten = true;
        writeFileSync(path, '{');
      }
      return text;
    };
    const deps = { env: env({ CONTENT_PACK_DIR: dir }), readText };
    expect(readContentPackAsset(['mark.svg'], deps)?.body.toString()).toContain('<rect');
    expect(rewritten).toBe(true);
    expect(() => readContentPackAsset(['mark.svg'], deps)).toThrow(ContentPackError);
  });

  it('allows a dotfile under docs and rejects one outside docs', () => {
    const dir = tempPack();
    mkdirSync(join(dir, 'docs/notes'), { recursive: true });
    writeFileSync(join(dir, 'docs/notes/.gitignore'), '*\n');
    expect(loadContentPack({ env: env({ CONTENT_PACK_DIR: dir }) }).id).toBe('example-install');
    writeFileSync(join(dir, '.hidden'), 'nope');
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: dir }) });
      expect.fail('dotfile outside docs should throw');
    } catch (error) {
      expect(error).toBeInstanceOf(ContentPackError);
      expect((error as ContentPackError).message).toMatch(/unexpected content pack file/);
    }
  });

  it('rejects an asset name whose percent-encoding is not the path the browser requests', () => {
    const dir = tempPack();
    writeFileSync(join(dir, 'assets/cover%20draft.png'), 'not-a-png');
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: dir }) });
      expect.fail('percent-encoded asset name should throw');
    } catch (error) {
      expect(error).toBeInstanceOf(ContentPackError);
      expect((error as ContentPackError).message).toMatch(/ambiguous|served/);
    }
    const prospectus = JSON.parse(readFileSync(join(EXAMPLE, 'content/prospectus/northwind-summit.json'), 'utf8')) as {
      hero: { src: string };
    };
    prospectus.hero.src = '/content-pack/mark%2esvg';
    const encoded = tempPack();
    writeJson(join(encoded, 'content/prospectus/northwind-summit.json'), prospectus);
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: encoded }) });
      expect.fail('percent-encoded hero reference should throw');
    } catch (error) {
      expect(error).toBeInstanceOf(ContentPackError);
      expect((error as ContentPackError).message).toMatch(/ambiguous|served/);
    }
    expect(loadContentPack({ env: env({ CONTENT_PACK_DIR: EXAMPLE }) }).prospectuses['northwind-summit']?.hero?.src).toBe(
      '/content-pack/mark.svg',
    );
  });

  it('rejects a prospectus key that is not a canonical slug', () => {
    const dir = tempPack();
    const manifest = JSON.parse(readFileSync(join(dir, 'pack.json'), 'utf8')) as {
      prospectus: Record<string, string>;
    };
    const rel = manifest.prospectus['northwind-summit'];
    manifest.prospectus = { ' northwind-summit': rel ?? '' };
    writeJson(join(dir, 'pack.json'), manifest);
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: dir }) });
      expect.fail('padded prospectus key should throw');
    } catch (error) {
      expect(error).toBeInstanceOf(ContentPackError);
      expect((error as ContentPackError).code).toBe('invalid');
    }
    expect(loadContentPack({ env: env({ CONTENT_PACK_DIR: EXAMPLE }) }).prospectuses['northwind-summit']?.title).toBe(
      'Northwind Summit sponsorships',
    );
  });

  it('reuses the validated inventory across asset reads until the pack changes', () => {
    const dir = tempPack();
    writeFileSync(join(dir, 'assets/extra.svg'), readFileSync(join(dir, 'assets/mark.svg')));
    let reads = 0;
    const readText = (path: string) => {
      reads += 1;
      return readFileSync(path, 'utf8');
    };
    const deps = { env: env({ CONTENT_PACK_DIR: dir }), readText };
    const first = readContentPackAsset(['mark.svg'], deps);
    expect(first?.body.toString()).toContain('<rect');
    const parsedOnce = reads;
    expect(parsedOnce).toBeGreaterThan(0);
    expect(readContentPackAsset(['missing.svg'], deps)).toBeNull();
    expect(reads).toBe(parsedOnce);
    rmSync(join(dir, 'assets/extra.svg'));
    expect(readContentPackAsset(['extra.svg'], deps)).toBeNull();

    const packJson = join(dir, 'pack.json');
    writeFileSync(packJson, '{');
    const future = new Date(Date.now() + 10_000);
    utimesSync(packJson, future, future);
    expect(() => readContentPackAsset(['mark.svg'], deps)).toThrow(ContentPackError);
  });

  it('rejects a symlink that leaves the pack and a symlink directory', () => {
    const dir = tempPack();
    const outside = mkdtempSync(join(tmpdir(), 'content-pack-outside-'));
    cleanups.push(outside);
    writeFileSync(join(outside, 'secret.txt'), 'OUTSIDE-SENTINEL');
    symlinkSync(join(outside, 'secret.txt'), join(dir, 'assets/leak.svg'));
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: dir }) });
      expect.fail('escaping symlink should throw');
    } catch (error) {
      expect((error as ContentPackError).code).toBe('escape');
      expect((error as ContentPackError).message).toMatch(/escapes the pack directory/);
    }

    const linked = tempPack();
    symlinkSync(join(linked, 'docs'), join(linked, 'assets/linked'));
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: linked }) });
      expect.fail('symlink directory should throw');
    } catch (error) {
      expect((error as ContentPackError).code).toBe('escape');
      expect((error as ContentPackError).message).toMatch(/symlink directory is not allowed/);
    }
  });

  it('rejects an asset type that is not served, an unexpected file, and a bad schema version', () => {
    const jsPack = tempPack();
    writeFileSync(join(jsPack, 'assets/evil.js'), 'alert(1)\n');
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: jsPack }) });
      expect.fail('javascript asset should throw');
    } catch (error) {
      expect((error as ContentPackError).message).toMatch(/asset type is not served/);
    }

    const extra = tempPack();
    writeFileSync(join(extra, 'notes.txt'), 'hello\n');
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: extra }) });
      expect.fail('unexpected file should throw');
    } catch (error) {
      expect((error as ContentPackError).message).toMatch(/unexpected content pack file \(notes.txt\)/);
    }

    const docsFile = tempPack();
    rmSync(join(docsFile, 'docs'), { recursive: true, force: true });
    writeFileSync(join(docsFile, 'docs'), 'not a directory\n');
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: docsFile }) });
      expect.fail('a file named docs should throw');
    } catch (error) {
      expect((error as ContentPackError).message).toMatch(/unexpected content pack file \(docs\)/);
    }

    const version = tempPack();
    const manifest = JSON.parse(readFileSync(join(version, 'pack.json'), 'utf8')) as Record<string, unknown>;
    manifest.schemaVersion = '1';
    writeJson(join(version, 'pack.json'), manifest);
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: version }) });
      expect.fail('string schemaVersion should throw');
    } catch (error) {
      expect((error as ContentPackError).message).toMatch(/schemaVersion must be 1/);
    }
  });

  it('rejects an invalid homepage section and an unknown prospectus field', () => {
    const tickets = tempPack();
    writeJson(join(tickets, 'config/homepage.json'), {
      version: 1,
      sections: [{ key: 'tickets', type: 'TICKETS', isVisible: true, config: {} }],
    });
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: tickets }) });
      expect.fail('empty tickets config should throw');
    } catch (error) {
      expect((error as ContentPackError).code).toBe('malformed');
      expect((error as ContentPackError).message).toMatch(/homepage section config is not valid/);
    }

    const kind = tempPack();
    writeJson(join(kind, 'config/homepage.json'), {
      version: 1,
      sections: [{ key: 'custom', type: 'NOT_A_SECTION', isVisible: true, config: {} }],
    });
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: kind }) });
      expect.fail('unknown section type should throw');
    } catch (error) {
      expect((error as ContentPackError).message).toMatch(/unknown homepage section/);
    }

    const priced = tempPack();
    const prospectus = JSON.parse(readFileSync(join(priced, 'content/prospectus/northwind-summit.json'), 'utf8')) as {
      sections: { packages?: Record<string, unknown>[] }[];
    };
    const packages = prospectus.sections.find((section) => section.packages);
    const firstPackage = packages?.packages?.[0];
    if (!firstPackage) throw new Error("packages section missing");
    firstPackage.price = 100;
    writeJson(join(priced, 'content/prospectus/northwind-summit.json'), prospectus);
    try {
      loadContentPack({ env: env({ CONTENT_PACK_DIR: priced }) });
      expect.fail('price field should throw');
    } catch (error) {
      expect((error as ContentPackError).message).toMatch(/unknown field/);
    }
  });

  it('resolves a relative CONTENT_PACK_DIR from cwd', () => {
    const parent = mkdtempSync(join(tmpdir(), 'content-pack-cwd-'));
    cleanups.push(parent);
    const dir = join(parent, 'pack');
    cpSync(EXAMPLE, dir, { recursive: true });
    const pack = loadContentPack({ env: env({ CONTENT_PACK_DIR: 'pack' }), cwd: parent });
    expect(pack.id).toBe('example-install');
  });

  it('uses pack site chrome, refuses two chrome sources, and does not fall back when the pack is broken', () => {
    const fromPack = loadSiteChrome({ env: env({ CONTENT_PACK_DIR: EXAMPLE }) });
    expect(fromPack.header.homeAriaLabel).toBe('Example install home');
    expect(loadSiteChrome({ env: env({}) }).header.homeAriaLabel).toBeNull();

    const chromeFile = join(tempPack(), 'direct-chrome.json');
    writeFileSync(chromeFile, JSON.stringify({ presentation: 'compact', header: { foreground: '#123456' } }));
    try {
      loadSiteChrome({
        env: env({ CONTENT_PACK_DIR: EXAMPLE, SITE_CHROME_CONFIG: chromeFile }),
      });
      expect.fail('two chrome sources should throw');
    } catch (error) {
      expect((error as ContentPackError).code).toBe('conflict');
      expect((error as ContentPackError).message).toMatch(/Use one source/);
    }

    const broken = mkdtempSync(join(tmpdir(), 'content-pack-broken-'));
    cleanups.push(broken);
    writeFileSync(join(broken, 'pack.json'), '{');
    try {
      const chrome = loadSiteChrome({
        env: env({ CONTENT_PACK_DIR: broken, SITE_CHROME_CONFIG: chromeFile }),
      });
      expect(chrome.header.foreground).not.toBe('#123456');
      expect.fail('broken pack should throw');
    } catch (error) {
      expect(error).toBeInstanceOf(ContentPackError);
      expect((error as ContentPackError).message).toMatch(/not valid JSON/);
    }
  });
});

describe('content pack assets', () => {
  const previous = process.env.CONTENT_PACK_DIR;
  afterEach(() => {
    if (previous === undefined) delete process.env.CONTENT_PACK_DIR;
    else process.env.CONTENT_PACK_DIR = previous;
  });

  it('serves an asset with the product CSP even when the file mentions another policy', async () => {
    process.env.CONTENT_PACK_DIR = EXAMPLE;
    const svg = readFileSync(join(EXAMPLE, 'assets/mark.svg'), 'utf8');
    expect(svg).toContain("default-src *");
    const response = await getPackAsset(new Request('https://example.test/content-pack/mark.svg'), {
      params: Promise.resolve({ path: ['mark.svg'] }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/svg+xml');
    expect(response.headers.get('Content-Security-Policy')).toBe(
      "default-src 'none'; script-src 'none'; style-src 'none'",
    );
    expect(CONTENT_PACK_ASSET_CSP).toBe("default-src 'none'; script-src 'none'; style-src 'none'");
    expect(response.headers.get('X-Frame-Options')).toBe('DENY');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    const body = await response.text();
    expect(body).toContain('<rect');
    expect(body).toContain('default-src *');
  });

  it('does not serve a path that leaves the assets directory or a file when no pack is set', async () => {
    process.env.CONTENT_PACK_DIR = EXAMPLE;
    const escaped = await getPackAsset(new Request('https://example.test/content-pack/../pack.json'), {
      params: Promise.resolve({ path: ['..', 'pack.json'] }),
    });
    expect(escaped.status).toBe(404);
    expect(await escaped.text()).not.toContain('schemaVersion');

    const docs = await getPackAsset(new Request('https://example.test/content-pack/../docs/ops-note.json'), {
      params: Promise.resolve({ path: ['..', 'docs', 'ops-note.json'] }),
    });
    expect(docs.status).toBe(404);
    expect(await docs.text()).not.toContain('ALLOWALL');

    delete process.env.CONTENT_PACK_DIR;
    const missing = await getPackAsset(new Request('https://example.test/content-pack/mark.svg'), {
      params: Promise.resolve({ path: ['mark.svg'] }),
    });
    expect(missing.status).toBe(404);
    expect(readContentPackAsset(['mark.svg'], { env: env({}) })).toBeNull();
  });

  it('throws when the pack is configured but malformed, instead of returning an empty asset', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'content-pack-asset-bad-'));
    writeFileSync(join(dir, 'pack.json'), '{');
    process.env.CONTENT_PACK_DIR = dir;
    await expect(
      getPackAsset(new Request('https://example.test/content-pack/mark.svg'), {
        params: Promise.resolve({ path: ['mark.svg'] }),
      }),
    ).rejects.toBeInstanceOf(ContentPackError);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('content pack boot', () => {
  const previousDir = process.env.CONTENT_PACK_DIR;
  const previousRuntime = process.env.NEXT_RUNTIME;
  afterEach(() => {
    if (previousDir === undefined) delete process.env.CONTENT_PACK_DIR;
    else process.env.CONTENT_PACK_DIR = previousDir;
    if (previousRuntime === undefined) delete process.env.NEXT_RUNTIME;
    else process.env.NEXT_RUNTIME = previousRuntime;
  });

  it('fails node boot when the pack is malformed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'content-pack-boot-'));
    writeFileSync(join(dir, 'pack.json'), '{');
    process.env.CONTENT_PACK_DIR = dir;
    process.env.NEXT_RUNTIME = 'nodejs';
    await expect(register()).rejects.toBeInstanceOf(ContentPackError);
    rmSync(dir, { recursive: true, force: true });
  });

  it('does not read the pack when the runtime is not nodejs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'content-pack-edge-'));
    writeFileSync(join(dir, 'pack.json'), '{');
    process.env.CONTENT_PACK_DIR = dir;
    process.env.NEXT_RUNTIME = 'edge';
    await expect(register()).resolves.toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('content pack documentation boundary', () => {
  it('requires a host-readable deployment input without a private-repository contract', () => {
    const guide = readFileSync(join(process.cwd(), 'docs/content-pack.md'), 'utf8');
    const exampleGuide = readFileSync(join(EXAMPLE, 'README.md'), 'utf8');

    expect(guide).toContain('readable by the Node.js process during the build and at runtime');
    expect(guide).toContain('check out the content at a pinned revision');
    expect(guide).not.toContain('must be included in the deployed server bundle');
    expect(guide.toLowerCase()).not.toContain('private content repository');
    expect(exampleGuide.toLowerCase()).not.toContain('private content repository');
  });
});

describe('escapeHtml', () => {
  it('escapes the characters that would break an HTML document', () => {
    expect(escapeHtml(`<script>alert("x")</script> & 'y'`)).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;',
    );
  });
});
