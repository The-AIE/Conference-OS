/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ATA_2027_EVENT_START,
  dueOffsetFromGate,
  importedTasksToTemplateItems,
  parseAta2027OrganizerPlan,
} from '../../src/lib/ata-2027-plan-import-core';
import {
  PLAYBOOK_SAMPLE_PLAN_OF_RECORD,
  PLAN_OF_RECORD_TEMPLATES,
  curatedPlanSourceKey,
  curatedSupersededPairs,
} from '../../src/lib/project-template-defaults';
import { parseProjectTemplateItems } from '../../src/lib/project-template-core';
import { anchorUtcMidnight } from '../../src/lib/project-template-core';
import {
  SAMPLE_PLAYBOOK_ID,
  SAMPLE_PLAYBOOK_SOURCE_KEY,
  buildSamplePlaybookCatalog,
  relativeDue,
} from '../../src/lib/sample-playbook';
import samplePlaybookJson from '../../src/lib/sample-playbook.json';

const fixtureDir = dirname(fileURLToPath(import.meta.url));
const SAMPLE_PLAN_HTML = join(
  fixtureDir,
  '../../docs/examples/sample-organizer-plan.html'
);

const MINI_HTML = `<html><body>
<h1>All Things AI 2027</h1>
<p class="theme">Make AI Work for You</p>
<section>
  <p class="secno">01</p>
  <h2>Executive summary</h2>
  <p>The complete operating plan.</p>
  <table><tbody>
    <tr><td class="k">Scale</td><td>4,000 across the week</td></tr>
  </tbody></table>
</section>
<section>
  <p class="secno">14</p>
  <h2>The master task list</h2>
  <table>
    <thead><tr><th>#</th><th>Task</th><th>Owner</th><th>Gate</th><th>Status</th><th>Source</th></tr></thead>
    <tbody>
      <tr class="grp"><td colspan="6">Venue &amp; contract</td></tr>
      <tr><td class="r">1</td><td>Convert the hold into a signed contract</td><td class="k">Todd</td><td>15 September</td><td><span class="pill p-block">hard date</span></td><td>§03</td></tr>
      <tr><td class="r">2</td><td>Open general registration</td><td class="k">Mark</td><td>October</td><td><span class="pill p-open">open</span></td><td>§09</td></tr>
      <tr><td class="r">3</td><td>Close CFP</td><td class="k">Mark</td><td>Before CFP closes</td><td><span class="pill p-open">open</span></td><td>§05</td></tr>
      <tr><td class="r">3</td><td>Close CFP — revised: acceptances go out in one batch</td><td class="k">Mark</td><td>Before CFP closes</td><td><span class="pill p-open">open</span></td><td>§05</td></tr>
    </tbody>
  </table>
</section>
</body></html>`;

describe('dueOffsetFromGate', () => {
  const start = anchorUtcMidnight(ATA_2027_EVENT_START)!;

  it('maps the issue examples: 15 September T-215, October on-sale T-180, close CFP T-120', () => {
    expect(dueOffsetFromGate('15 September', start)).toBe(-215);
    expect(dueOffsetFromGate('Sep 15', start)).toBe(-215);
    expect(dueOffsetFromGate('Before on-sale', start)).toBe(-180);
    expect(dueOffsetFromGate('Before CFP closes', start)).toBe(-120);
  });

  it('reads a day only when it sits next to the month token', () => {
    const october = dueOffsetFromGate('October', start);
    const october15 = dueOffsetFromGate('October 15', start);
    const dayBefore = dueOffsetFromGate('3 October', start);
    const dayAfter = dueOffsetFromGate('October 3', start);
    expect(october15).toBe(october);
    expect(dayBefore).toBe(dayAfter);
    expect(dayBefore).not.toBe(october);
    expect(dueOffsetFromGate('October 2026 (90 days)', start)).toBe(
      dueOffsetFromGate('October 2026', start)
    );
    expect(dueOffsetFromGate('Review by 5 people in October', start)).toBe(
      october
    );
  });
});

describe('parseAta2027OrganizerPlan', () => {
  it('parses sections, tables, tasks, and supersedes duplicate source numbers', () => {
    const r = parseAta2027OrganizerPlan(MINI_HTML);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.sections).toHaveLength(2);
    expect(r.plan.sections[0]?.title).toBe('Executive summary');
    expect(r.plan.sections[0]?.tables[0]?.rows[0]?.[0]).toBe('Scale');
    expect(r.plan.tasks).toHaveLength(4);
    const dup = r.plan.tasks.filter((t) => t.sourceNumber === 3);
    expect(dup).toHaveLength(2);
    expect(dup[0]?.supersededBySourceNumber).toBe(3);
    expect(dup[1]?.supersededBySourceNumber).toBeNull();
    const announce = r.plan.tasks.find((t) => t.sourceNumber === 1);
    expect(announce?.dueOffsetDays).toBe(-215);
    expect(announce?.sectionNumber).toBe('03');
    expect(announce?.taskStatus).toBe('BLOCKED');
  });

  it('rejects empty input', () => {
    expect(parseAta2027OrganizerPlan('').ok).toBe(false);
  });

  it('fails loudly when a second master-task section is present', () => {
    const html = MINI_HTML.replace(
      '</body></html>',
      `<section>
  <p class="secno">15</p>
  <h2>Another master task list</h2>
  <table>
    <thead><tr><th>#</th><th>Task</th><th>Owner</th><th>Gate</th><th>Status</th><th>Source</th></tr></thead>
    <tbody>
      <tr><td class="r">99</td><td>A second list must not silently replace the first</td><td class="k">Mark</td><td>October</td><td><span class="pill p-open">open</span></td><td>§09</td></tr>
    </tbody>
  </table>
</section>
</body></html>`
    );
    const r = parseAta2027OrganizerPlan(html);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/master-task/i);
  });

  it('extracts note-div prose from inner paragraphs', () => {
    const html = MINI_HTML.replace(
      '<p>The complete operating plan.</p>',
      '<p>The complete operating plan.</p><div class="note"><p>Hold the public dates back.</p></div>'
    );
    const r = parseAta2027OrganizerPlan(html);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.sections[0]?.prose).toMatch(/Hold the public dates back/);
  });

  it('imports the sample organizer plan into sections + tasks', () => {
    const html = readFileSync(SAMPLE_PLAN_HTML, 'utf8');
    const r = parseAta2027OrganizerPlan(html);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.sections).toHaveLength(15);
    // 56 tasks plus one earlier version of #15 kept as superseded history
    expect(r.plan.tasks).toHaveLength(57);
    const items = importedTasksToTemplateItems(r.plan.tasks);
    const parsed = parseProjectTemplateItems(items);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.items).toHaveLength(56);
    // The catalog rewrites each "Gate:" line to a relative "Due:" line (see
    // the next suite); everything else matches the parse.
    const withoutGate = (d?: string) =>
      (d ?? '').split('\n').filter((l) => !/^(Gate|Due): /.test(l)).join('\n');
    expect(
      PLAYBOOK_SAMPLE_PLAN_OF_RECORD.items.map((i) => ({ ...i, description: withoutGate(i.description) }))
    ).toEqual(parsed.items.map((i) => ({ ...i, description: withoutGate(i.description) })));
    expect(PLAYBOOK_SAMPLE_PLAN_OF_RECORD.sections).toEqual(r.plan.sections);
  });
});

describe('sample plan-of-record Playbook', () => {
  it('keeps sample-playbook.json in sync with the sample plan HTML', () => {
    const built = buildSamplePlaybookCatalog(
      readFileSync(SAMPLE_PLAN_HTML, 'utf8')
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    // Regenerate with: npx tsx scripts/gen-sample-playbook.ts
    expect(samplePlaybookJson).toEqual(built.catalog);
  });

  it('describes due dates relative to the event, not as fixed dates', () => {
    const descriptions = [
      ...PLAYBOOK_SAMPLE_PLAN_OF_RECORD.items.map((i) => ({
        text: i.description ?? '',
        offset: i.dueOffsetDays,
      })),
      ...curatedSupersededPairs(SAMPLE_PLAYBOOK_ID).map((p) => ({
        text: p.description,
        offset: p.dueOffsetDays,
      })),
    ];
    expect(descriptions.length).toBeGreaterThan(50);
    for (const { text, offset } of descriptions) {
      expect(text).not.toMatch(/^Gate: /m);
      expect(text).not.toMatch(/\b20\d\d\b/);
      expect(text).toContain(`Due: ${relativeDue(offset)}`);
    }
    expect(relativeDue(-205)).toBe('205 days before the event');
    expect(relativeDue(0)).toBe('the day of the event');
    expect(relativeDue(1)).toBe('1 day after the event');
  });

  it('schedules on-sale prerequisites before tickets go on sale', () => {
    const due = new Map(
      PLAYBOOK_SAMPLE_PLAN_OF_RECORD.items.map((i) => [i.sourceNumber, i.dueOffsetDays])
    );
    const onSale = due.get(21)!;
    for (const prerequisite of [19, 20, 36]) {
      expect(due.get(prerequisite)!).toBeLessThan(onSale);
    }
  });

  it('binds the sample figures to sections the sample has', () => {
    const numbers = new Set(
      PLAYBOOK_SAMPLE_PLAN_OF_RECORD.sections?.map((sec) => sec.sectionNumber)
    );
    const figures = PLAYBOOK_SAMPLE_PLAN_OF_RECORD.figures ?? [];
    expect(figures.length).toBeGreaterThan(0);
    for (const fig of figures) {
      for (const n of fig.sectionNumbers) expect(numbers.has(n)).toBe(true);
      expect(JSON.stringify(fig.binding)).not.toMatch(/monday|tuesday/);
    }
    expect(
      figures.find((f) => f.binding.kind === 'ticket_revenue')?.sectionNumbers
    ).toEqual(['06', '10']);
  });

  it('is the only curated plan of record and is keyed for import', () => {
    expect(PLAN_OF_RECORD_TEMPLATES.map((t) => t.id)).toEqual([
      SAMPLE_PLAYBOOK_ID,
    ]);
    expect(curatedPlanSourceKey(SAMPLE_PLAYBOOK_ID)).toBe(
      SAMPLE_PLAYBOOK_SOURCE_KEY
    );
    expect(curatedPlanSourceKey('playbook-single-track-200')).toBeNull();
    const pairs = curatedSupersededPairs(SAMPLE_PLAYBOOK_ID);
    expect(pairs.map((p) => p.sourceNumber)).toEqual([15]);
    expect(pairs[0]?.title).toBe('Send acceptances and declines in one batch');
    expect(curatedSupersededPairs('playbook-single-track-200')).toEqual([]);
    expect(curatedSupersededPairs('playbook-ata-2027')).toEqual([]);
  });
});
