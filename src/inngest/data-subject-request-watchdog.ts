/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Stale DataSubjectRequest recovery (#1608).
 *
 * `eraseDataSubject` creates a PROCESSING row, then runs the erasure inside
 * an interactive transaction. A crash (or a thrown error whose FAILED
 * catch-write itself fails) can leave that row PROCESSING forever — the
 * subject may be intact, or earlier passes may already have committed. This
 * cron finds those rows and transitions them to FAILED so they surface in
 * the existing compliance UI for an admin re-trigger.
 *
 * Never auto-resolves to COMPLETED. A watchdog must not manufacture a
 * success state; only a real completed erasure may claim completion.
 * Re-running erasure after FAILED is safe: skip-if-redacted is idempotent.
 */

import { createLogger, redactEmail } from '@/lib/logger';
import { inngest } from '@/inngest/client';
import { prisma } from '@/lib/db';
import { DSAR_STALE_PROCESSING_MS } from '@/lib/data-subject-rights/requests';
import { appError } from '@/lib/errors';

const log = createLogger('inngest-data-subject-request-watchdog');

export const DSAR_WATCHDOG_CRON_ID = 'data-subject-request-watchdog';

/**
 * Flag 15 minutes without a progress write, not total request age. Each
 * erasure pass has a 60s transaction budget plus up to two serialization
 * retries, across at most three passes. Discovery has no fixed time bound:
 * a slow live run can resume, and verified completion supersedes this flag.
 */
export { DSAR_STALE_PROCESSING_MS };

export type StaleDataSubjectRequest = {
  id: string;
  type: string;
  status: string;
  subjectEmail: string;
  requestedAt: Date;
  updatedAt: Date;
};

/** Transactional slice used inside a per-row claim. */
export type DsarWatchdogTx = {
  dataSubjectRequest: {
    updateMany(args: {
      where: unknown;
      data: unknown;
    }): Promise<{ count: number }>;
  };
  auditLog: {
    create(args: { data: unknown }): Promise<unknown>;
  };
};

/** Minimal Prisma surface so unit tests can inject fakes. */
export type DsarWatchdogDb = {
  dataSubjectRequest: {
    findMany(args: {
      where: unknown;
      select: unknown;
      orderBy: unknown;
    }): Promise<StaleDataSubjectRequest[]>;
  };
  $transaction<T>(fn: (tx: DsarWatchdogTx) => Promise<T>): Promise<T>;
};

export async function flagStaleProcessingDataSubjectRequests(
  now: Date = new Date(),
  deps: { db: DsarWatchdogDb } = {
    db: prisma as unknown as DsarWatchdogDb,
  }
): Promise<{ scanned: number; flagged: number }> {
  const cutoff = new Date(now.getTime() - DSAR_STALE_PROCESSING_MS);
  const rows = await deps.db.dataSubjectRequest.findMany({
    where: {
      status: 'PROCESSING',
      updatedAt: { lt: cutoff },
    },
    select: {
      id: true,
      type: true,
      status: true,
      subjectEmail: true,
      requestedAt: true,
      updatedAt: true,
    },
    orderBy: { requestedAt: 'asc' },
  });

  let flagged = 0;
  for (const row of rows) {
    const ageMinutes = Math.round(
      (now.getTime() - row.updatedAt.getTime()) / 60_000
    );

    // Round-2 review: the FAILED transition and its audit record must be
    // one transaction. As separate autocommit writes, an audit-insert
    // failure after the status flip left a FAILED row whose retry is
    // filtered out by the PROCESSING predicate — the promised compliance
    // record would never be created. Atomic: both persist or neither.
    const claimed = await deps.db.$transaction(async (tx) => {
      // Compare-and-swap: never overwrite a row that left PROCESSING (a
      // concurrent admin re-trigger completing, or an overlapping run).
      const cas = await tx.dataSubjectRequest.updateMany({
        where: { id: row.id, status: 'PROCESSING', updatedAt: row.updatedAt },
        data: {
          status: 'FAILED',
          activeErasureKey: null,
          completedAt: now,
          notes: `ERR_JOB_004: watchdog flagged stale PROCESSING after ${ageMinutes} minute(s). Admin may re-trigger; erasure is skip-if-redacted idempotent. Watchdog never marks COMPLETED.`,
        },
      });
      if (cas.count !== 1) return false;

      await tx.auditLog.create({
        data: {
          actorType: 'SYSTEM',
          actorId: DSAR_WATCHDOG_CRON_ID,
          action: 'data_subject.watchdog_failed',
          entityType: 'DataSubjectRequest',
          entityId: row.id,
          diff: {
            from: 'PROCESSING',
            to: 'FAILED',
            code: 'ERR_JOB_004',
            type: row.type,
            ageMinutes,
            reason:
              'stale PROCESSING — watchdog does not complete; admin re-trigger required',
          },
        },
      });
      return true;
    });
    if (!claimed) continue;

    // Logged only after a real transition so alerts correspond to actual
    // FAILED flips, not to rows an overlapping run already claimed.
    const err = appError('ERR_JOB_004', {
      message:
        'DataSubjectRequest stuck in PROCESSING past watchdog threshold',
      context: {
        requestId: row.id,
        type: row.type,
        subjectEmail: redactEmail(row.subjectEmail),
        requestedAt: row.requestedAt.toISOString(),
        ageMinutes,
      },
    });
    log.appError(err, { functionId: DSAR_WATCHDOG_CRON_ID });
    flagged += 1;
  }

  return { scanned: rows.length, flagged };
}

export const dataSubjectRequestWatchdog = inngest.createFunction(
  {
    id: DSAR_WATCHDOG_CRON_ID,
    triggers: { cron: '0 * * * *' },
    retries: 2,
  },
  async ({ step }) => {
    const nowIso = await step.run('stamp-now', async () =>
      new Date().toISOString()
    );
    const result = await step.run('flag-stale-processing', async () =>
      flagStaleProcessingDataSubjectRequests(new Date(nowIso))
    );
    return { at: nowIso, ...result };
  }
);
