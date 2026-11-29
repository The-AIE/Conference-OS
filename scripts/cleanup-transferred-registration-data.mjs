/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { isProductionDatabaseHost } from './database-env-guard.mjs';
import { isMainModule } from './lib/is-main.mjs';

export function cleanupOptions(argv, env) {
  if (argv.some((arg) => !['--apply', '--dry-run', '--include-edited-profiles'].includes(arg)) ||
      (argv.includes('--apply') && argv.includes('--dry-run'))) {
    throw new Error('Use either --dry-run (default) or --apply, optionally with --include-edited-profiles.');
  }
  if (!env.DATABASE_URL?.trim()) throw new Error('DATABASE_URL is required.');
  if ((env.NODE_ENV === 'production' || env.VERCEL_ENV === 'production' ||
       isProductionDatabaseHost(env.DATABASE_URL)) && env.BACKFILL_FORCE !== '1') {
    throw new Error('Refusing protected or unproven database target; owner override requires BACKFILL_FORCE=1.');
  }
  return { apply: argv.includes('--apply'), includeEditedProfiles: argv.includes('--include-edited-profiles') };
}

/**
 * Delete only answers/profiles created before the latest completed transfer.
 * Per-registration serializable transactions re-read the cutoff, so a failed
 * delete rolls both tables back. Reruns recover after a partially completed run.
 */
export async function cleanupTransferredRegistrationData(db, { apply = false, includeEditedProfiles = false } = {}) {
  const totals = { registrations: 0, answers: 0, profiles: 0, profilesUpdatedSinceTransfer: 0 };
  let cursor;
  for (;;) {
    const page = await db.registration.findMany({
      where: { transferredAt: { not: null } },
      select: { id: true }, orderBy: { id: 'asc' }, take: 100,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (!page.length) break;
    for (const { id } of page) {
      let counts;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          counts = await db.$transaction(async (tx) => {
            const registration = await tx.registration.findUnique({
              where: { id }, select: { transferredAt: true },
            });
            if (!registration?.transferredAt) return { answers: 0, profiles: 0, profilesUpdatedSinceTransfer: 0 };
            const where = { registrationId: id, createdAt: { lt: registration.transferredAt } };
            const profileWhere = {
              ...where,
              ...(!includeEditedProfiles ? { updatedAt: { lt: registration.transferredAt } } : {}),
            };
            const profilesUpdatedSinceTransfer = await tx.directoryProfile.count({
              where: { registrationId: id, updatedAt: { gte: registration.transferredAt } },
            });
            if (!apply) {
              return {
                answers: await tx.registrationAnswer.count({ where }),
                profiles: await tx.directoryProfile.count({ where: profileWhere }),
                profilesUpdatedSinceTransfer,
              };
            }
            const answers = await tx.registrationAnswer.deleteMany({ where });
            const profiles = await tx.directoryProfile.deleteMany({ where: profileWhere });
            return { answers: answers.count, profiles: profiles.count, profilesUpdatedSinceTransfer };
          }, { isolationLevel: 'Serializable', timeout: 15000 });
          break;
        } catch (error) {
          if (error?.code === 'P2034' && attempt < 2) continue;
          throw error;
        }
      }
      if (counts.answers || counts.profiles) totals.registrations++;
      totals.answers += counts.answers;
      totals.profiles += counts.profiles;
      totals.profilesUpdatedSinceTransfer += counts.profilesUpdatedSinceTransfer;
    }
    cursor = page.at(-1).id;
  }
  return totals;
}

export async function runCleanup({ argv, env, connect, report }) {
  const options = cleanupOptions(argv, env);
  const db = await connect(env.DATABASE_URL);
  try {
    const totals = await cleanupTransferredRegistrationData(db, options);
    report({ mode: options.apply ? 'apply' : 'dry-run', ...totals });
  } finally {
    await db.$disconnect();
  }
}

if (isMainModule(import.meta.url)) {
  runCleanup({
    argv: process.argv.slice(2), env: process.env,
    connect: async (url) => {
      const { createPrismaClient } = await import('../src/lib/prisma-factory.ts');
      return createPrismaClient(url);
    },
    report: (summary) => console.log(JSON.stringify(summary)),
  }).catch(() => {
    // Do not print driver errors: they can contain connection details or row data.
    console.error('Transfer cleanup failed. Check arguments, target authorization and database access; no success is claimed. See docs/runbooks/transfer-privacy-cleanup.md.');
    process.exitCode = 1;
  });
}
