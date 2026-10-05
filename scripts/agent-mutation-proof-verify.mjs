#!/usr/bin/env node

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Trusted mutation-proof verifier (#1519). Runs only from a checkout of
 * main. Never executes PR-authored files.
 */

import { verifyMutationProofMain } from "./agent-mutation-proof-verify-lib.mjs";
import { isMainModule } from "./lib/is-main.mjs";

if (isMainModule(import.meta.url)) {
  const result = verifyMutationProofMain(process.argv.slice(2));
  process.exitCode = result.exitCode;
}
