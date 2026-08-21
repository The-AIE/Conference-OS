#!/usr/bin/env node

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
    `Checked mutation-proof claims for guard/sensor changes at ${comparison.base}..${comparison.head}.`
  );
  reportAnalysis("Mutation proof", analysis);
  if (!analysis.passed) process.exitCode = 1;
} catch (error) {
  console.error(`Mutation proof: ERROR: ${error.message}`);
  process.exitCode = 1;
}
