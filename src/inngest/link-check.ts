/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { inngest } from './client';
import { appError, mapDatabaseError } from '@/lib/errors';
import { createLogger } from '@/lib/logger';
import { runOutboundLinkCheck } from '@/lib/link-check';
import { runNotFoundSpikeCheck } from '@/lib/not-found-reporting';

const jobLog = createLogger('inngest-link-check');

/**
 * Weekly outbound URL sweep (#14). Sunday 14:00 UTC keeps weekend email
 * blasts from colliding with the crawl while still catching rot before Monday.
 */
export const outboundLinkCheckWeekly = inngest.createFunction(
  { id: 'outbound-link-check-weekly', triggers: { cron: '0 14 * * 0' } },
  async ({ step }) => {
    return step.run('check-outbound-links', async () => {
      try {
        return await runOutboundLinkCheck({
          concurrency: 3,
          delayMs: 150,
          maxUrls: 500,
        });
      } catch (error) {
        const mapped =
          mapDatabaseError(error) ??
          appError('ERR_JOB_001', {
            message: 'Weekly outbound link check failed',
            cause: error,
          });
        jobLog.appError(mapped, { functionId: 'outbound-link-check-weekly' });
        throw mapped;
      }
    });
  }
);

/**
 * Hourly 404 spike detector (#15). Surfaces blast-link breakage on
 * /organizer/health within ~1 hour.
 */
export const notFoundSpikeHourly = inngest.createFunction(
  { id: 'not-found-spike-hourly', triggers: { cron: '15 * * * *' } },
  async ({ step }) => {
    return step.run('detect-404-spikes', async () => {
      try {
        return await runNotFoundSpikeCheck();
      } catch (error) {
        const mapped =
          mapDatabaseError(error) ??
          appError('ERR_JOB_001', {
            message: '404 spike check failed',
            cause: error,
          });
        jobLog.appError(mapped, { functionId: 'not-found-spike-hourly' });
        throw mapped;
      }
    });
  }
);
