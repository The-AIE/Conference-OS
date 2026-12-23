/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import type { PlaceConfig } from '@/components/homepage/place-config';
import { neutralSiteChrome } from '@/lib/site-chrome-config';
import { eventPageMarquee, orgMarkDomain, orgMarkKind, orgMarkSrc, selectAttendeeMarquee } from '@/lib/site-chrome-marks';

const marks = { 'fidelity.com': 'wordmark' as const, 'redhat.com': 'symbol' as const };

const place: PlaceConfig = {
  eyebrow: null,
  title: 'Why here',
  intro: null,
  graphic: null,
  facts: [],
  sectors: [
    {
      label: 'Employers',
      organizations: [
        { name: 'Zebra', sourceLabel: 'Zebra', sourceHref: 'https://www.fidelity.com/jobs' },
        { name: 'Alpha', sourceLabel: 'Alpha', sourceHref: 'https://redhat.com/about' },
        { name: 'Zebra again', sourceLabel: 'Zebra', sourceHref: 'https://fidelity.com/other' },
        { name: 'Nope', sourceLabel: 'Nope', sourceHref: 'https://jobs.fidelity.com/' },
        { name: 'Script', sourceLabel: 'Script', sourceHref: 'javascript:alert(1)' },
      ],
    },
  ],
};

const attendees = [{ name: 'Attendee Co', imageUrl: 'https://cdn.example/logo.png', kind: 'company' as const }];

describe('org mark lookup', () => {
  it('strips one www and keeps other subdomains', () => {
    expect(orgMarkDomain('https://www.fidelity.com/jobs')).toBe('fidelity.com');
    expect(orgMarkDomain('https://jobs.fidelity.com/')).toBe('jobs.fidelity.com');
    expect(orgMarkDomain('http://redhat.com')).toBe('redhat.com');
    expect(orgMarkDomain('javascript:alert(1)')).toBeNull();
    expect(orgMarkDomain('not a url')).toBeNull();
    expect(orgMarkDomain('')).toBeNull();
  });

  it('returns a path only for a configured host', () => {
    expect(orgMarkSrc('https://www.fidelity.com', marks)).toBe('/org-marks/fidelity.com.svg');
    expect(orgMarkSrc('https://jobs.fidelity.com', marks)).toBeNull();
    expect(orgMarkSrc('https://example.org', marks)).toBeNull();
    expect(orgMarkSrc('https://fidelity.com', {})).toBeNull();
  });

  it('returns the configured kind and nothing for an unlisted host', () => {
    expect(orgMarkKind('https://www.fidelity.com/jobs', marks)).toBe('wordmark');
    expect(orgMarkKind('https://redhat.com/about', marks)).toBe('symbol');
    expect(orgMarkKind('https://jobs.fidelity.com/', marks)).toBeNull();
    expect(orgMarkKind('https://fidelity.com', {})).toBeNull();
    expect(orgMarkKind('javascript:alert(1)', marks)).toBeNull();
  });
});

describe('attendee marquee selection', () => {
  it('keeps attendees when the install does not prefer place marks', () => {
    const chrome = neutralSiteChrome();
    chrome.marks = marks;
    chrome.marquee.preferPlaceMarks = false;
    expect(selectAttendeeMarquee(attendees, place, chrome)).toEqual(attendees);
  });

  it('uses sorted unique place marks when they resolve, and attendees otherwise', () => {
    const chrome = neutralSiteChrome();
    chrome.marks = marks;
    chrome.marquee.preferPlaceMarks = true;
    expect(selectAttendeeMarquee(attendees, place, chrome).map((entry) => entry.name)).toEqual(['Alpha', 'Zebra']);
    expect(selectAttendeeMarquee(attendees, null, chrome)).toEqual(attendees);
    expect(selectAttendeeMarquee(attendees, { ...place, sectors: [] }, chrome)).toEqual(attendees);
  });

  it('substitutes place marks on the featured strip and keeps attendees on the landing', () => {
    const chrome = neutralSiteChrome();
    chrome.marks = marks;
    chrome.marquee.preferPlaceMarks = true;
    expect(eventPageMarquee('landing', attendees, place, chrome)).toEqual(attendees);
    expect(eventPageMarquee('featured', attendees, place, chrome).map((entry) => entry.name)).toEqual(['Alpha', 'Zebra']);
  });
});
