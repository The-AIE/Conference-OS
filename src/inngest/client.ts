/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { Inngest } from "inngest";

/** Live `conference-os-ata` app id. Changing this orphans that Inngest app. */
const DEFAULT_INNGEST_APP_ID = "conference-os";

/**
 * Resolve the Inngest app id for this deployment.
 *
 * Inngest identifies apps by id within an environment, so each Vercel
 * project needs its own id. Blank / unset `INNGEST_APP_ID` keeps the
 * stable default so the live `conference-os-ata` app is not orphaned.
 *
 * Non-blank values are normalised (trim, lowercase, every run of
 * characters outside `[a-z0-9-]` becomes a single `-`, then leading and
 * trailing `-` are stripped) rather than falling back to the live ATA id:
 * an invalid second-project value such as `Conference-OS-Vercel` must not
 * silently become `conference-os`. Empty after normalisation keeps the
 * default rather than throwing at import time.
 */
export function resolveInngestAppId(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env
): string {
  const raw = env.INNGEST_APP_ID?.trim();
  if (!raw) return DEFAULT_INNGEST_APP_ID;
  const normalised = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalised || DEFAULT_INNGEST_APP_ID;
}

/**
 * Single Inngest client for the app. `id` scopes functions/events to this
 * app in the Inngest dashboard. Event/signing keys come from env — see
 * docs/runbooks/production-setup.md §5. In local dev (no keys set) the
 * Inngest Dev Server auto-discovers functions from the /api/inngest route
 * without needing real keys.
 */
export const inngest = new Inngest({ id: resolveInngestAppId() });
