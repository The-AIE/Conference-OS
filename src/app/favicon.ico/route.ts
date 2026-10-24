/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const dynamic = 'force-dynamic';

/**
 * Legacy browser probes receive the product ICO bytes, never an
 * organizer-supplied redirect. A missing file rejects the request.
 */
export async function GET() {
  const bytes = await readFile(join(process.cwd(), 'public/icons/favicon-default.ico'));
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': 'image/vnd.microsoft.icon',
      'Cache-Control': 'public, max-age=0, must-revalidate',
    },
  });
}
