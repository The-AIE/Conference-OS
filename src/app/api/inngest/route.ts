/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { serve } from "inngest/next";
import type { NextRequest } from "next/server";
import { inngest } from "@/inngest/client";
import { functions } from "@/inngest/functions";
import { wrapProviderHandler } from "@/lib/api-validation";

const handlers = serve({
  client: inngest,
  functions,
  // Require a valid Inngest signature for every method, including sync. The
  // default allows an unsigned out-of-band PUT to register a request-derived
  // URL with Inngest, and middleware lets this route through without a Clerk
  // session once a signing key is configured (#1990).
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
