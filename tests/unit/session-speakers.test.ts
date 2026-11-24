/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  coSpeakerRows,
  MAX_CO_SPEAKERS,
  normalizeCoSpeakers,
  planSessionSpeakerRows,
  SessionSpeakerInputError,
  type CoSpeaker,
  type ExistingSpeakerRow,
  type PrimarySpeaker,
} from '@/lib/session-speakers';

function primary(overrides: Partial<PrimarySpeaker> = {}): PrimarySpeaker {
  return {
    name: 'Ada Lovelace',
    title: 'Moderator',
    company: 'Analytical Engines',
    photo: 'https://cdn.example.com/ada.jpg',
    linkedin: null,
    bio: 'Ada bio',
    clerkUserId: null,
    ...overrides,
  };
}

function row(overrides: Partial<ExistingSpeakerRow> & { id: string; name: string }): ExistingSpeakerRow {
  return {
    title: null,
    company: null,
    imageUrl: null,
    linkedinUrl: null,
    bio: null,
    displayOrder: 0,
    clerkUserId: null,
    ...overrides,
  };
}

function co(name: string, overrides: Partial<CoSpeaker> = {}): CoSpeaker {
  return {
    id: null,
    name,
    title: null,
    company: null,
    imageUrl: null,
    linkedinUrl: null,
    bio: null,
    ...overrides,
  };
}

describe('normalizeCoSpeakers', () => {
  it('trims, collapses spacing, and turns blanks into null', () => {
    expect(
      normalizeCoSpeakers([
        {
          name: '  Grace   Hopper ',
          title: ' Rear Admiral ',
          company: '',
          imageUrl: ' https://cdn.example.com/grace.jpg ',
          linkedinUrl: null,
          bio: '   ',
        },
      ]),
    ).toEqual([
      {
        id: null,
        name: 'Grace Hopper',
        title: 'Rear Admiral',
        company: null,
        imageUrl: 'https://cdn.example.com/grace.jpg',
        linkedinUrl: null,
        bio: null,
      },
    ]);
  });

  it('treats a missing list as no co-speakers', () => {
    expect(normalizeCoSpeakers(undefined)).toEqual([]);
    expect(normalizeCoSpeakers(null)).toEqual([]);
  });

  it.each([
    ['a blank name', [{ name: '   ' }], /needs a name/],
    ['the same person twice', [{ name: 'Grace Hopper' }, { name: 'grace  HOPPER' }], /more than once/],
    ['a script URL as a photo', [{ name: 'Grace', imageUrl: 'javascript:alert(1)' }], SessionSpeakerInputError],
    ['a data URL as LinkedIn', [{ name: 'Grace', linkedinUrl: 'data:text/html,hi' }], SessionSpeakerInputError],
    ['a non-list', 'Grace Hopper', /must be a list/],
    ['an over-long title', [{ name: 'Grace', title: 'x'.repeat(201) }], /too long or invalid/],
  ])('refuses %s', (_label, input, expected) => {
    expect(() => normalizeCoSpeakers(input)).toThrow(expected);
  });

  it('caps a lineup at MAX_CO_SPEAKERS co-speakers', () => {
    const many = Array.from({ length: MAX_CO_SPEAKERS + 1 }, (_, i) => ({ name: `Person ${i}` }));
    expect(() => normalizeCoSpeakers(many)).toThrow(/at most/);
    expect(normalizeCoSpeakers(many.slice(0, MAX_CO_SPEAKERS))).toHaveLength(MAX_CO_SPEAKERS);
  });
});

describe('planSessionSpeakerRows', () => {
  it('turns a single-speaker talk into a panel: the primary becomes row 0, keeping its account link', () => {
    const plan = planSessionSpeakerRows(
      [],
      primary({ clerkUserId: 'user_ada' }),
      [co('Grace Hopper', { company: 'US Navy' }), co('Linus Torvalds')],
      'Ada Lovelace',
    );
    expect(plan.deleteIds).toEqual([]);
    expect(plan.updates).toEqual([]);
    expect(plan.creates).toEqual([
      {
        name: 'Ada Lovelace',
        title: 'Moderator',
        company: 'Analytical Engines',
        imageUrl: 'https://cdn.example.com/ada.jpg',
        linkedinUrl: null,
        bio: 'Ada bio',
        displayOrder: 0,
        clerkUserId: 'user_ada',
      },
      expect.objectContaining({ name: 'Grace Hopper', company: 'US Navy', displayOrder: 1, clerkUserId: null }),
      expect.objectContaining({ name: 'Linus Torvalds', displayOrder: 2, clerkUserId: null }),
    ]);
  });

  it('does nothing for a single-speaker talk with no rows and no co-speakers', () => {
    expect(planSessionSpeakerRows([], primary(), [], 'Ada Lovelace')).toEqual({
      deleteIds: [],
      updates: [],
      creates: [],
    });
  });

  it('reorders, edits, removes, and adds panelists by row id', () => {
    const existing = [
      row({ id: 'r_ada', name: 'Ada Lovelace', displayOrder: 0 }),
      row({ id: 'r_grace', name: 'Grace Hopper', displayOrder: 1, clerkUserId: 'user_grace' }),
      row({ id: 'r_linus', name: 'Linus Torvalds', displayOrder: 2 }),
    ];
    const plan = planSessionSpeakerRows(
      existing,
      primary(),
      [co('Margaret Hamilton'), co('Grace Hopper', { id: 'r_grace', title: 'Rear Admiral' })],
      'Ada Lovelace',
    );
    expect(plan.deleteIds).toEqual(['r_linus']);
    expect(plan.updates).toEqual([
      expect.objectContaining({ id: 'r_ada', data: expect.objectContaining({ displayOrder: 0 }) }),
      {
        id: 'r_grace',
        data: expect.objectContaining({ name: 'Grace Hopper', title: 'Rear Admiral', displayOrder: 2 }),
      },
    ]);
    // Same person: Grace keeps her account link.
    expect(plan.updates[1]!.data).not.toHaveProperty('clerkUserId');
    expect(plan.creates).toEqual([
      expect.objectContaining({ name: 'Margaret Hamilton', displayOrder: 1 }),
    ]);
  });

  it("clears a row's account link when the organizer renames it to someone else", () => {
    const existing = [
      row({ id: 'r_ada', name: 'Ada Lovelace' }),
      row({ id: 'r_grace', name: 'Grace Hopper', displayOrder: 1, clerkUserId: 'user_grace' }),
    ];
    const plan = planSessionSpeakerRows(
      existing,
      primary(),
      [co('Jordan Chen', { id: 'r_grace' })],
      'Ada Lovelace',
    );
    expect(plan.updates[1]).toEqual({
      id: 'r_grace',
      data: expect.objectContaining({ name: 'Jordan Chen', clerkUserId: null }),
    });
  });

  it('keeps the link for a letter-case or spacing edit', () => {
    const plan = planSessionSpeakerRows(
      [row({ id: 'r_ada', name: 'Ada Lovelace' }), row({ id: 'r_g', name: 'Grace Hopper', displayOrder: 1, clerkUserId: 'user_grace' })],
      primary(),
      [co('grace  HOPPER', { id: 'r_g' })],
      'Ada Lovelace',
    );
    expect(plan.updates[1]!.data).not.toHaveProperty('clerkUserId');
  });

  it("renaming the primary updates its row in place with only the new person's details", () => {
    const existing = [
      row({
        id: 'r_ada',
        name: 'Ada Lovelace',
        title: 'Countess',
        imageUrl: 'https://cdn.example.com/ada.jpg',
        bio: 'Ada bio',
      }),
      row({ id: 'r_grace', name: 'Grace Hopper', displayOrder: 1 }),
    ];
    const plan = planSessionSpeakerRows(
      existing,
      primary({ name: 'Jordan Chen', title: 'Host', company: null, photo: null, bio: null }),
      [co('Grace Hopper', { id: 'r_grace' })],
      'Ada Lovelace',
    );
    expect(plan.deleteIds).toEqual([]);
    expect(plan.creates).toEqual([]);
    expect(plan.updates[0]).toEqual({
      id: 'r_ada',
      data: {
        name: 'Jordan Chen',
        title: 'Host',
        company: null,
        imageUrl: null,
        linkedinUrl: null,
        bio: null,
        displayOrder: 0,
      },
    });
  });

  it("renaming a linked primary clears its row's link without relying on the session guard", () => {
    const plan = planSessionSpeakerRows(
      [row({ id: 'r_ada', name: 'Ada Lovelace', clerkUserId: 'user_ada' })],
      primary({ name: 'Jordan Chen' }),
      [],
      'Ada Lovelace',
    );
    expect(plan.updates).toEqual([
      { id: 'r_ada', data: expect.objectContaining({ name: 'Jordan Chen', clerkUserId: null }) },
    ]);
  });

  it("keeps an imported row's details for the same primary when the flat field is blank", () => {
    const plan = planSessionSpeakerRows(
      [row({ id: 'r_ada', name: 'Ada Lovelace', imageUrl: 'https://cdn.example.com/row.jpg', company: 'Row Co' })],
      primary({ photo: null, company: 'Flat Co' }),
      [],
      'Ada Lovelace',
    );
    expect(plan.updates).toEqual([
      {
        id: 'r_ada',
        data: expect.objectContaining({
          imageUrl: 'https://cdn.example.com/row.jpg',
          company: 'Flat Co',
          displayOrder: 0,
        }),
      },
    ]);
  });

  it("clearing the primary's photo and title clears its row instead of restoring them", () => {
    const plan = planSessionSpeakerRows(
      [
        row({
          id: 'r_ada',
          name: 'Ada Lovelace',
          imageUrl: 'https://cdn.example.com/ada.jpg',
          title: 'Moderator',
          company: 'Row Co',
        }),
        row({ id: 'r_grace', name: 'Grace Hopper', displayOrder: 1 }),
      ],
      primary({ photo: null, title: null, company: null }),
      [co('Grace Hopper', { id: 'r_grace' })],
      'Ada Lovelace',
      // Before the save the flat photo and title were set; company was blank.
      { photo: 'https://cdn.example.com/ada.jpg', title: 'Moderator', company: null, linkedin: null, bio: 'Ada bio' },
    );
    expect(plan.updates[0]).toEqual({
      id: 'r_ada',
      data: expect.objectContaining({
        imageUrl: null,
        title: null,
        // Never shown in the flat fields, so the imported value stays.
        company: 'Row Co',
      }),
    });
  });

  it('removing every panelist leaves only the primary row', () => {
    const plan = planSessionSpeakerRows(
      [row({ id: 'r_ada', name: 'Ada Lovelace' }), row({ id: 'r_grace', name: 'Grace Hopper', displayOrder: 1 })],
      primary(),
      [],
      'Ada Lovelace',
    );
    expect(plan.deleteIds).toEqual(['r_grace']);
    expect(plan.updates.map((u) => u.id)).toEqual(['r_ada']);
    expect(plan.creates).toEqual([]);
  });

  it('never adds a combined label ("A & B") from an import as its own panelist', () => {
    const existing = [
      row({ id: 'r_achin', name: 'Achin Gupta', displayOrder: 0 }),
      row({ id: 'r_divya', name: 'Divya Mahajan', displayOrder: 1 }),
    ];
    const plan = planSessionSpeakerRows(
      existing,
      primary({ name: 'Achin Gupta & Divya Mahajan' }),
      [co('Achin Gupta', { id: 'r_achin' }), co('Divya Mahajan', { id: 'r_divya' })],
      'Achin Gupta & Divya Mahajan',
    );
    expect(plan.creates).toEqual([]);
    expect(plan.deleteIds).toEqual([]);
    expect(plan.updates.map((u) => [u.id, u.data.displayOrder])).toEqual([
      ['r_achin', 1],
      ['r_divya', 2],
    ]);
  });

  it('replacing a combined label with someone new adds them as the primary row', () => {
    const existing = [
      row({ id: 'r_achin', name: 'Achin Gupta', displayOrder: 0 }),
      row({ id: 'r_divya', name: 'Divya Mahajan', displayOrder: 1 }),
    ];
    const plan = planSessionSpeakerRows(
      existing,
      primary({ name: 'Jordan Chen', clerkUserId: null }),
      [co('Achin Gupta', { id: 'r_achin' }), co('Divya Mahajan', { id: 'r_divya' })],
      'Achin Gupta & Divya Mahajan',
    );
    expect(plan.deleteIds).toEqual([]);
    expect(plan.creates).toEqual([
      expect.objectContaining({ name: 'Jordan Chen', displayOrder: 0 }),
    ]);
    expect(plan.updates.map((u) => [u.id, u.data.displayOrder])).toEqual([
      ['r_achin', 1],
      ['r_divya', 2],
    ]);
  });

  it('a combined label can be replaced by one of the listed people', () => {
    const existing = [
      row({ id: 'r_achin', name: 'Achin Gupta', displayOrder: 0, clerkUserId: 'user_achin' }),
      row({ id: 'r_divya', name: 'Divya Mahajan', displayOrder: 1 }),
    ];
    const plan = planSessionSpeakerRows(
      existing,
      primary({ name: 'Achin Gupta' }),
      [co('Divya Mahajan', { id: 'r_divya' })],
      'Achin Gupta & Divya Mahajan',
    );
    expect(plan.deleteIds).toEqual([]);
    expect(plan.creates).toEqual([]);
    expect(plan.updates.map((u) => [u.id, u.data.name, u.data.displayOrder])).toEqual([
      ['r_achin', 'Achin Gupta', 0],
      ['r_divya', 'Divya Mahajan', 1],
    ]);
  });

  it('adds the primary when it is first named on a lineup that had none', () => {
    const plan = planSessionSpeakerRows(
      [row({ id: 'r_grace', name: 'Grace Hopper', displayOrder: 1 })],
      primary(),
      [co('Grace Hopper', { id: 'r_grace' })],
      null,
    );
    expect(plan.creates).toEqual([expect.objectContaining({ name: 'Ada Lovelace', displayOrder: 0 })]);
  });

  it('refuses a co-speaker who is already the primary speaker', () => {
    expect(() =>
      planSessionSpeakerRows([], primary(), [co('ada  lovelace')], 'Ada Lovelace'),
    ).toThrow(/already the primary speaker/);
  });

  it('ignores a row id from another session and creates the person instead', () => {
    const plan = planSessionSpeakerRows(
      [row({ id: 'r_ada', name: 'Ada Lovelace' })],
      primary(),
      [co('Grace Hopper', { id: 'r_someone_elses' })],
      'Ada Lovelace',
    );
    expect(plan.updates.map((u) => u.id)).toEqual(['r_ada']);
    expect(plan.creates).toEqual([expect.objectContaining({ name: 'Grace Hopper', displayOrder: 1 })]);
  });
});

describe('coSpeakerRows', () => {
  it('lists every row except the primary, in display order', () => {
    const rows = [
      { id: 'b', name: 'Grace Hopper', displayOrder: 2 },
      { id: 'a', name: 'Ada Lovelace', displayOrder: 0 },
      { id: 'c', name: 'Linus Torvalds', displayOrder: 1 },
    ];
    expect(coSpeakerRows(rows, ' ada LOVELACE ').map((r) => r.id)).toEqual(['c', 'b']);
    expect(coSpeakerRows(rows, 'Achin & Divya').map((r) => r.id)).toEqual(['a', 'c', 'b']);
  });
});
