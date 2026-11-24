/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';
import {
  ORGANIZER_PLAN_EVENT_START,
  ORGANIZER_PLAN_PLAYBOOK_ID,
  ORGANIZER_PLAN_SOURCE_KEY,
  parseOrganizerPlan,
} from '../../src/lib/organizer-plan-import-core';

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
    expect(ORGANIZER_PLAN_PLAYBOOK_ID).toBe('playbook-ata-2027');
    expect(ORGANIZER_PLAN_SOURCE_KEY).toBe('ata-2027-organizer-plan');
    expect(ORGANIZER_PLAN_EVENT_START).toBe('2027-04-18');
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
