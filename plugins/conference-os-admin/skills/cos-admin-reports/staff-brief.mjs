/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// A host supplies its already connected MCP client. No credential handling or writes.
const PROJECT_LIMIT = 200;
const CASE_LIMIT = 100;

function segment(value) {
  if (typeof value !== 'string' || !value.trim() || value === '.' || value === '..') {
    throw new Error('Missing organizer record identifier');
  }
  return encodeURIComponent(value);
}

function instant(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new Error('Invalid date');
  return new Date(value);
}

async function overdueTasks(read, base, today) {
  const rows = [];
  const list = await read('list_projects', { limit: PROJECT_LIMIT });
  if (!Array.isArray(list?.projects)) return { coverage: 'unavailable', rows };
  let partial = list.projects.length >= PROJECT_LIMIT;
  for (const project of list.projects) {
    if (project?.status === 'ARCHIVED') continue;
    if (project?.status !== 'ACTIVE' || !project.id) {
      partial = true;
      continue;
    }
    const detail = await read('get_project', { projectId: project.id });
    if (detail?.project?.id !== project.id || detail.project.status !== 'ACTIVE' || !Array.isArray(detail.tasks)) {
      partial = true;
      continue;
    }
    if (detail.tasks.length !== project.taskCount) partial = true;
    for (const task of detail.tasks) {
      try {
        if (task.status === 'DONE' || task.completedAt || task.supersededById || task.dueAt === null) continue;
        if (!['TODO', 'BLOCKED', 'IN_PROGRESS'].includes(task.status) || typeof task.title !== 'string') {
          partial = true;
          continue;
        }
        // dueAt encodes a date-only field. Only the current instant takes the event timezone.
        const due = instant(task.dueAt).toISOString().slice(0, 10);
        if (due < today) rows.push({
          title: task.title, status: task.status, due,
          href: base + '/projects/' + segment(project.id) + '?taskId=' + segment(task.id),
        });
      } catch {
        partial = true;
      }
    }
  }
  rows.sort((a, b) => a.due.localeCompare(b.due));
  return { coverage: partial ? 'partial' : 'complete', rows };
}

async function supportCases(read, base, eventId, now) {
  const rows = [];
  const checkSla = base + '/support?sla=breached';
  let groups = 0;
  let partial = false;
  const seen = new Set();
  for (const status of ['OPEN', 'PENDING']) {
    const result = await read('crm_list_support_cases', { status, limit: CASE_LIMIT });
    if (result?.available !== true || !Array.isArray(result.cases)) continue;
    if (result.cases.some(c => c?.eventId !== eventId)) return { coverage: 'unavailable', rows: [], checkSla };
    groups++;
    if (result.cases.length >= CASE_LIMIT) partial = true;
    for (const c of result.cases) {
      try {
        if (c.status !== status || seen.has(c.id) || !Number.isSafeInteger(c.number) ||
            !['LOW', 'NORMAL', 'HIGH', 'URGENT'].includes(c.priority)) {
          partial = true;
          continue;
        }
        seen.add(c.id);
        if (c.snoozedUntil !== null && instant(c.snoozedUntil) > now) continue;
        rows.push({ number: c.number, status, priority: c.priority, href: base + '/support/cases/' + segment(c.id) });
      } catch {
        partial = true;
      }
    }
  }
  const coverage = groups === 0 ? 'unavailable' : groups < 2 || partial ? 'partial' : 'complete';
  return { coverage, rows, checkSla };
}

/** Read a staff brief for one confirmed event on an MCP client with listTools and callTool. */
export async function staffBrief(client, { eventId, slug, timeZone, now = new Date() }) {
  if (!eventId || !slug || !timeZone) throw new Error('Confirm the event ID, slug and timezone');
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const asOf = ['year', 'month', 'day'].map(key => parts.find(p => p.type === key).value).join('-');
  const { tools } = await client.listTools();
  const names = new Set(tools.map(tool => tool.name));
  async function read(name, args = {}) {
    if (!names.has(name)) return null;
    try {
      const response = await client.callTool({ name, arguments: { eventId, ...args } });
      if (response.isError || response.content[0]?.type !== 'text') return null;
      return JSON.parse(response.content[0].text);
    } catch {
      return null;
    }
  }
  const event = await read('get_event_info');
  if (event?.id !== eventId || event.slug !== slug) throw new Error('Cannot confirm the requested event');
  const base = '/organizer/events/' + segment(slug);
  return {
    asOf,
    tasks: await overdueTasks(read, base, asOf),
    support: await supportCases(read, base, eventId, now),
  };
}
