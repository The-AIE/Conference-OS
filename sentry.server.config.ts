/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Node.js runtime Sentry init. Loaded from instrumentation.ts only when a
 * DSN is present (see register()). Absent DSN → this file is never imported.
 */

import * as Sentry from "@sentry/nextjs";
import { initSentry } from "./src/lib/sentry/init";

initSentry(Sentry);
