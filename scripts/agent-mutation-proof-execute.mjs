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

import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { executeMutationProofMain } from "./agent-mutation-proof-execute-lib.mjs";

function isMainModule() {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  let selfPath;
  try {
    selfPath = realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
  try {
    return realpathSync(resolve(argv1)) === selfPath;
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
    throw error;
  }
}

if (isMainModule()) {
  const result = executeMutationProofMain(process.argv.slice(2));
  process.exitCode = result.exitCode;
}
