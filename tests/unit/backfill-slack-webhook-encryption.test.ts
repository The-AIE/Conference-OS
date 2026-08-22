/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  isForbiddenProductionHost,
  planSlackWebhookBackfill,
  PRODUCTION_HOST_MARKER,
  summarizePlan,
} from '../../scripts/backfill-slack-webhook-encryption';
import {
  encryptSecret,
  isEncryptedSecret,
  openSecret,
  SECRET_AAD,
} from '@/lib/secrets-encryption';

const PLAIN =
  'https://hooks.slack.com/services/T01234567/B01234567/abc_DEF-123';

describe('backfill-slack-webhook-encryption', () => {
  const original = process.env.SECRETS_ENCRYPTION_KEY;

  beforeEach(() => {
    process.env.SECRETS_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  });

  afterEach(() => {
    if (original === undefined) {
      delete process.env.SECRETS_ENCRYPTION_KEY;
    } else {
      process.env.SECRETS_ENCRYPTION_KEY = original;
    }
  });

  it('uses the same production host marker as seed guards', () => {
    expect(PRODUCTION_HOST_MARKER).toBe('ep-noisy-wildflower-amb4t05z');
  });

  it('refuses production host without BACKFILL_FORCE', () => {
    expect(
      isForbiddenProductionHost(
        `postgresql://u:p@${PRODUCTION_HOST_MARKER}.us-east-2.aws.neon.tech/db`,
        undefined
      )
    ).toBe(true);
    expect(
      isForbiddenProductionHost(
        `postgresql://u:p@${PRODUCTION_HOST_MARKER}.us-east-2.aws.neon.tech/db`,
        '1'
      )
    ).toBe(false);
    expect(
      isForbiddenProductionHost(
        'postgresql://u:p@ep-little-sound-avxpucoh-pooler.us-east-2.aws.neon.tech/db',
        undefined
      )
    ).toBe(false);
  });

  it('refuses demo production without BACKFILL_FORCE (#1481)', () => {
    expect(
      isForbiddenProductionHost(
        'postgresql://u:p@ep-divine-mud-aub01pjx-pooler.us-east-2.aws.neon.tech/db',
        undefined
      )
    ).toBe(true);
    expect(
      isForbiddenProductionHost(
        'postgresql://u:p@ep-divine-mud-aub01pjx-pooler.us-east-2.aws.neon.tech/db',
        '1'
      )
    ).toBe(false);
  });

  it('refuses the ?host= production redirect without BACKFILL_FORCE (#1481)', () => {
    expect(
      isForbiddenProductionHost(
        'postgresql://u:p@ep-little-sound-avxpucoh-pooler.us-east-2.aws.neon.tech/conferenceos?sslmode=require&host=ep-noisy-wildflower-amb4t05z-pooler.us-east-2.aws.neon.tech',
        undefined
      )
    ).toBe(true);
    expect(
      isForbiddenProductionHost(
        'postgresql://u:p@ep-little-sound-avxpucoh-pooler.us-east-2.aws.neon.tech/conferenceos?sslmode=require&host=ep-noisy-wildflower-amb4t05z-pooler.us-east-2.aws.neon.tech',
        '1'
      )
    ).toBe(false);
  });

  it('refuses present-but-unparseable DATABASE_URL without BACKFILL_FORCE (#1481)', () => {
    expect(isForbiddenProductionHost('not-a-url', undefined)).toBe(true);
    expect(isForbiddenProductionHost(undefined, undefined)).toBe(false);
  });

  it('plans seal for plaintext, skip for already sealed, and round-trips', () => {
    const alreadySealed = encryptSecret(PLAIN, SECRET_AAD.SLACK_WEBHOOK_URL);

    const plan = planSlackWebhookBackfill([
      { id: 'a', eventId: 'e1', webhookUrl: PLAIN },
      { id: 'b', eventId: 'e2', webhookUrl: alreadySealed },
      { id: 'c', eventId: 'e3', webhookUrl: '' },
    ]);

    expect(summarizePlan(plan)).toEqual({
      seal: 1,
      skipAlreadySealed: 1,
      skipEmpty: 1,
    });

    const sealItem = plan.find((p) => p.action === 'seal');
    expect(sealItem?.action).toBe('seal');
    if (sealItem?.action === 'seal') {
      expect(isEncryptedSecret(sealItem.sealed)).toBe(true);
      expect(sealItem.sealed).not.toContain('hooks.slack.com');
      expect(openSecret(sealItem.sealed, SECRET_AAD.SLACK_WEBHOOK_URL)).toBe(
        PLAIN
      );
    }
  });

  it('throws when the encryption key is missing', () => {
    delete process.env.SECRETS_ENCRYPTION_KEY;
    expect(() =>
      planSlackWebhookBackfill([
        { id: 'a', eventId: 'e1', webhookUrl: PLAIN },
      ])
    ).toThrow(/SECRETS_ENCRYPTION_KEY/);
  });
});
