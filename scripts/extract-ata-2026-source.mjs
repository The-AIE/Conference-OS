/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * extract-ata-2026-source.mjs
 *
 * Loads the `ALL_SESSIONS_2026` export straight out of
 * allthingsai-org's sessions-data.ts (63 literal object entries
 * across 14 concatenated arrays) and prints it to stdout as JSON.
 * This is the "robust extraction, not hand-copied" step required by
 * the importer: it runs the real TypeScript module through tsx's
 * loader rather than re-typing any of the 64 records by hand.
 *
 * Must be invoked through tsx (it imports a .ts file):
 *   npx tsx scripts/extract-ata-2026-source.mjs [path/to/sessions-data.ts]
 *
 * Called as a subprocess by import-ata-2026-sessions.mjs, which is
 * itself plain Node (no tsx/TS needed) — this is the only piece that
 * needs the TypeScript loader.
 */

import { pathToFileURL } from 'node:url';

const sourcePath =
  process.argv[2] || '/Users/mrhinkle/allthingsai-org/client/src/lib/sessions-data.ts';

const mod = await import(pathToFileURL(sourcePath).href);

if (!Array.isArray(mod.ALL_SESSIONS_2026)) {
  throw new Error(`ALL_SESSIONS_2026 (array export) not found in ${sourcePath}`);
}

process.stdout.write(JSON.stringify(mod.ALL_SESSIONS_2026));
