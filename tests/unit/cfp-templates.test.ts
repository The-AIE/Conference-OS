/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CFP_COMMUNICATION_SETTINGS,
  formatTalkFormatLabel,
  parseCfpCommunicationSettingsInput,
  renderCfpTemplate,
} from '@/lib/cfp-templates';

describe('CFP communication template contract', () => {
  it('accepts the event-scoped defaults with every required merge field', () => {
    expect(parseCfpCommunicationSettingsInput(DEFAULT_CFP_COMMUNICATION_SETTINGS)).toEqual({
      ok: true,
      value: DEFAULT_CFP_COMMUNICATION_SETTINGS,
    });
  });

  it('rejects unsupported, malformed, and missing required merge fields', () => {
    expect(
      parseCfpCommunicationSettingsInput({
        ...DEFAULT_CFP_COMMUNICATION_SETTINGS,
        acceptedBody: `${DEFAULT_CFP_COMMUNICATION_SETTINGS.acceptedBody}\n{{couponCode}}`,
      })
    ).toEqual({
      ok: false,
      error: 'accepted template uses unsupported merge field {{couponCode}}',
    });

    expect(
      parseCfpCommunicationSettingsInput({
        ...DEFAULT_CFP_COMMUNICATION_SETTINGS,
        declinedBody: `${DEFAULT_CFP_COMMUNICATION_SETTINGS.declinedBody}\n{{eventName`,
      })
    ).toEqual({
      ok: false,
      error: 'declined template contains a malformed merge field',
    });

    expect(
      parseCfpCommunicationSettingsInput({
        ...DEFAULT_CFP_COMMUNICATION_SETTINGS,
        receivedBody: DEFAULT_CFP_COMMUNICATION_SETTINGS.receivedBody.replace(
          '{{statusUrl}}',
          'the speaker portal'
        ),
      })
    ).toEqual({
      ok: false,
      error: 'received body must include {{statusUrl}}',
    });
  });

  it('renders only the validated merge-field vocabulary', () => {
    expect(
      renderCfpTemplate('{{firstName}} — {{eventName}} — {{unknown}}', {
        firstName: 'Ada',
        eventName: 'Cosmic 2027',
        talkTitle: 'Engines',
        talkFormat: 'breakout session',
        talkLevel: 'All Levels',
        reviewWindow: 'two weeks',
        decisionDate: 'May 1',
        statusUrl: 'https://example.com/speaker',
        nextSteps: 'Confirm attendance',
      })
    ).toBe('Ada — Cosmic 2027 — ');
  });

  it.each([
    ['KEYNOTE', 'keynote'],
    ['SESSION', 'breakout session'],
    ['WORKSHOP', 'workshop'],
    ['LIGHTNING', 'lightning talk'],
    ['PANEL', 'panel'],
  ])('maps %s to accepted-format copy %s', (format, label) => {
    expect(formatTalkFormatLabel(format)).toBe(label);
  });
});
