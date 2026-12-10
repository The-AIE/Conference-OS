/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { NextRequest } from 'next/server';
import { createRouteHandler } from 'uploadthing/next';
import { ourFileRouter } from '@/lib/uploadthing/router';
import { wrapProviderHandler } from '@/lib/api-validation';

const handlers = createRouteHandler({
  router: ourFileRouter,
});

export async function GET(request: NextRequest) {
  return wrapProviderHandler(() => handlers.GET(request));
}

export async function POST(request: NextRequest) {
  return wrapProviderHandler(() => handlers.POST(request));
}
