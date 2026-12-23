/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";

// Shared literals and the logger. Nothing here reads a port or decides a promotion.

const log = createLogger("install-updates");

export const GITHUB_INSTALL_PROMOTE_TOKEN_ENV = "GITHUB_INSTALL_PROMOTE_TOKEN";

export const GITHUB_INSTALL_PROMOTE_BOT_NAME_ENV =
  "GITHUB_INSTALL_PROMOTE_BOT_NAME";

export const GITHUB_INSTALL_PROMOTE_BOT_EMAIL_ENV =
  "GITHUB_INSTALL_PROMOTE_BOT_EMAIL";

export const DEFAULT_INSTALL_REPO = "The-AIE/conference-os";

export const BLESSED_RELEASE_REF = "release";

export const FREEZE_LABEL = "freeze:live-event";

/** GitHub compare-two-commits returns at most 300 files. */
export const GITHUB_COMPARE_FILES_CAP = 300;

/** GitHub compare-two-commits returns at most 250 commits. */
export const GITHUB_COMPARE_COMMITS_CAP = 250;

export const PROMOTE_LOCK_SCOPE = "install.promote.lock";

export const PROMOTE_LOCK_TTL_MS = 120_000;

/**
 * Marks a Prisma-backed lease as COMMITTING (a requestHash suffix, not a
 * schema/enum change) once renew() confirms it right before the write.
 * A COMMITTING lease is never auto-reclaimed by TTL -- see the `renew`
 * comment in defaultPromoteLock for why this is required, not optional.
 */
export const PROMOTE_LOCK_COMMITTING_SUFFIX = "#committing";

/** Without Vercel deploy visibility, stop claiming "building" forever. */
export const DEPLOY_STATUS_UNKNOWN_AFTER_MS = 15 * 60 * 1000;

export const SCHEMA_CHANGE_BLOCKED_REASON = "schema-change-blocked";

export const SCHEMA_CHANGE_BLOCKED_MESSAGE =
  "This update includes a database change and must be applied manually. The one-button Update path only applies code-only releases.";

export const COMPARE_INCOMPLETE_REASON = "compare-incomplete";

export const NOT_PRODUCTION_REASON = "not-production";

export const PROJECT_MISMATCH_REASON = "project-mismatch";

export const REF_MISMATCH_REASON = "ref-mismatch";

export const NOT_FORWARD_REASON = "not-forward";

/**
 * Customer pin branches are `<install>/release` (e.g. `ata/release`).
 * Exact `release` / `main` are the blessed / development pointers and must
 * never be force-updated by this panel.
 */
export const CUSTOMER_PIN_BRANCH_PATTERN = /^[a-z0-9-]+\/release$/;

const USER_AGENT = "conference-os-install-updates";

const STILL_SERVING =
  "The previous version is still serving. Vercel only switches this install's domain when a Production deploy is READY.";

export const FLOATING_TARGET_REFS = new Set([
  "latest",
  "main",
  "stable",
  "next",
  "HEAD",
  "origin/main",
]);

export {
  log,
  USER_AGENT,
  STILL_SERVING,
};
