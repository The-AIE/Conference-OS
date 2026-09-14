/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getCachedOrgRootBranding } from '@/lib/organization-root-branding';
import { resolveOrganizationIcons } from '@/lib/site-favicon';

export const dynamic = 'force-dynamic';

/** Legacy browser probes receive ICO bytes, never an organizer-supplied redirect. */
export async function GET() {
  const selection = resolveOrganizationIcons(await getCachedOrgRootBranding());
  // Literal paths allow Next's file tracer to include both possible assets.
  const bytes = selection.kind === 'atai-bundle'
    ? await readFile(join(process.cwd(), 'public/brand/atai-favicon-v1/favicon.ico'))
    : await readFile(join(process.cwd(), 'public/icons/favicon-default.ico'));
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': 'image/vnd.microsoft.icon',
      'Cache-Control': 'public, max-age=0, must-revalidate',
    },
  });
}
