#!/usr/bin/env node

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  analyzeTestIntegrity,
  loadComparison,
  parseQualityMetadata,
  reportAnalysis,
} from "./agent-quality-sensors-lib.mjs";

try {
  const comparison = loadComparison(process.argv.slice(2));
  const analysis = analyzeTestIntegrity({
    baseFiles: comparison.baseTestFiles,
    headFiles: comparison.headTestFiles,
    metadata: parseQualityMetadata(comparison.body, comparison.repository),
  });

  console.log(
    `Compared direct test definitions and heuristic assertion signals at ${comparison.base}..${comparison.head}.`
  );
  reportAnalysis("Test integrity", analysis, [
    ["REMOVED TEST", analysis.removedDefinitions],
    ["NEW SKIP/TODO/ONLY", analysis.newlyRestricted],
    ["REMOVED UNSUPPORTED REGISTRATION", analysis.removedUnsupportedDefinitions],
    ["ADDED UNSUPPORTED REGISTRATION", analysis.addedUnsupportedDefinitions],
  ]);
  if (!analysis.passed) process.exitCode = 1;
} catch (error) {
  console.error(`Test integrity: ERROR: ${error.message}`);
  process.exitCode = 1;
}
