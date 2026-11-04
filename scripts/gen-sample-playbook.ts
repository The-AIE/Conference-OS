#!/usr/bin/env -S npx tsx
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Regenerate src/lib/sample-playbook.json from the fictional sample plan.
 *
 *   npx tsx scripts/gen-sample-playbook.ts           # write
 *   npx tsx scripts/gen-sample-playbook.ts --check   # exit 1 on drift
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSamplePlaybookCatalog } from '../src/lib/sample-playbook';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const htmlPath = join(root, 'docs/examples/sample-organizer-plan.html');
const jsonPath = join(root, 'src/lib/sample-playbook.json');

const built = buildSamplePlaybookCatalog(readFileSync(htmlPath, 'utf8'));
if (!built.ok) {
  console.error(`sample plan did not parse: ${built.error}`);
  process.exit(1);
}
const next = `${JSON.stringify(built.catalog, null, 2)}\n`;

if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(jsonPath, 'utf8');
  } catch {
    // missing file is drift
  }
  if (current !== next) {
    console.error('src/lib/sample-playbook.json is stale; run npx tsx scripts/gen-sample-playbook.ts');
    process.exit(1);
  }
  console.log('sample-playbook.json is current');
} else {
  writeFileSync(jsonPath, next);
  console.log(
    `wrote ${jsonPath}: ${built.catalog.items.length} tasks, ${built.catalog.sections.length} sections`
  );
}
