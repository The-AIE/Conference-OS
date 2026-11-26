/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';

import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';

import {
  CONTENT_PACK_ASSET_CSP,
  CONTENT_PACK_ASSET_PREFIX,
  CONTENT_PACK_DIR_ENV,
  CONTENT_PACK_GIT_URL_ENV,
  MAX_CONTENT_PACK_ASSET_BYTES,
  MAX_CONTENT_PACK_DEPTH,
  MAX_CONTENT_PACK_ENTRIES,
  MAX_HOMEPAGE_PACK_BYTES,
  MAX_PACK_JSON_BYTES,
  MAX_PROSPECTUS_BYTES,
  MAX_SITE_CHROME_PACK_BYTES,
  ContentPackError,
  assetContentType,
  isForbiddenBasename,
  isSafeRelative,
  neutralContentPack,
  parseHomepageDocument,
  parseJsonText,
  parsePackManifest,
  parseProspectusDocument,
  type ContentPack,
  type ContentPackManifest,
  type ProspectusDocument,
} from '@/lib/content-pack';
import { parseSiteChromeJson, type SiteChromeConfig } from '@/lib/site-chrome-config';

/**
 * `CONTENT_PACK_DIR` is the install content directory. Unset means neutral
 * defaults: no prospectus documents, no homepage file, no site chrome from
 * a pack. A set path that is missing, unreadable, or not a valid pack
 * throws. It does not fall back to the neutral pack.
 *
 * `CONTENT_PACK_GIT_URL` is refused. Checking out a pinned commit is an
 * owner deploy step. This process does not fetch a private repository.
 */

export type ContentPackLoadDeps = {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  /**
   * Test observer for a pack file. Parsed and served bytes come from the
   * no-follow descriptor, not from this callback. A throw still fails the read.
   */
  readText?: (path: string) => string;
};

export type PackFileIdentity = { dev: bigint; ino: bigint };

export type ContentPackAsset = {
  body: Buffer;
  headers: Record<string, string>;
};

type PackFile = { rel: string; real: string; size: number; dev: bigint; ino: bigint };

type LoadedPack = {
  pack: ContentPack;
  root: string | null;
  files: Map<string, PackFile>;
  directories: readonly DirStamp[];
  /** Metadata taken before pack JSON is read. Null when no pack is configured. */
  beforeRead: PackStamp | null;
};

type DirStamp = { rel: string; mtimeNs: string; ctimeNs: string; size: string };

type FileStamp = {
  rel: string;
  linkMtimeNs: string;
  linkCtimeNs: string;
  linkSize: string;
  realMtimeNs: string;
  realCtimeNs: string;
  realSize: string;
};

type PackStamp = { directories: DirStamp[]; files: FileStamp[] };

type AssetCache = {
  cwd: string;
  dir: string;
  gitUrl: string;
  readText: ContentPackLoadDeps['readText'];
  loaded: LoadedPack;
  stamp: PackStamp;
};

/**
 * Asset reads reuse one validated inventory. The next read loads again when
 * the directory, working directory, or text reader changes, or when a pack
 * directory or pack file mtime, ctime, or size changes. Empty directories
 * are part of that stamp, and each directory is stamped before it is listed.
 * A file created during the load changes that stamp, so the missed inventory
 * is not cached. The stamp is taken before pack JSON is read and checked
 * again after that read, so an in-place rewrite during the parse is not
 * cached. A failed reload throws and does not serve the previous file.
 * The byte read does not trust that stamp. It opens with `O_NOFOLLOW` and
 * serves the descriptor only when that descriptor is the same regular file
 * recorded at validation. A symlink or a different file is not served.
 */
let assetCache: AssetCache | null = null;

function errorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) return String((error as { code: unknown }).code);
  return '';
}

function inside(root: string, abs: string): boolean {
  const resolved = resolve(abs);
  return resolved === root || resolved.startsWith(root + sep);
}

function filesystemPath(raw: string, cwd: string): string {
  if (raw.includes('\0') || /^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    throw new ContentPackError('invalid', `${CONTENT_PACK_DIR_ENV} must be a filesystem path`);
  }
  return isAbsolute(raw) ? raw : resolve(cwd, raw);
}

function readBounded(
  file: PackFile,
  max: number,
  label: string,
  readText: ((path: string) => string) | undefined,
): string {
  let bytes: Buffer;
  try {
    bytes = readValidatedPackFile(file.real, file, max);
  } catch (error) {
    if (error instanceof ContentPackError) {
      if (error.code === 'invalid' && /too large/.test(error.message)) {
        throw new ContentPackError('invalid', `${label} is too large`);
      }
      if (error.code === 'escape') {
        throw new ContentPackError('escape', `content pack path escapes the pack directory (${label})`);
      }
      if (error.code === 'unreadable') {
        throw new ContentPackError('unreadable', `${label} cannot be read`);
      }
      throw error;
    }
    throw new ContentPackError('unreadable', `${label} cannot be read`);
  }
  // Tests count reads and plant files here. Their return value is not the
  // document: a callback that follows a swapped symlink must not replace it.
  if (readText) {
    let observed: string;
    try {
      observed = readText(file.real);
    } catch {
      throw new ContentPackError('unreadable', `${label} cannot be read`);
    }
    if (typeof observed !== 'string') throw new ContentPackError('unreadable', `${label} cannot be read`);
    if (Buffer.byteLength(observed) > max) throw new ContentPackError('invalid', `${label} is too large`);
  }
  const text = bytes.toString('utf8');
  if (Buffer.byteLength(text) > max) throw new ContentPackError('invalid', `${label} is too large`);
  return text;
}

function packFile(rel: string, real: string, st: { dev: bigint; ino: bigint; size: bigint }): PackFile {
  if (st.size > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ContentPackError('invalid', `content pack file is too large (${rel})`);
  }
  return { rel, real, size: Number(st.size), dev: st.dev, ino: st.ino };
}

function walk(root: string): { files: Map<string, PackFile>; directories: DirStamp[] } {
  const files = new Map<string, PackFile>();
  const directories: DirStamp[] = [];
  const stack = [root];
  let seen = 0;
  while (stack.length > 0) {
    const dir = stack.pop();
    if (!dir) break;
    // Stamp before listing. A file created after the listing then changes
    // this mtime, so the inventory cannot be cached as fresh.
    const dirRel = dir === root ? '' : relative(root, dir).split(sep).join('/');
    try {
      // `*Ns` timestamps exist only when bigint is requested.
      const st = lstatSync(dir, { bigint: true });
      directories.push({
        rel: dirRel,
        mtimeNs: st.mtimeNs.toString(),
        ctimeNs: st.ctimeNs.toString(),
        size: st.size.toString(),
      });
    } catch {
      throw new ContentPackError('unreadable', `${CONTENT_PACK_DIR_ENV} directory cannot be read`);
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      throw new ContentPackError('unreadable', `${CONTENT_PACK_DIR_ENV} directory cannot be read`);
    }
    for (const entry of entries) {
      seen += 1;
      if (seen > MAX_CONTENT_PACK_ENTRIES) {
        throw new ContentPackError('invalid', 'content pack has too many files');
      }
      const abs = resolve(dir, entry.name);
      const rel = relative(root, abs).split(sep).join('/');
      if (rel === '.git' || rel.startsWith('.git/')) continue;
      if (rel.split('/').length > MAX_CONTENT_PACK_DEPTH) {
        throw new ContentPackError('invalid', `content pack path is too deep (${rel})`);
      }
      if (isForbiddenBasename(entry.name)) {
        throw new ContentPackError(
          'forbidden',
          `${rel}: content pack cannot override security headers or auth config`,
        );
      }
      if (entry.isSymbolicLink()) {
        let real: string;
        try {
          real = realpathSync(abs);
        } catch {
          throw new ContentPackError('unreadable', `content pack symlink cannot be read (${rel})`);
        }
        if (!inside(root, real)) {
          throw new ContentPackError('escape', `content pack path escapes the pack directory (${rel})`);
        }
        let linked;
        try {
          linked = statSync(real, { bigint: true });
        } catch {
          throw new ContentPackError('unreadable', `content pack symlink cannot be read (${rel})`);
        }
        if (linked.isDirectory()) {
          throw new ContentPackError('escape', `content pack symlink directory is not allowed (${rel})`);
        }
        if (!linked.isFile()) {
          throw new ContentPackError('invalid', `content pack path is not a file (${rel})`);
        }
        files.set(rel, packFile(rel, real, linked));
        continue;
      }
      if (entry.isDirectory()) {
        stack.push(abs);
        continue;
      }
      if (!entry.isFile()) {
        throw new ContentPackError('invalid', `content pack path is not a file (${rel})`);
      }
      let real: string;
      let linked;
      try {
        real = realpathSync(abs);
        linked = statSync(real, { bigint: true });
      } catch {
        throw new ContentPackError('unreadable', `content pack file cannot be read (${rel})`);
      }
      if (!inside(root, real)) {
        throw new ContentPackError('escape', `content pack path escapes the pack directory (${rel})`);
      }
      if (!linked.isFile()) {
        throw new ContentPackError('invalid', `content pack path is not a file (${rel})`);
      }
      files.set(rel, packFile(rel, real, linked));
    }
  }
  return { files, directories };
}

function optionalMeta(rel: string, files: Map<string, PackFile>, expected: Set<string>): void {
  if (files.has(rel)) expected.add(rel);
}

function canonicalUnderDocs(root: string, real: string): boolean {
  const rel = relative(root, resolve(real)).split(sep).join('/');
  return rel === 'docs' || rel.startsWith('docs/');
}

function assertAssetFile(root: string, file: PackFile): void {
  if (file.size > MAX_CONTENT_PACK_ASSET_BYTES) {
    throw new ContentPackError('invalid', `content pack asset is too large (${file.rel})`);
  }
  if (file.rel.includes('#') || file.rel.includes('?') || file.rel.includes('%')) {
    throw new ContentPackError('invalid', `content pack asset name is ambiguous (${file.rel})`);
  }
  if (canonicalUnderDocs(root, file.real)) {
    throw new ContentPackError('escape', `content pack asset resolves into docs (${file.rel})`);
  }
  const declared = assetContentType(file.rel);
  const actual = assetContentType(file.real);
  if (declared === null || actual === null) {
    throw new ContentPackError('invalid', `content pack asset type is not served (${file.rel})`);
  }
  if (declared !== actual) {
    throw new ContentPackError('invalid', `content pack asset type does not match its target (${file.rel})`);
  }
}

function assertResolvedInput(root: string, file: PackFile): void {
  if (canonicalUnderDocs(root, file.real)) {
    throw new ContentPackError('escape', `content pack path resolves into docs (${file.rel})`);
  }
}

function heroAssets(doc: ProspectusDocument, assetRoot: string | null, files: Map<string, PackFile>): void {
  if (!doc.hero || !doc.hero.src.startsWith(`${CONTENT_PACK_ASSET_PREFIX}/`)) return;
  if (!assetRoot) {
    throw new ContentPackError('invalid', 'prospectus hero asset requires an assets directory');
  }
  const rel = `${assetRoot}/${doc.hero.src.slice(CONTENT_PACK_ASSET_PREFIX.length + 1)}`;
  if (!files.has(rel)) {
    throw new ContentPackError('missing', `prospectus hero asset is missing (${rel})`);
  }
}

function load(deps: ContentPackLoadDeps): LoadedPack {
  const env = deps.env ?? process.env;
  const gitUrl = env[CONTENT_PACK_GIT_URL_ENV];
  if (typeof gitUrl === 'string' && gitUrl.trim().length > 0) {
    throw new ContentPackError(
      'invalid',
      `${CONTENT_PACK_GIT_URL_ENV} is not a content-pack loader. Check out a pinned commit into ${CONTENT_PACK_DIR_ENV}. This build does not fetch a private repository.`,
    );
  }
  const raw = env[CONTENT_PACK_DIR_ENV];
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { pack: neutralContentPack(), root: null, files: new Map(), directories: [], beforeRead: null };
  }
  const cwd = deps.cwd ?? process.cwd();
  const configured = filesystemPath(raw.trim(), cwd);
  let rootStat;
  try {
    rootStat = lstatSync(configured);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      throw new ContentPackError('missing', `${CONTENT_PACK_DIR_ENV} is missing (${configured})`);
    }
    throw new ContentPackError('unreadable', `${CONTENT_PACK_DIR_ENV} cannot be read (${configured})`);
  }
  let root: string;
  try {
    root = realpathSync(configured);
  } catch {
    throw new ContentPackError('unreadable', `${CONTENT_PACK_DIR_ENV} cannot be read (${configured})`);
  }
  let rootIsDir = false;
  try {
    rootIsDir = statSync(root).isDirectory();
  } catch {
    throw new ContentPackError('unreadable', `${CONTENT_PACK_DIR_ENV} cannot be read (${configured})`);
  }
  if (!rootIsDir || (!rootStat.isDirectory() && !rootStat.isSymbolicLink())) {
    throw new ContentPackError('not-directory', `${CONTENT_PACK_DIR_ENV} is not a directory (${configured})`);
  }
  const walked = walk(root);
  const files = walked.files;
  const beforeRead = takeStamp(root, files, walked.directories);
  const readText = deps.readText;
  const manifestFile = files.get('pack.json');
  if (!manifestFile) throw new ContentPackError('missing', 'content pack pack.json is missing');
  assertResolvedInput(root, manifestFile);
  const manifest = parsePackManifest(
    parseJsonText(readBounded(manifestFile, MAX_PACK_JSON_BYTES, 'pack.json', readText), 'pack.json'),
  );
  const siteChrome = readSiteChrome(root, manifest, files, readText);
  const homepage = readHomepage(root, manifest, files, readText);
  const prospectuses: Record<string, ProspectusDocument> = {};
  for (const [slug, rel] of Object.entries(manifest.prospectus)) {
    const file = files.get(rel);
    if (!file) throw new ContentPackError('missing', `content pack prospectus is missing (${rel})`);
    assertResolvedInput(root, file);
    const doc = parseProspectusDocument(
      parseJsonText(readBounded(file, MAX_PROSPECTUS_BYTES, rel, readText), rel),
      slug,
    );
    heroAssets(doc, manifest.assets, files);
    prospectuses[slug] = doc;
  }
  assertExpectedFiles(root, manifest, files);
  return {
    pack: {
      configured: true,
      id: manifest.id,
      siteChrome,
      homepage,
      prospectuses,
      assets: manifest.assets,
    },
    root,
    files,
    directories: walked.directories,
    beforeRead,
  };
}

function readSiteChrome(
  root: string,
  manifest: ContentPackManifest,
  files: Map<string, PackFile>,
  readText: ((path: string) => string) | undefined,
): SiteChromeConfig | null {
  if (!manifest.siteChrome) return null;
  const file = files.get(manifest.siteChrome);
  if (!file) throw new ContentPackError('missing', `content pack site chrome is missing (${manifest.siteChrome})`);
  assertResolvedInput(root, file);
  const text = readBounded(file, MAX_SITE_CHROME_PACK_BYTES, manifest.siteChrome, readText);
  parseJsonText(text, manifest.siteChrome);
  try {
    return parseSiteChromeJson(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'invalid site chrome';
    throw new ContentPackError('invalid', `site chrome: ${message}`);
  }
}

function readHomepage(
  root: string,
  manifest: ContentPackManifest,
  files: Map<string, PackFile>,
  readText: ((path: string) => string) | undefined,
): ContentPack['homepage'] {
  if (!manifest.homepage) return null;
  const file = files.get(manifest.homepage);
  if (!file) throw new ContentPackError('missing', `content pack homepage is missing (${manifest.homepage})`);
  assertResolvedInput(root, file);
  return parseHomepageDocument(
    parseJsonText(readBounded(file, MAX_HOMEPAGE_PACK_BYTES, manifest.homepage, readText), manifest.homepage),
  );
}

function assertExpectedFiles(root: string, manifest: ContentPackManifest, files: Map<string, PackFile>): void {
  const expected = new Set<string>(['pack.json']);
  optionalMeta('README.md', files, expected);
  optionalMeta('.gitignore', files, expected);
  if (manifest.siteChrome) expected.add(manifest.siteChrome);
  if (manifest.homepage) expected.add(manifest.homepage);
  for (const rel of Object.values(manifest.prospectus)) expected.add(rel);
  if (manifest.assets) {
    const assetsPath = resolve(root, manifest.assets);
    let assetsIsDir = false;
    try {
      assetsIsDir = statSync(assetsPath).isDirectory() && inside(root, realpathSync(assetsPath));
    } catch {
      assetsIsDir = false;
    }
    if (!assetsIsDir) {
      throw new ContentPackError('missing', `content pack assets directory is missing (${manifest.assets})`);
    }
    const prefix = `${manifest.assets}/`;
    for (const file of files.values()) {
      if (file.rel.startsWith(prefix)) {
        assertAssetFile(root, file);
        expected.add(file.rel);
      }
    }
  }
  for (const file of files.values()) {
    // Directories are not recorded. Only files under docs/ are unparsed
    // install notes. A file whose relative path is exactly `docs` is unexpected.
    if (file.rel.startsWith('docs/')) continue;
    if (!expected.has(file.rel)) {
      throw new ContentPackError('invalid', `unexpected content pack file (${file.rel})`);
    }
    if (!isSafeRelative(file.rel) && file.rel !== 'pack.json' && file.rel !== 'README.md' && file.rel !== '.gitignore') {
      throw new ContentPackError('escape', `content pack path escapes the pack directory (${file.rel})`);
    }
  }
}

function envText(value: string | undefined): string {
  return typeof value === 'string' ? value : '';
}

function emptyStamp(): PackStamp {
  return { directories: [], files: [] };
}

function takeStamp(root: string, files: Map<string, PackFile>, directoryStamps: readonly DirStamp[]): PackStamp | null {
  // Directory stamps come from the listing. Statting them again would record
  // the mtime from after a file was created and hide the miss.
  const seen = new Set<string>();
  for (const dir of directoryStamps) {
    if (seen.has(dir.rel)) return null;
    seen.add(dir.rel);
  }
  if (!seen.has('')) return null;
  const fileStamps: FileStamp[] = [];
  for (const file of files.values()) {
    const parts = file.rel.split('/');
    let parent = '';
    for (let index = 0; index < parts.length - 1; index += 1) {
      const part = parts[index];
      if (!part) return null;
      parent = parent.length === 0 ? part : `${parent}/${part}`;
      if (!seen.has(parent)) return null;
    }
    try {
      const link = lstatSync(resolve(root, file.rel), { bigint: true });
      const real = statSync(file.real, { bigint: true });
      fileStamps.push({
        rel: file.rel,
        linkMtimeNs: link.mtimeNs.toString(),
        linkCtimeNs: link.ctimeNs.toString(),
        linkSize: link.size.toString(),
        realMtimeNs: real.mtimeNs.toString(),
        realCtimeNs: real.ctimeNs.toString(),
        realSize: real.size.toString(),
      });
    } catch {
      return null;
    }
  }
  return { directories: directoryStamps.slice(), files: fileStamps };
}

function stampFresh(root: string, stamp: PackStamp): boolean {
  for (const dir of stamp.directories) {
    const abs = dir.rel.length === 0 ? root : resolve(root, dir.rel);
    try {
      const st = lstatSync(abs, { bigint: true });
      if (
        st.mtimeNs.toString() !== dir.mtimeNs
        || st.ctimeNs.toString() !== dir.ctimeNs
        || st.size.toString() !== dir.size
      ) return false;
    } catch {
      return false;
    }
  }
  for (const file of stamp.files) {
    try {
      const path = resolve(root, file.rel);
      const link = lstatSync(path, { bigint: true });
      const real = statSync(link.isSymbolicLink() ? realpathSync(path) : path, { bigint: true });
      if (
        link.mtimeNs.toString() !== file.linkMtimeNs
        || link.ctimeNs.toString() !== file.linkCtimeNs
        || link.size.toString() !== file.linkSize
      ) return false;
      if (
        real.mtimeNs.toString() !== file.realMtimeNs
        || real.ctimeNs.toString() !== file.realCtimeNs
        || real.size.toString() !== file.realSize
      ) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function sameAssetRequest(cache: AssetCache, deps: ContentPackLoadDeps): boolean {
  const env = deps.env ?? process.env;
  const cwd = deps.cwd ?? process.cwd();
  return cache.cwd === cwd
    && cache.dir === envText(env[CONTENT_PACK_DIR_ENV])
    && cache.gitUrl === envText(env[CONTENT_PACK_GIT_URL_ENV])
    && cache.readText === deps.readText;
}

function cachedPackFresh(cache: AssetCache, deps: ContentPackLoadDeps): boolean {
  if (!cache.loaded.root) return !cache.loaded.pack.configured;
  const env = deps.env ?? process.env;
  const raw = env[CONTENT_PACK_DIR_ENV];
  if (typeof raw !== 'string' || raw.trim().length === 0) return false;
  try {
    const cwd = deps.cwd ?? process.cwd();
    const root = realpathSync(filesystemPath(raw.trim(), cwd));
    if (root !== cache.loaded.root) return false;
    return stampFresh(root, cache.stamp);
  } catch {
    return false;
  }
}

/**
 * Read `path` from one descriptor. `O_NOFOLLOW` refuses a symlink in the
 * final component. The descriptor must be a regular file with the device
 * and inode recorded at validation, so a different file swapped in at that
 * path — including through a replaced parent directory — is not returned.
 * Where `O_NOFOLLOW` is unavailable the read fails closed.
 */
export function readValidatedPackFile(path: string, identity: PackFileIdentity, maxBytes: number): Buffer {
  const noFollow = constants.O_NOFOLLOW;
  if (typeof noFollow !== 'number' || noFollow === 0) {
    throw new ContentPackError('unreadable', 'content pack file cannot be read without O_NOFOLLOW');
  }
  let fd: number | undefined;
  try {
    try {
      // O_NONBLOCK lets a replaced fifo fail the isFile check instead of blocking.
      const nonBlock = typeof constants.O_NONBLOCK === 'number' ? constants.O_NONBLOCK : 0;
      fd = openSync(path, constants.O_RDONLY | noFollow | nonBlock);
    } catch (error) {
      if (errorCode(error) === 'ELOOP') {
        throw new ContentPackError('escape', 'content pack path escapes the pack directory');
      }
      throw new ContentPackError('unreadable', 'content pack file cannot be read');
    }
    const st = fstatSync(fd, { bigint: true });
    if (!st.isFile() || st.dev !== identity.dev || st.ino !== identity.ino) {
      throw new ContentPackError('escape', 'content pack path escapes the pack directory');
    }
    if (st.size > BigInt(maxBytes)) {
      throw new ContentPackError('invalid', 'content pack file is too large');
    }
    const body = readFileSync(fd);
    if (body.length > maxBytes) {
      throw new ContentPackError('invalid', 'content pack file is too large');
    }
    return body;
  } catch (error) {
    if (error instanceof ContentPackError) throw error;
    throw new ContentPackError('unreadable', 'content pack file cannot be read');
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // The read already succeeded or failed. Closing must not hide that.
      }
    }
  }
}

function loadForAsset(deps: ContentPackLoadDeps): LoadedPack {
  const cached = assetCache;
  if (cached && sameAssetRequest(cached, deps) && cachedPackFresh(cached, deps)) {
    return cached.loaded;
  }
  const loaded = load(deps);
  const stamp = loaded.root ? loaded.beforeRead : emptyStamp();
  if (!stamp) return loaded;
  if (loaded.root && !stampFresh(loaded.root, stamp)) return loaded;
  const env = deps.env ?? process.env;
  assetCache = {
    cwd: deps.cwd ?? process.cwd(),
    dir: envText(env[CONTENT_PACK_DIR_ENV]),
    gitUrl: envText(env[CONTENT_PACK_GIT_URL_ENV]),
    readText: deps.readText,
    loaded,
    stamp,
  };
  return loaded;
}

export function loadContentPack(deps: ContentPackLoadDeps = {}): ContentPack {
  return load(deps).pack;
}

export function assertContentPackLoads(deps: ContentPackLoadDeps = {}): void {
  loadContentPack(deps);
}

export function readContentPackAsset(
  segments: readonly string[],
  deps: ContentPackLoadDeps = {},
): ContentPackAsset | null {
  const loaded = loadForAsset(deps);
  if (!loaded.pack.configured || !loaded.pack.assets || !loaded.root) return null;
  if (!Array.isArray(segments) || segments.length < 1 || segments.length > MAX_CONTENT_PACK_DEPTH) return null;
  for (const segment of segments) {
    if (typeof segment !== 'string' || segment.length === 0 || segment === '.' || segment === '..') return null;
    if (segment.includes('/') || segment.includes('\\') || segment.includes('\0')) return null;
  }
  const rel = `${loaded.pack.assets}/${segments.join('/')}`;
  const file = loaded.files.get(rel);
  if (!file || !inside(loaded.root, file.real) || canonicalUnderDocs(loaded.root, file.real)) return null;
  const contentType = assetContentType(file.rel);
  const realType = assetContentType(file.real);
  if (!contentType || contentType !== realType) return null;
  let body: Buffer;
  try {
    body = readValidatedPackFile(file.real, file, MAX_CONTENT_PACK_ASSET_BYTES);
  } catch (error) {
    if (error instanceof ContentPackError && error.code === 'escape') {
      throw new ContentPackError('escape', `content pack path escapes the pack directory (${rel})`);
    }
    if (error instanceof ContentPackError && error.code === 'invalid') {
      throw new ContentPackError('invalid', `content pack asset is too large (${rel})`);
    }
    throw new ContentPackError('unreadable', `content pack asset cannot be read (${rel})`);
  }
  return {
    body,
    headers: {
      'Content-Type': contentType,
      'Content-Security-Policy': CONTENT_PACK_ASSET_CSP,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Cache-Control': 'public, max-age=3600',
    },
  };
}
