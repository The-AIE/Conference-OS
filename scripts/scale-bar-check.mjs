/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainModule } from './lib/is-main.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const GROWTH_MODELS = new Set([
  'registration',
  'ticketOrder',
  'cfpSubmission',
  'speakerComm',
  'scholarshipApplication',
  'virtualRegistration',
  'groupSeat',
  'karmaLedgerEntry',
  'domainEvent',
  'broadcastRecipient',
  'Registration',
  'TicketOrder',
  'CfpSubmission',
  'SpeakerComm',
  'ScholarshipApplication',
  'VirtualRegistration',
  'GroupSeat',
  'KarmaLedgerEntry',
  'DomainEvent',
  'BroadcastRecipient',
]);

const BOUNDED_MARKERS = [
  'take:',
  'cursor:',
  'bounded',
  'MAX_',
  'DEFAULT_',
  'pageSize',
  'list-pagination',
  'scale-bar',
  'B29',
  '// bounded',
  '/* bounded',
  '// scale-bar: bounded',
  '/* scale-bar: bounded',
  'single row',
  'by PK',
  'by id',
  'findUnique',
  'findFirst',
  'export',
  'csv',
  'report runner',
];

/**
 * Scans the codebase for Prisma queries on growth tables that lack explicit
 * bounding (take, cursor, or documented cap). This enforces the server-side
 * pagination criterion of the 10k scale bar (issue #1048 / B29).
 *
 * Advisory only until violations are triaged.
 */
export function scanForUnboundedReads(rootDir = process.cwd()) {
  const violations = [];
  const srcDir = path.join(rootDir, 'src');

  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.')) walk(fullPath);
      } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
        const content = fs.readFileSync(fullPath, 'utf8');
        const lines = content.split('\n');
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          const lower = line.toLowerCase();

          // Look for Prisma find* on growth models
          const hasGrowthModel = Array.from(GROWTH_MODELS).some(m =>
            lower.includes('.' + m.toLowerCase())
          );
          if ((lower.includes('.findmany') || lower.includes('.findfirst') || lower.includes('.findunique')) &&
              hasGrowthModel) {

            const hasBound = BOUNDED_MARKERS.some(marker =>
              lower.includes(marker.toLowerCase())
            ) || line.includes('take:') || line.includes('cursor:') || line.includes('skip:');

            if (!hasBound) {
              violations.push({
                file: path.relative(rootDir, fullPath),
                line: i + 1,
                snippet: line.trim(),
                model: GROWTH_MODELS.has(lower.match(/\.(\w+)/)?.[1] || '') ? 'unknown' : 'growth-table',
                rule: 'unbounded-growth-query',
                message: 'Unbounded Prisma read on growth table — must use take/cursor or explicit bounded marker per scale-bar.md (#1048 / B29 pagination criterion)'
              });
            }
          }
        }
      }
    }
  }

  if (fs.existsSync(srcDir)) {
    walk(srcDir);
  }

  return violations;
}

/**
 * Main CLI entrypoint.
 */
function main() {
  console.log('🔍 scale-bar-check: scanning for unbounded growth-table reads (B29 pagination criterion)...\n');

  const violations = scanForUnboundedReads();

  if (violations.length === 0) {
    console.log('✅ No unbounded growth queries found. Scale bar pagination criterion passes (advisory).');
    console.log('\nSee docs/scale-bar.md and docs/list-pagination-inventory.md for full bar.');
    process.exit(0);
  }

  console.log(`⚠️  Found ${violations.length} potential unbounded read(s) on growth tables:\n`);

  for (const v of violations) {
    console.log(`  ${v.file}:${v.line}`);
    console.log(`    ${v.snippet}`);
    console.log(`    → ${v.message}`);
    console.log('');
  }

  console.log('Scale bar check (advisory) — see docs/scale-bar.md');
  console.log('These must be triaged or fixed before claiming B29 readiness.');
  console.log('The check is non-blocking until violations are resolved (per #1048).');
  console.log('\nNext: update docs/list-pagination-inventory.md with findings.');

  // Non-zero only if we decide to make it blocking later
  process.exit(0);
}

if (isMainModule(import.meta.url)) {
  main();
}
