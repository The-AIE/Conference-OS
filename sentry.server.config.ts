/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Node.js runtime Sentry init. Loaded from instrumentation.ts only when a
 * DSN is present (see register()). Absent DSN → this file is never imported.
 */

import * as Sentry from "@sentry/nextjs";
import { initSentry } from "./src/lib/sentry/init";

initSentry(Sentry);
