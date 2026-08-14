/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { NextRequest } from 'next/server';
import { createRouteHandler } from 'uploadthing/next';
import { ourFileRouter } from './core';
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
