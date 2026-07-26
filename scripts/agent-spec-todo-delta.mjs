#!/usr/bin/env node

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  analyzeSpecTodoDelta,
  loadComparison,
  parseQualityMetadata,
  reportAnalysis,
} from "./agent-quality-sensors-lib.mjs";

try {
  const comparison = loadComparison(process.argv.slice(2));
  const analysis = analyzeSpecTodoDelta({
    baseFiles: comparison.baseTestFiles,
    headFiles: comparison.headTestFiles,
    metadata: parseQualityMetadata(comparison.body, comparison.repository),
  });

  console.log(
    `Compared tests/spec executable todos at ${comparison.base}..${comparison.head}: ${analysis.baseCount} -> ${analysis.headCount} (${analysis.delta >= 0 ? "+" : ""}${analysis.delta}).`
  );
  reportAnalysis("Spec todo delta", analysis, [
    ["ADDED TODO", analysis.added],
    ["REMOVED TODO", analysis.removed],
  ]);
  if (!analysis.passed) process.exitCode = 1;
} catch (error) {
  console.error(`Spec todo delta: ERROR: ${error.message}`);
  process.exitCode = 1;
}
