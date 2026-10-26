/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import { eventSlugFromArgv } from '../../scripts/seed-rcc-booths';

describe('eventSlugFromArgv', () => {
  it('throws when the slug is missing', () => {
    expect(() => eventSlugFromArgv([])).toThrow(/--event-slug is not configured/);
  });

  it('throws when the slug is blank', () => {
    expect(() => eventSlugFromArgv(['--event-slug='])).toThrow(
      /--event-slug is not configured/
    );
    expect(() => eventSlugFromArgv(['--event-slug=   '])).toThrow(
      /--event-slug is not configured/
    );
  });

  it('throws on a display name or a path', () => {
    expect(() => eventSlugFromArgv(['--event-slug=Example Conf'])).toThrow(
      /--event-slug is not configured/
    );
    expect(() => eventSlugFromArgv(['--event-slug=../x'])).toThrow(
      /--event-slug is not configured/
    );
  });

  it('accepts a lowercase slug', () => {
    expect(eventSlugFromArgv(['--venue-name=Example Hall', '--event-slug=example-conf-2027'])).toBe(
      'example-conf-2027'
    );
  });
});
