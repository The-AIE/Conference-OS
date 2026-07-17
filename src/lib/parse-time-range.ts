/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Parse human schedule strings like:
 *   dateStr: "March 23, 2026"   timeStr: "12:00 PM – 1:00 PM EDT"
 * into concrete start/end Dates (US Eastern). Used by the seeder and any
 * schedule importer. End defaults to start + 50 min when absent.
 */
export function parseTimeRange(
  dateStr: string,
  timeStr: string,
  tzOffset = 'GMT-0400'
): { start: Date; end: Date } {
  const clean = timeStr.replace(/\s*E[DS]T\s*$/i, '');
  const parts = clean.split(/[–—-]/).map((x) => x.trim()).filter(Boolean);
  if (!parts.length) throw new Error(`Empty time string for ${dateStr}`);
  const toDate = (t: string): Date => {
    const d = new Date(`${dateStr} ${t} ${tzOffset}`);
    if (isNaN(d.getTime())) throw new Error(`Bad time: ${dateStr} ${t}`);
    return d;
  };
  const start = toDate(parts[0]);
  const end = parts[1] ? toDate(parts[1]) : new Date(start.getTime() + 50 * 60 * 1000);
  if (end <= start) throw new Error(`End before start: ${dateStr} ${timeStr}`);
  return { start, end };
}
