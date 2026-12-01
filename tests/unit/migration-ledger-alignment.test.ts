/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Issue #380. The directory list and the shared migration.sql checksums are
 * read from disk at test time and compared to literals checked in from
 * the pinned install at ATA_EVENTS_SITE_SHA. An unreadable migrations directory
 * or a missing migration.sql fails the test. Nothing here is skipped.
 *
 * Deploy rewrites a database that recorded the pre-rename volunteer directory
 * names before `prisma migrate deploy` (scripts/migration-ledger-renames.mjs).
 * This file checks directory names and migration.sql checksums only. It does
 * not itself rewrite a _prisma_migrations row.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ATA_EVENTS_SITE_SHA,
  ATA_MIGRATION_DIRECTORIES,
  ATA_MIGRATION_SHA256,
  EXPECTED_MIGRATION_DIRECTORIES,
} from './migration-ledger-literals';

const MIGRATIONS_DIR = join(process.cwd(), 'prisma', 'migrations');

const LIVE_NAMES = [
  '20261104201500_scholarship_home_state',
  '20261105012000_scholarship_home_state_expose',
  '20261105193300_volunteer_interest_program',
  '20261105200345_volunteer_same_event_constraints',
] as const;

const FORBIDDEN_PREFIXES = ['20261114213200_', '20261114213300_'] as const;

/** Names this repository has that the pinned install does not, as of #380. */
const LATER_THAN_ATA = [
  '20261112050000_mcp_oauth_token_ttl_24',
  '20261113025258_disposable_database_stamp',
  '20261126120000_pii_annotation_comments',
  '20261126180000_dsar_actor_entity_indexes',
  '20261126200000_dsar_lower_email_indexes',
  '20261127013924_dsar_identifier_indexes',
  '20261127030712_dsar_active_erasure_claim',
] as const;

function readMigrationDirectories(): string[] {
  let entries;
  try {
    entries = readdirSync(MIGRATIONS_DIR, { withFileTypes: true });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `prisma/migrations is unreadable at ${MIGRATIONS_DIR}: ${detail}`,
    );
  }
  const directories = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (directories.length === 0) {
    throw new Error(
      `prisma/migrations at ${MIGRATIONS_DIR} has no directories; refusing to treat an empty ledger as aligned`,
    );
  }
  return directories;
}

describe('migration ledger alignment (#380)', () => {
  it('anchors the the pinned install commit the checksum literals came from', () => {
    expect(ATA_EVENTS_SITE_SHA).toBe(
      '5c02f03ab107fa3ba3097669a09fcc5c030f8d93',
    );
    expect(ATA_MIGRATION_DIRECTORIES.length).toBeGreaterThan(0);
    expect(Object.keys(ATA_MIGRATION_SHA256).sort()).toEqual([
      ...ATA_MIGRATION_DIRECTORIES,
    ]);
  });

  it('equals the checked-in directory list, with the four live names and without the renamed-away prefixes', () => {
    const actual = readMigrationDirectories();
    expect(actual).toEqual([...EXPECTED_MIGRATION_DIRECTORIES]);
    for (const name of LIVE_NAMES) {
      expect(actual, name).toContain(name);
    }
    for (const name of actual) {
      for (const prefix of FORBIDDEN_PREFIXES) {
        expect(name.startsWith(prefix), `${name} uses forbidden prefix ${prefix}`).toBe(
          false,
        );
      }
    }
  });

  it('matches the the pinned install sha256 of every shared migration.sql', () => {
    const actual = new Set(readMigrationDirectories());
    const shared = ATA_MIGRATION_DIRECTORIES.filter((name) => actual.has(name));
    // Every ata name is shared. A shorter intersection is a missing migration,
    // not a reason to skip the checksums.
    expect(shared).toEqual([...ATA_MIGRATION_DIRECTORIES]);
    for (const name of shared) {
      const expected = ATA_MIGRATION_SHA256[name];
      if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/.test(expected)) {
        throw new Error(`missing checked-in sha256 for shared migration ${name}`);
      }
      const path = join(MIGRATIONS_DIR, name, 'migration.sql');
      let bytes: Buffer;
      try {
        bytes = readFileSync(path);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`migration.sql unreadable for ${name}: ${detail}`);
      }
      const digest = createHash('sha256').update(bytes).digest('hex');
      expect(digest, name).toBe(expected);
    }
  });

  it('only contains names the pinned install lacks when those names sort after its newest entry', () => {
    const actual = readMigrationDirectories();
    const ata = [...ATA_MIGRATION_DIRECTORIES];
    const newest = ata[ata.length - 1];
    if (!newest) {
      throw new Error('the pinned install migration list is empty');
    }
    const ataSet = new Set<string>(ata);
    for (const name of ata) {
      expect(actual, name).toContain(name);
    }
    const extras = actual.filter((name) => !ataSet.has(name));
    expect(extras.length).toBeGreaterThan(0);
    for (const name of LATER_THAN_ATA) {
      expect(extras, name).toContain(name);
    }
    for (const name of extras) {
      expect(name > newest, `${name} does not sort after ${newest}`).toBe(true);
    }
  });
});
