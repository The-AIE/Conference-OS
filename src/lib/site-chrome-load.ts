/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';

import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';

import { loadContentPack } from '@/lib/content-pack-load';
import { ContentPackError } from '@/lib/content-pack';
import {
  neutralSiteChrome,
  parseSiteChromeJson,
  SiteChromeConfigError,
  type SiteChromeConfig,
} from '@/lib/site-chrome-config';

/**
 * `SITE_CHROME_CONFIG` points at the install's chrome file, which lives
 * outside this repository's code. Unset means the neutral product chrome.
 * A set path that is missing, unreadable, not a regular file, empty, or
 * invalid throws. It does not fall back to the neutral chrome.
 */
export const SITE_CHROME_CONFIG_ENV = 'SITE_CHROME_CONFIG';

export type SiteChromeLoadDeps = {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  readFileSync?: (path: string) => string;
  statSync?: (path: string) => { isFile: () => boolean };
};

export function loadSiteChrome(deps: SiteChromeLoadDeps = {}): SiteChromeConfig {
  const env = deps.env ?? process.env;
  // A configured pack that cannot be read must fail here too. Falling
  // through to SITE_CHROME_CONFIG or the neutral chrome would hide it.
  const pack = loadContentPack({ env, cwd: deps.cwd, readText: deps.readFileSync });
  const raw = env[SITE_CHROME_CONFIG_ENV];
  const direct = typeof raw === 'string' ? raw.trim() : '';
  if (pack.configured && pack.siteChrome && direct.length > 0) {
    throw new ContentPackError(
      'conflict',
      'CONTENT_PACK_DIR site chrome and SITE_CHROME_CONFIG are both set. Use one source.',
    );
  }
  if (pack.configured && pack.siteChrome) return pack.siteChrome;
  if (direct.length === 0) return neutralSiteChrome();
  const configured = direct;
  if (configured.includes('\0') || /^[a-z][a-z0-9+.-]*:/i.test(configured)) {
    throw new SiteChromeConfigError('invalid', `${SITE_CHROME_CONFIG_ENV} must be a filesystem path`);
  }
  const cwd = deps.cwd ?? process.cwd();
  const path = isAbsolute(configured) ? configured : resolve(cwd, configured);
  const stat = deps.statSync ?? statSync;
  let info: { isFile: () => boolean };
  try {
    info = stat(path);
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    if (code === 'ENOENT') {
      throw new SiteChromeConfigError('missing', `${SITE_CHROME_CONFIG_ENV} file is missing (${path})`);
    }
    throw new SiteChromeConfigError('unreadable', `${SITE_CHROME_CONFIG_ENV} file cannot be read (${path})`);
  }
  if (!info.isFile()) {
    throw new SiteChromeConfigError('not-file', `${SITE_CHROME_CONFIG_ENV} is not a file (${path})`);
  }
  const read = deps.readFileSync ?? ((file: string) => readFileSync(file, 'utf8'));
  let text: string;
  try {
    text = read(path);
  } catch {
    throw new SiteChromeConfigError('unreadable', `${SITE_CHROME_CONFIG_ENV} file cannot be read (${path})`);
  }
  if (typeof text !== 'string') {
    throw new SiteChromeConfigError('unreadable', `${SITE_CHROME_CONFIG_ENV} file cannot be read (${path})`);
  }
  return parseSiteChromeJson(text);
}

/**
 * Resolve an install-configured path under `public/`. A path that escapes
 * that directory throws. A missing file is the caller's read error, not a
 * substitute asset.
 */
export function resolvePublicAsset(relativePath: string, cwd = process.cwd()): string {
  if (!relativePath || relativePath.startsWith('/') || relativePath.includes('\0') || relativePath.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    throw new SiteChromeConfigError('invalid', 'site chrome asset path escapes public/');
  }
  const root = resolve(cwd, 'public');
  const abs = resolve(root, relativePath);
  if (abs !== root && !abs.startsWith(root + sep)) {
    throw new SiteChromeConfigError('invalid', 'site chrome asset path escapes public/');
  }
  return abs;
}
