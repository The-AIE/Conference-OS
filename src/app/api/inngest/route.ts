/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { serve } from "inngest/next";
import type { NextRequest } from "next/server";
import { inngest } from "@/inngest/client";
import { functions } from "@/inngest/functions";
import { wrapProviderHandler } from "@/lib/api-validation";

const handlers = serve({
  client: inngest,
  functions,
  // isInngestServeRequest can bypass Clerk for provider traffic. Keep SDK signature checks enabled
  // for every method, including sync, so that bypass cannot register an unsigned request-derived URL.
  enableUnauthedSync: false,
});

export async function GET(req: NextRequest, context: unknown) {
  return wrapProviderHandler(() => handlers.GET(req, context));
}

export async function POST(req: NextRequest, context: unknown) {
  return wrapProviderHandler(() => handlers.POST(req, context));
}

export async function PUT(req: NextRequest, context: unknown) {
  return wrapProviderHandler(() => handlers.PUT(req, context));
}
