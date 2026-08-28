#!/usr/bin/env node

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
