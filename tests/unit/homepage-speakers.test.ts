/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fireEvent } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { render } from '../helpers/component-render';
import { SpeakerFlipGrid } from '@/components/homepage/speaker-flip-grid';
import {
  MAX_HOMEPAGE_FLIP_SPEAKERS,
  normalizeHomepageFlipSpeakers,
  normalizeHomepageGridSpeakers,
  parseSpeakersConfig,
  type HomepageFlipSpeaker,
} from '@/lib/homepage-speakers';

function speaker(index = 1, overrides: Record<string, unknown> = {}) {
  return {
    name: `Speaker ${index}`,
    title: `Role ${index}`,
    blurb: `Organizer-authored line ${index}.`,
    photo: `https://images.example.test/speaker-${index}.jpg`,
    eventSlug: `event-${index}`,
    sessionId: `session-${index}`,
    ...overrides,
  };
}

function markup(speakers: readonly HomepageFlipSpeaker[]): string {
  return renderToStaticMarkup(createElement(SpeakerFlipGrid, { speakers }));
}

describe('SPEAKERS style parser and packet boundary (#1920)', () => {
  it('defaults exactly to grid and accepts only an own exact flip value', () => {
    expect(parseSpeakersConfig({})).toEqual({ style: 'grid' });
    expect(parseSpeakersConfig({ style: 'grid' })).toEqual({ style: 'grid' });
    expect(parseSpeakersConfig({ style: 'flip' })).toEqual({ style: 'flip' });
    expect(parseSpeakersConfig({ style: 'FLIP', unknown: true })).toEqual({
      style: 'grid',
    });
    expect(parseSpeakersConfig(Object.create({ style: 'flip' }))).toEqual({
      style: 'grid',
    });
  });

  it('contains config accessors, hostile reflection, and revoked proxies', () => {
    let getterCalls = 0;
    const accessor = Object.defineProperty({}, 'style', {
      enumerable: true,
      get() {
        getterCalls += 1;
        return 'flip';
      },
    });
    const hostile = new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error('private config trap');
        },
      },
    );
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();

    for (const candidate of [accessor, hostile, revoked.proxy, null, []]) {
      expect(() => parseSpeakersConfig(candidate)).not.toThrow();
      expect(parseSpeakersConfig(candidate)).toEqual({ style: 'grid' });
    }
    expect(getterCalls).toBe(0);
  });

  it('caps reads at thirteen existing rows without inspecting a fourteenth', () => {
    const fourteenSafeRows = Array.from(
      { length: MAX_HOMEPAGE_FLIP_SPEAKERS + 1 },
      (_, index) => speaker(index + 1),
    );
    expect(normalizeHomepageFlipSpeakers(fourteenSafeRows)).toHaveLength(13);

    const packet = Array.from(
      { length: MAX_HOMEPAGE_FLIP_SPEAKERS },
      (_, index) => speaker(index + 1),
    );
    let fourteenthReads = 0;
    Object.defineProperty(packet, MAX_HOMEPAGE_FLIP_SPEAKERS, {
      configurable: true,
      enumerable: true,
      get() {
        fourteenthReads += 1;
        throw new Error('must remain outside the public packet');
      },
    });

    const normalized = normalizeHomepageFlipSpeakers(packet);

    expect(MAX_HOMEPAGE_FLIP_SPEAKERS).toBe(13);
    expect(normalized).toHaveLength(13);
    expect(normalized.at(-1)?.name).toBe('Speaker 13');
    expect(fourteenthReads).toBe(0);
  });

  it('drops malformed rows and never derives blurb copy from speakerBio', () => {
    let getterCalls = 0;
    const accessorRow = Object.defineProperty(
      { title: 'Accessor role' },
      'name',
      {
        enumerable: true,
        get() {
          getterCalls += 1;
          return 'Accessor name';
        },
      },
    );
    const hostileRow = new Proxy(speaker(7), {
      getOwnPropertyDescriptor() {
        throw new Error('private row trap');
      },
    });

    const normalized = normalizeHomepageFlipSpeakers([
      null,
      speaker(1, { title: null }),
      speaker(2, { name: '   ' }),
      accessorRow,
      hostileRow,
      speaker(3, {
        blurb: null,
        speakerBio: 'A biography must never become card copy.',
      }),
      speaker(4, { blurb: '  Stored exactly as written.  ' }),
      speaker(5, { blurb: 'Bad\nline' }),
    ]);

    expect(normalized).toEqual([
      {
        name: 'Speaker 3',
        title: 'Role 3',
        company: null,
        blurb: null,
        photo: 'https://images.example.test/speaker-3.jpg',
        talkTitle: null,
        talkHref: null,
      },
      {
        name: 'Speaker 4',
        title: 'Role 4',
        company: null,
        blurb: '  Stored exactly as written.  ',
        photo: 'https://images.example.test/speaker-4.jpg',
        talkTitle: null,
        talkHref: null,
      },
      {
        name: 'Speaker 5',
        title: 'Role 5',
        company: null,
        blurb: null,
        photo: 'https://images.example.test/speaker-5.jpg',
        talkTitle: null,
        talkHref: null,
      },
    ]);
    expect(getterCalls).toBe(0);
  });

  it('preserves every safe legacy grid value, row identity, and row beyond thirteen', () => {
    const original = speaker(1, {
      name: ' Speaker\n\t\u200b\u0007One ',
      title: ' Role\n\t\u200b\u0001 ',
      company: ' Analytical\tEngines ',
      blurb: ' Stored\ncard\tline. ',
      photo: '/portraits/speaker one.jpg',
      eventSlug: ' event\nslug ',
      sessionId: ' session\tid ',
    });
    const packet = [
      original,
      ...Array.from({ length: 14 }, (_, index) => speaker(index + 2)),
    ];

    const normalized = normalizeHomepageGridSpeakers(packet);

    expect(normalized).toBe(packet);
    expect(normalized).toHaveLength(15);
    expect(normalized[0]).toBe(original);
    expect(normalized[0]).toStrictEqual(original);
    expect(normalized.at(-1)?.name).toBe('Speaker 15');
  });

  it('fails hostile top-level packets and rows closed without invoking accessors', () => {
    const revoked = Proxy.revocable([], {});
    revoked.revoke();
    for (const packet of [null, {}, 'speakers', revoked.proxy]) {
      expect(() => normalizeHomepageGridSpeakers(packet)).not.toThrow();
      expect(normalizeHomepageGridSpeakers(packet)).toEqual([]);
      expect(() => normalizeHomepageFlipSpeakers(packet)).not.toThrow();
      expect(normalizeHomepageFlipSpeakers(packet)).toEqual([]);
    }

    let getterCalls = 0;
    const accessorRow = Object.defineProperty({}, 'name', {
      enumerable: true,
      get() {
        getterCalls += 1;
        return 'Accessor speaker';
      },
    });
    const hostileRow = new Proxy(speaker(1), {
      ownKeys() {
        throw new Error('private row trap');
      },
    });

    for (const packet of [
      [accessorRow],
      [hostileRow],
      [speaker(1, { title: 7 })],
    ]) {
      expect(() => normalizeHomepageGridSpeakers(packet)).not.toThrow();
      expect(normalizeHomepageGridSpeakers(packet)).toEqual([]);
    }
    expect(getterCalls).toBe(0);
  });
});

describe('SPEAKERS flip SSR and interaction contract (#1920)', () => {
  const safeSpeakers = normalizeHomepageFlipSpeakers([
    speaker(1),
    speaker(2, { blurb: null }),
  ]);

  it('keeps every name, title, and stored blurb persistent in no-JS markup', () => {
    const html = markup(safeSpeakers);

    expect(html).toContain('data-speaker-style="flip"');
    expect(html.match(/<details/g)).toHaveLength(2);
    expect(html.match(/<summary/g)).toHaveLength(2);
    expect(html).toContain('Speaker 1');
    expect(html).toContain('Role 1');
    expect(html).toContain('Organizer-authored line 1.');
    expect(html).toContain('Speaker 2');
    expect(html).toContain('Role 2');
    expect(html).not.toContain('Organizer-authored line 2.');
    expect(html).toMatch(
      /aria-hidden="true"[^>]*data-speaker-face="back"/,
    );
    expect(html).not.toContain('<script');
  });

  it('uses native keyboard/tap disclosure and motion-safe animation only', () => {
    const { container } = render(
      createElement(SpeakerFlipGrid, { speakers: safeSpeakers.slice(0, 1) }),
    );
    const details = container.querySelector('details');
    const summary = container.querySelector('summary');
    const turner = container.querySelector('[data-speaker-turner]');

    expect(details?.open).toBe(false);
    expect(summary).not.toBeNull();
    summary?.focus();
    expect(document.activeElement).toBe(summary);
    expect(turner?.className).toContain('group-hover:[transform:rotateY(180deg)]');
    expect(turner?.className).toContain(
      'group-focus-within:[transform:rotateY(180deg)]',
    );
    expect(turner?.className).toContain('group-open:[transform:rotateY(180deg)]');
    expect(turner?.className).toContain('motion-safe:transition-transform');

    if (!summary) throw new Error('summary not rendered');
    fireEvent.click(summary);
    expect(details?.open).toBe(true);
    fireEvent.click(summary);
    expect(details?.open).toBe(false);
  });

  it('shows the stored company under the title and omits the line when absent', () => {
    const [withCompany, withoutCompany, blankCompany, unsafeCompany] =
      normalizeHomepageFlipSpeakers([
        speaker(1, { company: 'McKinsey' }),
        speaker(2),
        speaker(3, { company: '   ' }),
        speaker(4, { company: 'Bad\u200bCo' }),
      ]);
    expect(withCompany?.company).toBe('McKinsey');
    expect(withoutCompany?.company).toBeNull();
    expect(blankCompany?.company).toBeNull();
    expect(unsafeCompany?.company).toBeNull();

    const html = markup([withCompany!, withoutCompany!]);
    expect(html.match(/data-speaker-company/g)).toHaveLength(1);
    expect(html).toMatch(/data-speaker-company[^>]*>McKinsey</);
  });

  it('links the flipped face to the talk, outside the disclosure summary', () => {
    const [linked] = normalizeHomepageFlipSpeakers([
      speaker(1, {
        eventSlug: 'all-things-ai-2026',
        sessionId: 'cmrpii1220061cbu0ai1jnk1m',
        talkTitle: 'Agents in the Enterprise',
      }),
    ]);
    expect(linked?.talkHref).toBe(
      '/events/all-things-ai-2026/schedule#session-cmrpii1220061cbu0ai1jnk1m',
    );

    const { container } = render(
      createElement(SpeakerFlipGrid, { speakers: [linked!] }),
    );
    const link = container.querySelector<HTMLAnchorElement>('a[data-speaker-talk-link]');
    expect(link).not.toBeNull();
    expect(link?.getAttribute('href')).toBe(
      '/events/all-things-ai-2026/schedule#session-cmrpii1220061cbu0ai1jnk1m',
    );
    expect(link?.textContent).toContain('Agents in the Enterprise');
    expect(link?.textContent).toContain('by Speaker 1');
    // Never interactive content inside <summary>.
    expect(container.querySelector('summary a')).toBeNull();
    expect(link?.closest('details')).toBeNull();
    // Hidden and inert until the card turns; revealed by hover, focus, or open.
    expect(link?.className).toContain('pointer-events-none');
    expect(link?.className).toContain('opacity-0');
    expect(link?.className).toContain('group-hover/card:opacity-100');
    expect(link?.className).toContain('group-focus-within/card:opacity-100');
    expect(link?.className).toContain('peer-open:opacity-100');
    expect(link?.className).toContain('peer-open:pointer-events-auto');
    expect(container.querySelector('details')?.className).toContain('peer');
  });

  it('builds no talk link from a missing or unsafe slug or session id', () => {
    // Every row carries a talk title, so each null below is the slug/id guard
    // (or the missing title in row 7), not an absent title everywhere.
    const talk = { talkTitle: 'Agents in the Enterprise' };
    const rows = normalizeHomepageFlipSpeakers([
      speaker(1, { ...talk, eventSlug: null }),
      speaker(2, { ...talk, sessionId: null }),
      speaker(3, { ...talk, eventSlug: '../admin' }),
      speaker(4, { ...talk, eventSlug: 'Event-Upper' }),
      speaker(5, { ...talk, sessionId: 'x"><script>' }),
      speaker(6, { ...talk, eventSlug: 'javascript:alert(1)' }),
      // Valid slug and id but no published talk title (draft schedule).
      speaker(7),
      // Control: valid slug, id and title build the link.
      speaker(8, talk),
    ]);
    expect(rows).toHaveLength(8);
    for (const row of rows.slice(0, 7)) expect(row.talkHref).toBeNull();
    expect(rows[7]?.talkHref).toBe('/events/event-8/schedule#session-session-8');
    expect(markup(rows.slice(0, 7))).not.toContain('data-speaker-talk-link');
    expect(markup(rows.slice(7))).toContain('data-speaker-talk-link');
  });

  it('contains no biography truncation, generated prose, loader, or required motion', () => {
    const componentSource = readFileSync(
      join(process.cwd(), 'src/components/homepage/speaker-flip-grid.tsx'),
      'utf8',
    );
    const packetSource = readFileSync(
      join(process.cwd(), 'src/lib/homepage-speakers.ts'),
      'utf8',
    );
    const source = `${componentSource}\n${packetSource}`;

    expect(source).toContain('motion-safe:transition-transform');
    expect(source).not.toMatch(/\banimate-|(?<!motion-safe:)transition-transform/);
    expect(source).not.toMatch(/speakerBio|line-clamp|truncate|substring|\.slice\s*\(/);
    expect(source).not.toMatch(/no (?:bio|blurb)|coming soon|description unavailable/i);
    expect(source).not.toMatch(/@\/lib\/db|prisma|\bfetch\s*\(/i);
  });
});
