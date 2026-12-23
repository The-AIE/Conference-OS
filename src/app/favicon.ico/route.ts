/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getCachedOrgRootBranding } from '@/lib/organization-root-branding';
import { resolveChromeIcons } from '@/lib/site-chrome-config';
import { loadSiteChrome, resolvePublicAsset } from '@/lib/site-chrome-load';

export const dynamic = 'force-dynamic';

/**
 * Legacy browser probes receive the product ICO bytes, never an
 * organizer-supplied redirect. A configured icon kit whose pathname matches
 * the stored favicon serves that kit's probe file instead. A missing file
 * rejects the request.
 */
export async function GET() {
  const chrome = loadSiteChrome();
  const probe = chrome.icons?.probeIcoRelativePath;
  if (chrome.icons && probe) {
    const bundle = resolveChromeIcons(await getCachedOrgRootBranding(), chrome);
    if (bundle) {
      const bytes = await readFile(resolvePublicAsset(probe));
      return new Response(new Uint8Array(bytes), {
        headers: {
          'Content-Type': 'image/vnd.microsoft.icon',
          'Cache-Control': 'public, max-age=0, must-revalidate',
        },
      });
    }
  }
  const bytes = await readFile(join(process.cwd(), 'public/icons/favicon-default.ico'));
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': 'image/vnd.microsoft.icon',
      'Cache-Control': 'public, max-age=0, must-revalidate',
    },
  });
}
