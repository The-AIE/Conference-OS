/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readContentPackAsset } from '@/lib/content-pack-load';

export const dynamic = 'force-dynamic';

const MISS = {
  'Content-Type': 'text/plain; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'private, no-store',
} as const;

/**
 * Serve one file from the pack assets directory. No pack, a missing file,
 * or a path that leaves the assets directory is a 404. A pack that cannot
 * be loaded throws, so a broken pack is not an empty asset tree.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await context.params;
  const asset = readContentPackAsset(path);
  if (!asset) {
    return new Response('Not found', { status: 404, headers: MISS });
  }
  return new Response(new Uint8Array(asset.body), { headers: asset.headers });
}
