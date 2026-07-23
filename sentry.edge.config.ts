/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Edge runtime Sentry init (middleware / edge routes). Loaded from
 * instrumentation.ts only when a DSN is present.
 */

import * as Sentry from "@sentry/nextjs";
import { initSentry } from "./src/lib/sentry/init";

initSentry(Sentry);
