/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { toDateTimeLocalValue } from '../../src/lib/format-time';
import {
  buildAppleMapsUrl,
  buildGeoUri,
  buildGoogleMapsEmbedUrl,
  buildGoogleMapsSearchUrl,
  mapsQueryFromLocation,
  parseOffsiteEventInput,
  resolveOpenInMapsUrl,
} from '../../src/lib/offsite-events-core';

describe('mapsQueryFromLocation', () => {
  it('prefers name + address together', () => {
    expect(
      mapsQueryFromLocation({
        locationName: 'The Durham',
        address: '200 N Mangum St, Durham, NC',
      })
    ).toBe('The Durham, 200 N Mangum St, Durham, NC');
  });

  it('falls back to address or name alone', () => {
    expect(
      mapsQueryFromLocation({ address: '123 Main St', locationName: null })
    ).toBe('123 Main St');
    expect(
      mapsQueryFromLocation({ address: null, locationName: 'Rooftop' })
    ).toBe('Rooftop');
  });

  it('returns null when both empty', () => {
    expect(mapsQueryFromLocation({ address: '  ', locationName: '' })).toBeNull();
  });
});

describe('keyless maps URLs', () => {
  it('builds a Google Maps search URL without an API key', () => {
    const url = buildGoogleMapsSearchUrl('200 N Mangum St, Durham, NC');
    expect(url).toBe(
      'https://www.google.com/maps/search/?api=1&query=200%20N%20Mangum%20St%2C%20Durham%2C%20NC'
    );
  });

  it('builds Apple Maps and geo URIs', () => {
    expect(buildAppleMapsUrl('Durham, NC')).toBe(
      'https://maps.apple.com/?q=Durham%2C%20NC'
    );
    expect(buildGeoUri('Durham, NC')).toBe('geo:0,0?q=Durham%2C%20NC');
  });

  it('resolveOpenInMapsUrl prefers explicit mapsUrl', () => {
    expect(
      resolveOpenInMapsUrl({
        mapsUrl: 'https://maps.google.com/?q=custom',
        address: 'ignored',
      })
    ).toBe('https://maps.google.com/?q=custom');
  });

  it('resolveOpenInMapsUrl builds from address when mapsUrl empty', () => {
    expect(
      resolveOpenInMapsUrl({
        mapsUrl: null,
        locationName: 'Venue',
        address: '1 Main St',
      })
    ).toBe(buildGoogleMapsSearchUrl('Venue, 1 Main St'));
  });

  it('resolveOpenInMapsUrl returns null with no location', () => {
    expect(resolveOpenInMapsUrl({})).toBeNull();
  });
});

describe('buildGoogleMapsEmbedUrl (optional, key-gated)', () => {
  it('returns null without a key', () => {
    expect(buildGoogleMapsEmbedUrl('Durham', null)).toBeNull();
    expect(buildGoogleMapsEmbedUrl('Durham', '  ')).toBeNull();
  });

  it('returns an embed URL when key is set', () => {
    const url = buildGoogleMapsEmbedUrl('Durham, NC', 'test-key');
    expect(url).toContain('https://www.google.com/maps/embed/v1/place?');
    expect(url).toContain('key=test-key');
    expect(url).toContain('q=Durham%2C%20NC');
  });
});

describe('parseOffsiteEventInput', () => {
  it('requires a title', () => {
    const r = parseOffsiteEventInput({ title: '  ' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/title/i);
  });

  it('auto-fills mapsUrl from address when omitted', () => {
    const r = parseOffsiteEventInput({
      title: 'Sponsor Dinner',
      address: '200 N Mangum St, Durham, NC',
      locationName: 'The Durham',
      isPublished: true,
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.mapsUrl).toBe(
        buildGoogleMapsSearchUrl('The Durham, 200 N Mangum St, Durham, NC')
      );
      expect(r.value.isPublished).toBe(true);
    }
  });

  it('keeps an explicit mapsUrl override', () => {
    const r = parseOffsiteEventInput({
      title: 'Mixer',
      address: '1 Main',
      mapsUrl: 'https://maps.apple.com/?q=1+Main',
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.mapsUrl).toBe('https://maps.apple.com/?q=1+Main');
    }
  });

  it('rejects invalid maps URL scheme', () => {
    const r = parseOffsiteEventInput({
      title: 'Mixer',
      mapsUrl: 'javascript:alert(1)',
    });
    expect(r.ok).toBe(false);
  });

  it('rejects end before start', () => {
    const r = parseOffsiteEventInput({
      title: 'Mixer',
      startTime: '2026-06-15T20:00',
      endTime: '2026-06-15T19:00',
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/end time/i);
  });

  it('defaults isPublished to false unless explicitly true', () => {
    const r = parseOffsiteEventInput({ title: 'Draft dinner' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.isPublished).toBe(false);
  });
});

describe('toDateTimeLocalValue', () => {
  it('formats local wall clock for datetime-local inputs', () => {
    const d = new Date(2026, 5, 15, 18, 30); // local Jun 15 18:30
    expect(toDateTimeLocalValue(d)).toBe('2026-06-15T18:30');
  });

  it('returns empty for null/invalid', () => {
    expect(toDateTimeLocalValue(null)).toBe('');
    expect(toDateTimeLocalValue('not-a-date')).toBe('');
  });
});
