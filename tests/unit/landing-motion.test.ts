/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { hydrateRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent } from '@testing-library/react';
import { render, screen } from '../helpers/component-render';
import { CompanyMarquee, type MarqueeEntry } from '@/components/company-marquee';
import { ShowcaseScroller } from '@/components/showcase-scroller';

const entries = (length: number): MarqueeEntry[] => Array.from({ length }, (_, i) => ({
  name: `Org ${i}`, imageUrl: `/org-marks/org-${i}.svg`, kind: 'company',
}));
afterEach(() => vi.unstubAllGlobals());

describe('marquee loop geometry and timing (#726)', () => {
  it.each([15, 16, 17, 23])('covers a 1920px viewport in both copies of a %i-entry compact roster', (length) => {
    const { container } = render(createElement(CompanyMarquee, { items: entries(length), tile: 'compact' }));
    const tracks = [...container.querySelectorAll<HTMLElement>('.public-ticker-track')];
    expect(tracks).toHaveLength(length < 16 ? 1 : 2);
    const columns = Math.ceil(length / tracks.length);
    for (const track of tracks) {
      expect(track.className).not.toContain('gap-');
      expect(track.children).toHaveLength(2);
      const [original, duplicate] = [...track.children] as HTMLElement[];
      expect(duplicate.getAttribute('aria-hidden')).toBe('true');
      expect(original.className).toContain('min-w-[100vw]');
      expect(original.className).toContain('pr-10');
      expect(original.className).toContain('sm:pr-16');
      expect(original.style.gridTemplateColumns).toBe(`repeat(${columns}, minmax(var(--marquee-slot), 1fr))`);
      expect(original.className).toBe(duplicate.className);
      expect(original.style.cssText).toBe(duplicate.style.cssText);
      expect(original.querySelectorAll('img')).toHaveLength(columns);
      expect(duplicate.querySelectorAll('img')).toHaveLength(columns);
    }
    const visibleNames = [...container.querySelectorAll('img')].filter((img) => !img.closest('[aria-hidden="true"]')).map((img) => img.alt);
    expect(visibleNames.sort()).toEqual(entries(length).map((e) => e.name).sort());
    expect(tracks[1]?.dataset.direction).toBe(length >= 16 ? 'reverse' : undefined);
  });

  it('renders a single reachable static roster for reduced motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const { container } = render(createElement(CompanyMarquee, { items: entries(17) }));
    expect(container.querySelector('.public-ticker-track')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getAllByRole('img')).toHaveLength(17);
  });

  it.each([1, 2] as const)('preserves explicit duration and equal default row speeds with %i rows', (rows) => {
    const { container, rerender } = render(createElement(CompanyMarquee, { items: entries(17), rows, speedSeconds: 300 }));
    const durations = () => [...container.querySelectorAll<HTMLElement>('.public-ticker-track')].map((el) => el.style.getPropertyValue('--marquee-duration'));
    expect(durations()).toEqual(Array(rows).fill('300s'));
    rerender(createElement(CompanyMarquee, { items: entries(17), rows }));
    expect(durations()).toEqual(Array(rows).fill(`${220 / rows}s`));
    fireEvent.click(screen.getByRole('button', { name: 'Pause scrolling' }));
    expect([...container.querySelectorAll('.public-ticker-track')].every((el) => el.getAttribute('data-paused') === 'true')).toBe(true);
    expect(screen.getByRole('button', { name: 'Resume scrolling' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('reserves non-overlapping mobile space for the two-row pause control', () => {
    const { container } = render(createElement(CompanyMarquee, {
      items: entries(17),
      rows: 2,
    }));
    const button = screen.getByRole('button', { name: 'Pause scrolling' });
    const controls = container.querySelector<HTMLElement>('[data-marquee-controls]');
    const strip = container.querySelector<HTMLElement>('[data-marquee-strip]');

    expect(controls).not.toBeNull();
    expect(strip).not.toBeNull();
    expect(controls?.contains(button)).toBe(true);
    expect(controls?.className).toContain('min-h-7');
    expect(button.className).not.toContain('absolute');
    expect(button.className).not.toContain('-translate-y-1/2');
    expect(controls?.nextElementSibling).toBe(strip);
  });
});

describe('showcase paint and keyboard contracts (#726)', () => {
  it('keeps focus and lifted cards inside padded unmasked paint space', () => {
    const { container } = render(createElement(ShowcaseScroller, { label: 'Speakers' },
      createElement('a', { href: '/speaker', className: 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2' }, 'Ada')));
    const region = screen.getByRole('region', { name: 'Speakers' });
    expect(region.className).toContain('overflow-x-auto');
    expect(region.className).toContain('p-4');
    expect(region.className).toContain('-m-4');
    expect(region.className).toContain('focus-visible:-outline-offset-2');
    expect(region.className).toContain('focus-within:[mask-image:none]');
    expect(region.className).not.toContain('outline-offset-4');
    region.focus();
    expect(document.activeElement).toBe(region);
    screen.getByRole('link', { name: 'Ada' }).focus();
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Ada' }));
    expect(container.querySelector('ul')?.className).toContain('gap-4');
  });

  it('supports keyboard paging without stealing link keys and honors reduced motion', () => {
    const scrollBy = vi.fn();
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    render(createElement(ShowcaseScroller, { label: 'Speakers' }, createElement('a', { href: '/speaker' }, 'Ada')));
    const region = screen.getByRole('region', { name: 'Speakers' });
    Object.defineProperties(region, { clientWidth: { value: 400 }, scrollBy: { value: scrollBy } });
    act(() => region.focus());
    fireEvent.keyDown(region, { key: 'ArrowRight' });
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 340, behavior: 'auto' });
    fireEvent.keyDown(region, { key: 'ArrowLeft' });
    expect(scrollBy).toHaveBeenLastCalledWith({ left: -340, behavior: 'auto' });
    scrollBy.mockClear();
    fireEvent.keyDown(screen.getByRole('link'), { key: 'ArrowRight' });
    expect(scrollBy).not.toHaveBeenCalled();
  });
});

it('keeps both odd-row loop seams free of adjacent identical organizations', () => {
  const { container } = render(createElement(CompanyMarquee, { items: entries(17), rows: 2 }));
  for (const track of container.querySelectorAll('.public-ticker-track')) {
    const names = [...track.querySelectorAll('img')].map(img => img.alt);
    for (const sequence of [names, [...names].reverse()])
      sequence.forEach((name, i) => expect(name).not.toBe(sequence[(i + 1) % sequence.length]));
  }
});
it('reserves identical control geometry from server paint through overflow measurement', async () => {
  let measure!: FrameRequestCallback;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { measure = callback; return 1; });
  const element = createElement(ShowcaseScroller, { label: 'Speakers' }, ...['Ada', 'Bob'].map(name => createElement('a', { key: name, href: '/speaker' }, name)));
  const host = document.createElement('div');
  host.innerHTML = renderToString(element);
  const before = host.querySelector('[data-showcase-controls]');
  expect(before?.className).toContain('h-11');
  expect(before?.getAttribute('aria-hidden')).toBe('true');
  const geometry = before?.className;
  const region = host.querySelector('[role="region"]')!;
  Object.defineProperties(region, { clientWidth: { value: 320 }, scrollWidth: { value: 900 } });
  const root = hydrateRoot(host, element);
  await act(async () => {});
  act(() => measure(0));
  expect(host.querySelector('[data-showcase-controls]')?.className).toBe(geometry);
  expect(host.querySelector('[data-showcase-controls]')?.getAttribute('aria-hidden')).toBe('false');
  expect(host.querySelector('button[aria-label="More Speakers"]')?.hasAttribute('disabled')).toBe(false);
  act(() => root.unmount());
});
