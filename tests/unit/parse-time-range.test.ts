/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, it, expect } from 'vitest';
import { parseTimeRange } from '../../src/lib/parse-time-range';

describe('parseTimeRange', () => {
  it('parses a normal EDT range', () => {
    const { start, end } = parseTimeRange('March 23, 2026', '12:00 PM – 1:00 PM EDT');
    expect(start.toISOString()).toBe('2026-03-23T16:00:00.000Z');
    expect(end.toISOString()).toBe('2026-03-23T17:00:00.000Z');
  });
  it('handles hyphen and em-dash separators', () => {
    expect(() => parseTimeRange('March 23, 2026', '9:00 AM - 9:30 AM')).not.toThrow();
    expect(() => parseTimeRange('March 23, 2026', '9:00 AM — 9:30 AM')).not.toThrow();
  });
  it('defaults missing end to +50 minutes', () => {
    const { start, end } = parseTimeRange('March 24, 2026', '4:00 PM EDT');
    expect((end.getTime() - start.getTime()) / 60000).toBe(50);
  });
  it('throws on garbage', () => {
    expect(() => parseTimeRange('March 23, 2026', 'sometime later')).toThrow(/Bad time/);
  });
  it('throws when end precedes start', () => {
    expect(() => parseTimeRange('March 23, 2026', '2:00 PM – 1:00 PM')).toThrow(/End before start/);
  });
  it('parses every session in the 2026 archive fixture', async () => {
    const sessions = (await import('../../prisma/seed-data/sessions-2026.json')).default as Array<{ date: string; time: string }>;
    for (const s of sessions) expect(() => parseTimeRange(s.date, s.time)).not.toThrow();
  });
});
