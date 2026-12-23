/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Build-time content pack check. Unset CONTENT_PACK_DIR exits 0 (neutral
 * defaults). A set path that cannot be loaded exits 1. This script must
 * not exit 0 after a failed load.
 *
 * Env files use the same precedence as `next build`: a value already in
 * the process environment wins, then `.env.production.local`, `.env.local`,
 * `.env.production`, and `.env`. `NODE_ENV=test` skips `.env.local`.
 * A missing env file is ignored. A file Next.js cannot read fails this check.
 *
 * Run with the react-server condition so the server-only marker resolves:
 *   node --conditions=react-server --import tsx scripts/check-content-pack.ts
 */

import { loadEnvConfig } from '@next/env';

import { ContentPackError } from '../src/lib/content-pack';
import { loadContentPack } from '../src/lib/content-pack-load';

const envLoadErrors: string[] = [];
loadEnvConfig(process.cwd(), false, {
  info() {},
  error(...parts: unknown[]) {
    envLoadErrors.push(parts.map((part) => (part instanceof Error ? part.message : String(part))).join(' '));
  },
});

if (envLoadErrors.length > 0) {
  process.stderr.write(`content pack failed: ${envLoadErrors.join('; ')}\n`);
  process.exitCode = 1;
} else {
  try {
    const pack = loadContentPack();
    if (pack.configured) {
      process.stdout.write(`content pack ok: ${pack.id}\n`);
    } else {
      process.stdout.write('content pack unset: neutral defaults\n');
    }
  } catch (error) {
    const message = error instanceof ContentPackError || error instanceof Error
      ? error.message
      : 'content pack failed';
    process.stderr.write(`content pack failed: ${message}\n`);
    process.exitCode = 1;
  }
}
