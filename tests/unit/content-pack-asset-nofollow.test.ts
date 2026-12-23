/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { cpSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import type * as NodeFs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContentPackError } from '@/lib/content-pack';
import { loadContentPack, readContentPackAsset, readValidatedPackFile } from '@/lib/content-pack-load';

const EXAMPLE = join(process.cwd(), 'config/examples/content-pack');
const SENTINEL = 'OUTSIDE-SENTINEL-ASSET';
const REPLACED = 'REPLACED-SENTINEL-ASSET';
const ASSET_SUFFIX = `${sep}assets${sep}mark.svg`;

/**
 * The inventory check and the byte read are separate. This hook runs inside
 * the open or path read that follows a fresh stamp, and it replaces the
 * validated path first. A path read would follow the new symlink or return
 * the replacement file. The no-follow descriptor read must not.
 */
vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof NodeFs>('node:fs');
  const swapOnce = (path: unknown) => {
    const hook = g.__packReadSwap;
    if (!hook || typeof path !== 'string') return;
    hook(path);
  };
  return {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      swapOnce(args[0]);
      return actual.readFileSync(...args);
    },
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      swapOnce(args[0]);
      return actual.openSync(...args);
    },
  };
});

const g = globalThis as { __packReadSwap?: ((path: string) => void) | null };

function env(values: Record<string, string | undefined>): NodeJS.ProcessEnv {
  return values as NodeJS.ProcessEnv;
}

describe('content pack asset read does not follow a post-validation symlink', () => {
  const cleanups: string[] = [];

  afterEach(() => {
    g.__packReadSwap = null;
    for (const dir of cleanups.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function tempPack(): string {
    const dir = mkdtempSync(join(tmpdir(), 'content-pack-nofollow-'));
    cpSync(EXAMPLE, dir, { recursive: true });
    cleanups.push(dir);
    return dir;
  }

  function outsideFile(): string {
    const dir = mkdtempSync(join(tmpdir(), 'content-pack-outside-'));
    cleanups.push(dir);
    const file = join(dir, 'secret.svg');
    writeFileSync(file, `<svg>${SENTINEL}</svg>`);
    return file;
  }

  function assertWithheld(dir: string) {
    let body = '';
    try {
      body = readContentPackAsset(['mark.svg'], { env: env({ CONTENT_PACK_DIR: dir }) })?.body.toString() ?? '';
    } catch (error) {
      expect(error).toBeInstanceOf(ContentPackError);
      expect((error as ContentPackError).code).toBe('escape');
      expect((error as ContentPackError).message).not.toContain(SENTINEL);
    }
    expect(body).not.toContain(SENTINEL);
  }

  it('does not serve a validated asset replaced by an escaping symlink', () => {
    const dir = tempPack();
    const secret = outsideFile();
    const deps = { env: env({ CONTENT_PACK_DIR: dir }) };
    expect(readContentPackAsset(['mark.svg'], deps)?.body.toString()).toContain('<rect');

    g.__packReadSwap = (assetPath) => {
      if (!assetPath.endsWith(ASSET_SUFFIX)) return;
      g.__packReadSwap = null;
      rmSync(assetPath);
      symlinkSync(secret, assetPath);
    };
    assertWithheld(dir);
  });

  it('does not serve a validated asset replaced by a different regular file', () => {
    const dir = tempPack();
    const deps = { env: env({ CONTENT_PACK_DIR: dir }) };
    expect(readContentPackAsset(['mark.svg'], deps)?.body.toString()).toContain('<rect');

    g.__packReadSwap = (assetPath) => {
      if (!assetPath.endsWith(ASSET_SUFFIX)) return;
      g.__packReadSwap = null;
      // Keep the validated inode allocated so the replacement cannot reuse it.
      linkSync(assetPath, `${assetPath}.keep`);
      rmSync(assetPath);
      writeFileSync(assetPath, `<svg>${REPLACED}</svg>`);
    };
    let body = '';
    try {
      body = readContentPackAsset(['mark.svg'], deps)?.body.toString() ?? '';
    } catch (error) {
      expect(error).toBeInstanceOf(ContentPackError);
      expect((error as ContentPackError).code).toBe('escape');
      expect((error as ContentPackError).message).not.toContain(REPLACED);
    }
    expect(body).not.toContain(REPLACED);
    expect(body).not.toContain('<rect');
  });

  it('does not serve a validated asset whose parent directory was replaced by an escaping symlink', () => {
    const dir = tempPack();
    const evil = mkdtempSync(join(tmpdir(), 'content-pack-evil-'));
    cleanups.push(evil);
    mkdirSync(join(evil, 'assets'));
    writeFileSync(join(evil, 'assets/mark.svg'), `<svg>${SENTINEL}</svg>`);
    const deps = { env: env({ CONTENT_PACK_DIR: dir }) };
    expect(readContentPackAsset(['mark.svg'], deps)?.body.toString()).toContain('<rect');

    g.__packReadSwap = (assetPath) => {
      if (!assetPath.endsWith(ASSET_SUFFIX)) return;
      g.__packReadSwap = null;
      const assetsDir = dirname(assetPath);
      rmSync(assetsDir, { recursive: true });
      symlinkSync(join(evil, 'assets'), assetsDir);
    };
    assertWithheld(dir);
  });

  it('does not parse prospectus JSON swapped for an outside file after validation', () => {
    const dir = tempPack();
    const prospectusPath = join(dir, 'content/prospectus/northwind-summit.json');
    const outside = mkdtempSync(join(tmpdir(), 'content-pack-prospectus-'));
    cleanups.push(outside);
    const leaked = JSON.parse(readFileSync(prospectusPath, 'utf8')) as { title: string };
    leaked.title = SENTINEL;
    const secret = join(outside, 'northwind-summit.json');
    writeFileSync(secret, JSON.stringify(leaked));
    g.__packReadSwap = (path) => {
      if (!path.endsWith(`${sep}northwind-summit.json`)) return;
      g.__packReadSwap = null;
      rmSync(path);
      symlinkSync(secret, path);
    };
    let title = '';
    try {
      title = loadContentPack({ env: env({ CONTENT_PACK_DIR: dir }) }).prospectuses['northwind-summit']?.title ?? '';
    } catch (error) {
      expect(error).toBeInstanceOf(ContentPackError);
      expect((error as ContentPackError).message).not.toContain(SENTINEL);
    }
    expect(title).not.toBe(SENTINEL);
  });

  it('reads a regular file whose device and inode still match, and refuses a stale identity', () => {
    const dir = mkdtempSync(join(tmpdir(), 'content-pack-identity-'));
    cleanups.push(dir);
    const file = join(dir, 'mark.svg');
    writeFileSync(file, '<rect ok>');
    const st = statSync(file, { bigint: true });
    const identity = { dev: st.dev, ino: st.ino };
    expect(readValidatedPackFile(file, identity, 1024).toString()).toBe('<rect ok>');

    // Hold the validated inode so a later replacement cannot reuse it.
    linkSync(file, `${file}.keep`);
    rmSync(file);
    symlinkSync(outsideFile(), file);
    let body = '';
    try {
      body = readValidatedPackFile(file, identity, 1024).toString();
    } catch (error) {
      expect(error).toBeInstanceOf(ContentPackError);
      expect((error as ContentPackError).code).toBe('escape');
      expect((error as ContentPackError).message).not.toContain(SENTINEL);
    }
    expect(body).not.toContain(SENTINEL);

    rmSync(file);
    writeFileSync(file, REPLACED);
    body = '';
    try {
      body = readValidatedPackFile(file, identity, 1024).toString();
    } catch (error) {
      expect(error).toBeInstanceOf(ContentPackError);
      expect((error as ContentPackError).code).toBe('escape');
      expect((error as ContentPackError).message).not.toContain(REPLACED);
    }
    expect(body).not.toContain(REPLACED);
  });
});
