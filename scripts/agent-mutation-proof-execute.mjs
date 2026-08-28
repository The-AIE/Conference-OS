#!/usr/bin/env node

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 *
 * Advisory mutation-proof executor (#1487). Runs from the PR head on an
 * unprivileged pull_request rail. Parse-only claim checking stays in
 * scripts/agent-mutation-proof.mjs.
 */

import { executeMutationProofMain } from "./agent-mutation-proof-execute-lib.mjs";
import { isMainModule } from "./lib/is-main.mjs";

if (isMainModule(import.meta.url)) {
  const outcome = executeMutationProofMain(process.argv.slice(2));
  process.exitCode = outcome.exitCode;
}
