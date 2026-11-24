/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';
import { defaultOrganizerPlanFigureSpecs } from '../../src/lib/event-plan-figure-core';
import {
  dueOffsetFromGate,
  LEGACY_ORGANIZER_PLAN_EVENT_START,
  LEGACY_ORGANIZER_PLAN_PLAYBOOK_ID,
  LEGACY_ORGANIZER_PLAN_SOURCE_KEY,
  parseOrganizerPlan,
} from '../../src/lib/organizer-plan-import-core';
import { anchorUtcMidnight } from '../../src/lib/project-template-core';
import { PLAYBOOK_SAMPLE_PLAN_OF_RECORD } from '../../src/lib/project-template-defaults';
import samplePlaybookJson from '../../src/lib/sample-playbook.json';

// A valid plan: one non-task section and one master task list section.
function planHtml({ heading, theme }: { heading?: string; theme?: string }) {
  return `<html><body>
${heading === undefined ? '' : `<h1>${heading}</h1>`}
${theme === undefined ? '' : `<p class="theme">${theme}</p>`}
<section>
  <p class="secno">01</p>
  <h2>Executive summary</h2>
  <p>The complete operating plan for a neutral example conference.</p>
</section>
<section>
  <p class="secno">14</p>
  <h2>The master task list</h2>
  <table>
    <thead><tr><th>#</th><th>Task</th><th>Owner</th><th>Gate</th><th>Status</th><th>Source</th></tr></thead>
    <tbody>
      <tr class="grp"><td colspan="6">Venue</td></tr>
      <tr><td class="r">1</td><td>Sign the venue contract</td><td class="k">Organizer</td><td>October</td><td><span class="pill p-open">open</span></td><td>§01</td></tr>
    </tbody>
  </table>
</section>
</body></html>`;
}

describe('organizer plan import: persisted identifiers (#291)', () => {
  // Hard-coded on purpose: these values are stored in existing projects
  // (templateId, sourceKey, due-offset anchor). Renaming the exports must
  // never change them.
  it('keeps the persisted values byte-identical', () => {
    expect(LEGACY_ORGANIZER_PLAN_PLAYBOOK_ID).toBe('playbook-ata-2027');
    expect(LEGACY_ORGANIZER_PLAN_SOURCE_KEY).toBe('ata-2027-organizer-plan');
    expect(LEGACY_ORGANIZER_PLAN_EVENT_START).toBe('2027-04-18');
  });
});

describe('organizer plan import: neutral defaults (#291)', () => {
  it('uses "Organizer plan" when the HTML has no <h1>', () => {
    const r = parseOrganizerPlan(planHtml({ theme: 'Build together' }));
    if (!r.ok) throw new Error(r.error);
    expect(r.plan.title).toBe('Organizer plan');
    expect(r.plan.theme).toBe('Build together');
  });

  it('uses an empty theme when the HTML has no theme markup', () => {
    const r = parseOrganizerPlan(planHtml({ heading: 'Example Conf 2027' }));
    if (!r.ok) throw new Error(r.error);
    expect(r.plan.title).toBe('Example Conf 2027');
    expect(r.plan.theme).toBe('');
  });
});

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Calendar day an offset lands on, so a test can see the day rather than the number. */
function calendarDay(anchor: Date, offset: number): string {
  return new Date(anchor.getTime() + offset * MS_PER_DAY).toISOString().slice(0, 10);
}

describe('organizer plan import: absolute 2026/2027 gate days (#291)', () => {
  const legacyAnchor = anchorUtcMidnight(LEGACY_ORGANIZER_PLAN_EVENT_START);
  const otherAnchor = anchorUtcMidnight('2029-06-01');
  if (!legacyAnchor || !otherAnchor) {
    throw new Error('test anchors must parse');
  }

  // A year written next to the gate must not move the hard-coded day. If the
  // special-case branch is deleted, the generic month parser honors that year.
  const stamped: Array<[string, string]> = [
    ['15 September 2029', '2026-09-15'],
    ['Sep 15 2029', '2026-09-15'],
    ['Sept 15 2029', '2026-09-15'],
    ['Before 15 September 2029', '2026-09-14'],
    ['Before Sep 15 2029', '2026-09-14'],
    ['Before contract in 2029', '2026-09-14'],
    // "After Sep 15" matches the 15 September pattern and does not contain
    // "before", so that branch returns 15 September 2026.
    // "Right after Sep" does not match that pattern and is 16 September 2026.
    ['After Sep 15 2029', '2026-09-15'],
    ['Right after Sep 2029', '2026-09-16'],
    ['Right after September', '2026-09-16'],
    ['Before CFP 2029', '2026-10-01'],
    ['Before 2027 CFP', '2026-10-01'],
    ['Nov 27 2029', '2026-11-27'],
    ['Dec 1 2029', '2026-12-01'],
    ['Before April 2029', '2027-03-31'],
  ];

  it('keeps each stamped gate on its calendar day for two different anchors', () => {
    for (const [gate, day] of stamped) {
      expect(calendarDay(legacyAnchor, dueOffsetFromGate(gate, legacyAnchor)), gate).toBe(day);
      expect(calendarDay(otherAnchor, dueOffsetFromGate(gate, otherAnchor)), gate).toBe(day);
    }
  });

  it('infers a missing year with month <= 3 ? 2027 : 2026, on both copies of that rule', () => {
    expect(calendarDay(legacyAnchor, dueOffsetFromGate('March', legacyAnchor))).toBe('2027-03-15');
    expect(calendarDay(legacyAnchor, dueOffsetFromGate('April', legacyAnchor))).toBe('2027-04-15');
    expect(calendarDay(legacyAnchor, dueOffsetFromGate('May', legacyAnchor))).toBe('2026-05-15');
    expect(calendarDay(legacyAnchor, dueOffsetFromGate('May 2029', legacyAnchor))).toBe('2029-05-15');
    // The range branch has its own copy of the year rule. End month decides.
    expect(calendarDay(legacyAnchor, dueOffsetFromGate('Feb–April', legacyAnchor))).toBe('2027-04-15');
    expect(calendarDay(legacyAnchor, dueOffsetFromGate('Feb–May', legacyAnchor))).toBe('2026-05-15');
    expect(calendarDay(legacyAnchor, dueOffsetFromGate('Oct–Dec 2029', legacyAnchor))).toBe('2029-12-15');
  });

  it('defaults now to 2026-08-10 and uses a caller-supplied now on the same branch', () => {
    const supplied = new Date(Date.UTC(2026, 8, 1));
    for (const gate of ['this week', 'overdue', 'this month']) {
      expect(calendarDay(legacyAnchor, dueOffsetFromGate(gate, legacyAnchor)), gate).toBe(
        '2026-08-10'
      );
      expect(calendarDay(legacyAnchor, dueOffsetFromGate(gate, legacyAnchor, supplied)), gate).toBe(
        '2026-09-01'
      );
    }
  });

  it('uses an ISO gate as the date written, for either anchor', () => {
    expect(calendarDay(legacyAnchor, dueOffsetFromGate('2025-01-02', legacyAnchor))).toBe(
      '2025-01-02'
    );
    expect(calendarDay(otherAnchor, dueOffsetFromGate('2025-01-02', otherAnchor))).toBe(
      '2025-01-02'
    );
  });

  it('keeps the named fixed offsets when the anchor changes', () => {
    for (const anchor of [legacyAnchor, otherAnchor]) {
      expect(dueOffsetFromGate('Before CFP closes', anchor)).toBe(-120);
      expect(dueOffsetFromGate('Before on-sale', anchor)).toBe(-180);
      expect(dueOffsetFromGate('post-event', anchor)).toBe(30);
      // Fallthrough -90. Distinct from the early return below.
      expect(dueOffsetFromGate('not a gate', anchor)).toBe(-90);
      // Early return: empty, dash, em dash, and the literal "gate".
      expect(dueOffsetFromGate('', anchor)).toBe(-90);
      expect(dueOffsetFromGate('-', anchor)).toBe(-90);
      expect(dueOffsetFromGate('—', anchor)).toBe(-90);
      expect(dueOffsetFromGate('gate', anchor)).toBe(-90);
    }
  });

  it('hard-codes the legacy plan rooms and section numbers', () => {
    expect(defaultOrganizerPlanFigureSpecs()).toEqual([
      {
        key: 'event_capacity',
        label: 'Event.totalCapacity',
        binding: { kind: 'event_capacity' },
        sectionNumbers: ['01', '04'],
      },
      {
        key: 'capacity_monday',
        label: 'Monday room capacity',
        binding: { kind: 'capacity', day: 'monday' },
        sectionNumbers: ['02', '04'],
      },
      {
        key: 'capacity_tuesday',
        label: 'Tuesday room capacity',
        binding: { kind: 'capacity', day: 'tuesday' },
        sectionNumbers: ['01', '04'],
      },
      {
        key: 'ticket_revenue',
        label: 'Planned ticket revenue',
        binding: { kind: 'ticket_revenue' },
        sectionNumbers: ['01', '09'],
      },
      {
        key: 'comped_bodies',
        label: 'Comped / scholarship bodies',
        binding: { kind: 'comped_bodies' },
        sectionNumbers: ['09', '11'],
      },
      {
        key: 'headroom_tuesday',
        label: 'Tuesday keynote headroom',
        binding: { kind: 'headroom', day: 'tuesday' },
        sectionNumbers: ['01', '04'],
      },
    ]);
  });

  it('reports the legacy anchor even when the HTML names another year', () => {
    const r = parseOrganizerPlan(
      planHtml({ heading: 'Conference 2029', theme: 'Elsewhere' }).replace(
        '<td>October</td>',
        '<td>15 September 2029</td>'
      )
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.plan.eventStart).toBe('2027-04-18');
    expect(r.plan.eventStart).toBe(LEGACY_ORGANIZER_PLAN_EVENT_START);
    const anchor = anchorUtcMidnight(r.plan.eventStart);
    if (!anchor) throw new Error('reported anchor must parse');
    const task = r.plan.tasks[0];
    if (!task) throw new Error('expected a task');
    expect(calendarDay(anchor, task.dueOffsetDays)).toBe('2026-09-15');
    expect(task.dueOffsetDays).toBe(dueOffsetFromGate('15 September 2029', anchor));
  });

  it('bakes organizer dates at derivedFromAnchorDate 2027-04-18', () => {
    expect(samplePlaybookJson.derivedFromAnchorDate).toBe('2027-04-18');
    expect(PLAYBOOK_SAMPLE_PLAN_OF_RECORD.derivedFromAnchorDate).toBe(
      samplePlaybookJson.derivedFromAnchorDate
    );
  });
});
