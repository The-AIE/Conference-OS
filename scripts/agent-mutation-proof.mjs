#!/usr/bin/env node

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 *
 * Requires a Mutation-proof marker when a guard/sensor file changes. The
 * marker is a stated, reviewable claim that a mutation proof exists; it
 * is not itself a mutation proof. Issue #1487 tracks making the claim
 * enforceable.
 */

import {
  analyzeMutationProof,
  loadComparison,
  parseQualityMetadata,
  reportAnalysis,
} from "./agent-quality-sensors-lib.mjs";

try {
  const comparison = loadComparison(process.argv.slice(2));
  const analysis = analyzeMutationProof({
    changedFiles: comparison.changedFiles,
    metadata: parseQualityMetadata(comparison.body, comparison.repository),
  });

  console.log(
    `Checked stated Mutation-proof claims for guard/sensor changes at ${comparison.base}..${comparison.head}.`
  );
  reportAnalysis("Mutation-proof claim", analysis);
  if (!analysis.passed) process.exitCode = 1;
} catch (error) {
  console.error(`Mutation-proof claim: ERROR: ${error.message}`);
  process.exitCode = 1;
}
