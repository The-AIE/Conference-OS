/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';

import { normalizeEventPageConfigFields } from '@/lib/event-page-config-write';

describe('primary CTA server write validation', () => {
  it.each([
    ['http', 'http://tickets.example.org/event', null],
    ['https', 'https://tickets.example.org/event', 'https://tickets.example.org/event'],
    ['site-relative', '/events/demo/register', '/events/demo/register'],
    ['malformed', 'not a URL', null],
    ['unsafe scheme', 'javascript:alert(1)', null],
  ])('enforces HTTPS-or-site-relative for %s', (_case, value, expected) => {
    if (expected === null) {
      expect(() => normalizeEventPageConfigFields({ heroCtaHref: value })).toThrow(
        /Hero CTA URL|HTTPS|web address/i,
      );
      return;
    }
    expect(
      normalizeEventPageConfigFields({ heroCtaHref: value }).configFields.heroCtaHref,
    ).toBe(expected);
  });
});

const legacy = "http://partner.example/signup";
it.each([
  [undefined, legacy], [legacy, legacy], ["https://partner.example/new", "https://partner.example/new"], [null, null], ["", null],
])("preserves or explicitly replaces a legacy CTA: %s", (heroCtaHref, expected) => {
  expect(normalizeEventPageConfigFields({ heroHeadline: "Edited", heroCtaHref }, legacy).configFields).toMatchObject({ heroHeadline: "Edited", heroCtaHref: expected });
});
it("rejects changed insecure destinations even when the old value used HTTP", () => {
  expect(() => normalizeEventPageConfigFields({ heroCtaHref: "http://different.example/signup" }, legacy)).toThrow(/HTTPS/);
});
