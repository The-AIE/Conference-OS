/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Thin CLI for the ATA production homepage apply path (#1947).
 *
 *   npx tsx scripts/apply-production-homepage-manifest.ts --manifest-sha256=<hex> [--apply]
 *
 * All authorization, hashing, targeting, and writes live in
 * `runProductionApply`. This file only forwards argv and the exit code.
 */

import { isMainModule } from './lib/is-main.mjs';
import { runProductionApply } from './seed-homepage-sections';

if (isMainModule(import.meta.url)) {
  void runProductionApply({ argv: process.argv.slice(2) }).then((exitCode) => {
    process.exitCode = exitCode;
  });
}
