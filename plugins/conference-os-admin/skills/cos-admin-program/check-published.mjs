/**
 * Copyright (c) 2027 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// A portable skill for a host with an existing MCP connection. No schedule writes.
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_-]+$/.test(value);
const label = value => typeof value === 'string'
  ? value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US') : '';

function instant(value) {
  // Require an explicit offset so the host's timezone never decides the schedule.
  return typeof value === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
}

async function publishedSessions(client, eventId, slug) {
  const { tools } = await client.listTools();
  async function read(name) {
    if (!tools.some(tool => tool.name === name)) throw new Error();
    const result = await client.callTool({ name, arguments: { eventId } });
    if (result.isError || result.content.length !== 1 || result.content[0].type !== 'text') throw new Error();
    return JSON.parse(result.content[0].text);
  }
  const event = await read('get_event_info');
  if (event.id !== eventId || event.slug !== slug) throw new Error();
  const rows = await read('list_sessions');
  // list_sessions is already event-filtered and does not normally include eventId.
  if (!Array.isArray(rows) || rows.some(row => row?.eventId !== undefined && row.eventId !== eventId)) {
    throw new Error();
  }
  return rows;
}

/** Report candidate clashes only. MCP omits draft sessions, room IDs and secondary presenters. */
export async function checkPublishedProgram(client, { eventId, slug }) {
  if (!identifier(eventId) || !identifier(slug)) throw new Error('Confirm the event ID and slug');
  const rows = await publishedSessions(client, eventId, slug).catch(() => {
    throw new Error('Cannot read published schedule for the confirmed event');
  });
  const href = '/organizer/events/' + slug + '/schedule';
  const sessions = new Map();
  const missingRoom = [];
  const missingSpeaker = [];
  for (const row of rows) {
    const start = instant(row?.startTime);
    const end = instant(row?.endTime);
    if (!identifier(row?.id) || sessions.has(row.id) || !(start < end)) continue;
    const speaker = label(row.speakerName);
    const room = label(row.room?.name);
    const floor = label(row.room?.floor);
    if (!room) missingRoom.push(row.id);
    if (!speaker) missingSpeaker.push(row.id);
    sessions.set(row.id, { id: row.id, start, end, speaker, room, floor });
  }

  const skipped = rows.length - sessions.size;
  const coverage = skipped ? 'partial' : sessions.size ? 'published-only' : 'empty';
  const conflicts = [];
  const report = { href, coverage, checked: sessions.size, skipped, missingRoom, missingSpeaker, conflicts };
  const ordered = [...sessions.values()].sort((a, b) => a.start - b.start);
  for (const [index, a] of ordered.entries()) {
    // The organizer board treats consecutive slots as disjoint. Check nested slots too.
    for (let i = index + 1; i < ordered.length && ordered[i].start < a.end; i++) {
      const b = ordered[i];
      const speaker = Boolean(a.speaker) && a.speaker === b.speaker;
      const room = Boolean(a.room) && a.room === b.room && (!a.floor || !b.floor || a.floor === b.floor);
      if (!room && !speaker) continue;
      if (conflicts.length === 100) return { ...report, coverage: 'partial', truncated: true };
      conflicts.push({ sessions: [a.id, b.id], room, speaker, proposal: speaker ? 'change-time' : 'change-room' });
    }
  }
  return report;
}
