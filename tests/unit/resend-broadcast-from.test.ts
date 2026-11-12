/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveBroadcastFrom } from '@/lib/resend';

const originalFromEmail = process.env.RESEND_FROM_EMAIL;

beforeEach(() => {
  delete process.env.RESEND_FROM_EMAIL;
});

afterEach(() => {
  if (originalFromEmail === undefined) delete process.env.RESEND_FROM_EMAIL;
  else process.env.RESEND_FROM_EMAIL = originalFromEmail;
});

describe('resolveBroadcastFrom', () => {
  it('uses the address from RESEND_FROM_EMAIL with the event name', () => {
    process.env.RESEND_FROM_EMAIL = '  Example Org <events@example.org>  ';

    expect(resolveBroadcastFrom('Example Conf')).toBe(
      '"Example Conf" <events@example.org>'
    );
  });

  it('accepts a bare address in RESEND_FROM_EMAIL', () => {
    process.env.RESEND_FROM_EMAIL = 'events@example.org';

    expect(resolveBroadcastFrom('Example Conf')).toBe(
      '"Example Conf" <events@example.org>'
    );
  });

  it('prefers the event Resend integration address and name', () => {
    process.env.RESEND_FROM_EMAIL = 'Example Org <events@example.org>';

    expect(
      resolveBroadcastFrom('Example Conf', {
        fromEmail: ' hello@example.com ',
        fromName: 'Example Conf Team',
      })
    ).toBe('"Example Conf Team" <hello@example.com>');
  });

  it('keeps the event name when the integration sets only an address', () => {
    expect(
      resolveBroadcastFrom('Example Conf', { fromEmail: 'hello@example.com' })
    ).toBe('"Example Conf" <hello@example.com>');
  });

  it('applies an integration name to the deployment default address', () => {
    process.env.RESEND_FROM_EMAIL = 'Example Org <events@example.org>';

    expect(
      resolveBroadcastFrom('Example Conf', { fromName: 'Example Conf Team' })
    ).toBe('"Example Conf Team" <events@example.org>');
  });

  it('falls back to the deployment default name when the event has none', () => {
    process.env.RESEND_FROM_EMAIL = 'Example Org <events@example.org>';

    expect(resolveBroadcastFrom('')).toBe('"Example Org" <events@example.org>');
    expect(resolveBroadcastFrom(null)).toBe(
      '"Example Org" <events@example.org>'
    );
  });

  it('uses the code default address when nothing is configured', () => {
    expect(resolveBroadcastFrom('Example Conf')).toBe(
      '"Example Conf" <noreply@conferenceos.app>'
    );
  });

  it('ignores an integration address that could break the header', () => {
    process.env.RESEND_FROM_EMAIL = 'Example Org <events@example.org>';

    for (const fromEmail of [
      'not-an-address',
      'a@example.com, b@example.com',
      'a@example.com>\r\nBcc: x@example.com',
      'Name <a@example.com>',
      'sender@example..org',
      'sender@.example.org',
      'sender@example.org.',
      'sender@-example.org',
      'sender@example',
      'a..b@example.org',
      '.a@example.org',
      '@example.org',
      'sender[bad]@example.org',
      'sender(note)@example.org',
      'sénder@example.org',
      'a b@example.org',
    ]) {
      expect(resolveBroadcastFrom('Example Conf', { fromEmail })).toBe(
        '"Example Conf" <events@example.org>'
      );
    }
  });

  it('accepts ordinary subdomain and plus-tagged addresses', () => {
    for (const fromEmail of [
      'events@mail.example.org',
      'first.last+tag@sub.example-site.co.uk',
      "o'brien_events-2027@example.org",
    ]) {
      expect(resolveBroadcastFrom('Example Conf', { fromEmail })).toBe(
        `"Example Conf" <${fromEmail}>`
      );
    }
  });

  it('accepts a 64-character local part and rejects a 65-character one', () => {
    process.env.RESEND_FROM_EMAIL = 'events@example.org';
    const sixtyFour = `${'a'.repeat(64)}@example.org`;
    const sixtyFive = `${'a'.repeat(65)}@example.org`;

    expect(resolveBroadcastFrom('Example Conf', { fromEmail: sixtyFour })).toBe(
      `"Example Conf" <${sixtyFour}>`
    );
    expect(resolveBroadcastFrom('Example Conf', { fromEmail: sixtyFive })).toBe(
      '"Example Conf" <events@example.org>'
    );
  });

  it('strips header-breaking characters from the display name', () => {
    process.env.RESEND_FROM_EMAIL = 'events@example.org';

    expect(
      resolveBroadcastFrom('Example Conf', {
        fromName: 'Team "A" <x@example.com>\r\nBcc: y@example.com',
      })
    ).toBe('"Team A x@example.com Bcc: y@example.com" <events@example.org>');
  });

  it('returns an unparseable deployment default unchanged', () => {
    process.env.RESEND_FROM_EMAIL = 'not an address';

    expect(resolveBroadcastFrom('Example Conf')).toBe('not an address');
  });
});
