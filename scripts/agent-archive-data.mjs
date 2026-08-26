#!/usr/bin/env node

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 *
 * Requires an Archive-data marker when a real-content archive file or the
 * seed-real-content manifest changes. The marker is a stated, reviewable
 * claim that the archive-data change is intentional; it is not itself
 * proof the content is real.
 */

import {
  analyzeArchiveDataMarker,
  detectArchiveNonRegularEntries,
  loadComparison,
  parseQualityMetadata,
  reportAnalysis,
  resolveArchiveDataTriggerPaths,
} from "./agent-quality-sensors-lib.mjs";

try {
  const comparison = loadComparison(process.argv.slice(2));
  const triggerPaths = resolveArchiveDataTriggerPaths(
    comparison.base,
    comparison.head
  );
  const nonRegularEntries = detectArchiveNonRegularEntries(
    comparison.base,
    comparison.head,
    triggerPaths,
    { changedFiles: comparison.changedFiles }
  );
  const analysis = analyzeArchiveDataMarker({
    changedFiles: comparison.changedFiles,
    triggerPaths,
    metadata: parseQualityMetadata(comparison.body, comparison.repository),
    nonRegularEntries,
  });

  console.log(
    `Checked stated Archive-data claims for archive-data changes at ${comparison.base}..${comparison.head}.`
  );
  reportAnalysis("Archive-data claim", analysis);
  if (!analysis.passed) process.exitCode = 1;
} catch (error) {
  console.error(`Archive-data claim: ERROR: ${error.message}`);
  process.exitCode = 1;
}
