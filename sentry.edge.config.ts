/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Edge runtime Sentry init (middleware / edge routes). Loaded from
 * instrumentation.ts only when a DSN is present.
 */

import * as Sentry from "@sentry/nextjs";
import { initSentry } from "./src/lib/sentry/init";

initSentry(Sentry);
