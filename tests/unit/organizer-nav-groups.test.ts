/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import { ORGANIZER_NAV_REGISTRATIONS } from '../../src/app/(admin)/organizer/_nav/generated';
import { ORGANIZER_NAV_GROUPS } from '../../src/app/(admin)/organizer/_nav/types';

const GROUP_IDS = ORGANIZER_NAV_GROUPS.map((g) => g.id);

describe('organizer sidebar groups (#655)', () => {
  it('labels the money group as Finance (#727)', () => {
    const money = ORGANIZER_NAV_GROUPS.find((g) => g.id === 'money');
    expect(money?.label).toBe('Finance');
  });

  it('assigns every tab except the pinned Overview to a group', () => {
    const ungrouped = ORGANIZER_NAV_REGISTRATIONS.filter((r) => !r.group);
    expect(ungrouped.map((r) => r.name)).toEqual(['Overview']);
  });

  it('only uses declared group ids', () => {
    for (const reg of ORGANIZER_NAV_REGISTRATIONS) {
      if (!reg.group) continue;
      expect(GROUP_IDS, `${reg.name} has an unknown group`).toContain(reg.group);
    }
  });

  it('has no empty group — an empty section is a header that does nothing', () => {
    for (const id of GROUP_IDS) {
      const members = ORGANIZER_NAV_REGISTRATIONS.filter((r) => r.group === id);
      expect(members.length, `group '${id}' has no tabs`).toBeGreaterThan(0);
    }
  });

  it('keeps every group small enough to be worth collapsing', () => {
    // The whole point is to stop scrolling. If one group swallows most of the
    // nav, the grouping has not actually bought anything.
    for (const id of GROUP_IDS) {
      const members = ORGANIZER_NAV_REGISTRATIONS.filter((r) => r.group === id);
      expect(members.length, `group '${id}' is too large`).toBeLessThanOrEqual(10);
    }
  });

  it('loses no tab to the regrouping', () => {
    const placed = ORGANIZER_NAV_REGISTRATIONS.filter(
      (r) => !r.group || GROUP_IDS.includes(r.group)
    );
    expect(placed).toHaveLength(ORGANIZER_NAV_REGISTRATIONS.length);
  });

  it('sorts Overview first so the pinned tab stays at the top', () => {
    const sorted = [...ORGANIZER_NAV_REGISTRATIONS].sort(
      (a, b) => a.order - b.order
    );
    expect(sorted[0]?.name).toBe('Overview');
    expect(sorted[0]?.isRoot).toBe(true);
  });

  // #729 — Traffic is an ops concern (analytics), not outreach.
  it('places Traffic under Operations, not Outreach', () => {
    const traffic = ORGANIZER_NAV_REGISTRATIONS.find((r) => r.segment === 'traffic');
    expect(traffic).toBeDefined();
    expect(traffic!.group).toBe('operations');
    expect(traffic!.group).not.toBe('outreach');
  });
});
