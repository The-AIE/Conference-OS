/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement, Profiler } from 'react';
import { renderToString } from 'react-dom/server';
import { hydrateRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent } from '@testing-library/react';
import { render, screen } from '../helpers/component-render';
import { CompanyMarquee, type MarqueeEntry } from '@/components/company-marquee';
import { ShowcaseScroller } from '@/components/showcase-scroller';
const entries = (length: number): MarqueeEntry[] => Array.from({ length }, (_, i) => ({
  name: `Org ${i}`, imageUrl: `/org-marks/org-${i}.svg`, kind: 'company', }));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
describe('marquee loop geometry and timing (#726)', () => {
  it.each([15, 16, 17, 23])('covers a 1920px viewport in both copies of a %i-entry compact roster', (length) => {
    const { container } = render(createElement(CompanyMarquee, { items: entries(length), tile: 'compact' }));
    const tracks = [...container.querySelectorAll<HTMLElement>('.public-ticker-track')];
    expect(tracks).toHaveLength(length < 16 ? 1 : 2);
    const columns = Math.ceil(length / tracks.length);
    expect(container.querySelector('[data-marquee-strip]')?.getAttribute('dir')).toBe('ltr');
    for (const track of tracks) {
      expect(track.className).not.toContain('gap-'); expect(track.children).toHaveLength(2);
      const [original, duplicate] = [...track.children] as HTMLElement[];
      expect(duplicate.getAttribute('aria-hidden')).toBe('true'); expect(original.className).toContain('min-w-[100vw]'); expect(original.className).toContain('pr-10'); expect(original.className).toContain('sm:pr-16'); expect(original.style.gridTemplateColumns).toBe(`repeat(${columns}, minmax(var(--marquee-slot), 1fr))`); expect(original.className).toBe(duplicate.className); expect(original.style.cssText).toBe(duplicate.style.cssText);
      for (const copy of [original, duplicate]) {
        expect(copy.children).toHaveLength(columns);
        const names = [...copy.querySelectorAll('img')].map(img => img.alt);
        expect(new Set(names).size).toBe(names.length); expect(names.length).toBe(length < 16 ? length : track === tracks[0] ? columns : Math.floor(length / 2));
        const filler = copy.querySelector('[data-marquee-filler]');
        if (filler) expect(filler.outerHTML).toContain('aria-hidden="true" inert=""');
        expect(copy.querySelector('[data-marquee-filler]')?.textContent ?? '').toBe('');
      }
    }
    const visibleNames = [...container.querySelectorAll('img')].filter((img) => !img.closest('[aria-hidden="true"]')).map((img) => img.alt);
    expect(visibleNames.sort()).toEqual(entries(length).map((e) => e.name).sort()); expect(tracks[1]?.dataset.direction).toBe(length >= 16 ? 'reverse' : undefined);
  });
  it.each([375, 1920])('packs avatars and mixed logos and removes failures from both copies at %ipx', width => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    const items: MarqueeEntry[] = [{ name: 'Ada', imageUrl: '/ada.png', kind: 'person' }, { name: 'Bob', imageUrl: '/bob.png', kind: 'person' }, ...entries(2)];
    const { container } = render(createElement(CompanyMarquee, { items }));
    const copies = () => [...container.querySelectorAll<HTMLElement>('.public-ticker-track > div')];
    if (width === 1920) expect(copies()[0].querySelector('[data-marquee-repeat]')).not.toBeNull(); expect(copies()[0].className).toContain('flex'); expect(copies()[0].className).not.toContain('grid');
    for (const name of ['Ada', 'Org 0', 'Bob']) {
      fireEvent.error(container.querySelector(`img[alt="${name}"]`)!);
      expect(container.querySelector(`img[alt="${name}"]`)).toBeNull();
      expect(copies().map(copy => [...copy.querySelectorAll('img')].filter(img => !img.closest('[data-marquee-repeat]')).length)).toEqual([items.length - ['Ada', 'Org 0', 'Bob'].indexOf(name) - 1, items.length - ['Ada', 'Org 0', 'Bob'].indexOf(name) - 1]);
      expect(copies()[0].innerHTML).toBe(copies()[1].innerHTML);
    }
    const pause = screen.getByRole('button', { name: 'Pause scrolling' }); pause.focus();
    expect(document.activeElement).toBe(pause); fireEvent.click(pause); expect(container.querySelector('.public-ticker-track')?.getAttribute('data-paused')).toBe('true');
  });
  it('renders a single reachable static roster for reduced motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const { container } = render(createElement(CompanyMarquee, { items: entries(17) }));
    expect(container.querySelector('.public-ticker-track')).toBeNull(); expect(screen.queryByRole('button')).toBeNull(); expect(screen.getAllByRole('img')).toHaveLength(17);
  });
  it.each([1, 2] as const)('preserves explicit duration and equal default row speeds with %i rows', (rows) => {
    const { container, rerender } = render(createElement(CompanyMarquee, { items: entries(17), rows, speedSeconds: 300 }));
    const durations = () => [...container.querySelectorAll<HTMLElement>('.public-ticker-track')].map((el) => el.style.getPropertyValue('--marquee-duration'));
    expect(durations()).toEqual(Array(rows).fill('300s'));
    rerender(createElement(CompanyMarquee, { items: entries(17), rows }));
    expect(durations()).toEqual(Array(rows).fill(`${220 / rows}s`));
    fireEvent.click(screen.getByRole('button', { name: 'Pause scrolling' }));
    expect([...container.querySelectorAll('.public-ticker-track')].every((el) => el.getAttribute('data-paused') === 'true')).toBe(true); expect(screen.getByRole('button', { name: 'Resume scrolling' }).getAttribute('aria-pressed')).toBe('true');
  });
  it('reserves non-overlapping mobile space for the two-row pause control', () => {
    const { container } = render(createElement(CompanyMarquee, { items: entries(17), rows: 2, }));
    const button = screen.getByRole('button', { name: 'Pause scrolling' });
    const controls = container.querySelector<HTMLElement>('[data-marquee-controls]');
    const strip = container.querySelector<HTMLElement>('[data-marquee-strip]');
    expect(controls).not.toBeNull(); expect(strip).not.toBeNull(); expect(controls?.contains(button)).toBe(true); expect(controls?.className).toContain('min-h-7'); expect(button.className).not.toContain('absolute'); expect(button.className).not.toContain('-translate-y-1/2'); expect(controls?.nextElementSibling).toBe(strip);
  });
});
describe('showcase paint and keyboard contracts (#726)', () => {
  it('keeps pointer focus stationary and scrolls keyboard focus on a non-leading speaker link', () => {
    render(createElement(ShowcaseScroller, { label: 'Speakers' }, ...['Ada', 'Bob'].map(name => createElement('a', { key: name, href: `/speakers/${name}` }, name))));
    const bob = screen.getByRole('link', { name: 'Bob' });
    bob.scrollIntoView = vi.fn();
    fireEvent.pointerDown(bob);
    bob.focus();
    expect(bob.scrollIntoView).not.toHaveBeenCalled();
    fireEvent.pointerUp(bob);
    expect(bob.getAttribute('href')).toBe('/speakers/Bob');
    bob.blur();
    fireEvent.keyDown(screen.getByRole('region'), { key: 'Tab' });
    bob.focus();
    expect(bob.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'start', behavior: 'instant' });
  });
  it('keeps keyed card identity and focus through reorder, with an index fallback for unkeyed cards', () => {
    const card = (name: string, key?: string) => createElement('input', { key, 'aria-label': name });
    const { rerender } = render(createElement(ShowcaseScroller, { label: 'Speakers' }, card('Ada', 'ada'), card('Bob', 'bob')));
    const ada = screen.getByRole('textbox', { name: 'Ada' });
    ada.scrollIntoView = vi.fn(); ada.focus();
    rerender(createElement(ShowcaseScroller, { label: 'Speakers' }, card('Bob', 'bob'), card('Ada', 'ada')));
    expect(screen.getByRole('textbox', { name: 'Ada' })).toBe(ada); expect(document.activeElement).toBe(ada);
    rerender(createElement(ShowcaseScroller, { label: 'Speakers' }, card('First'), card('Second')));
    const first = screen.getByRole('textbox', { name: 'First' });
    first.scrollIntoView = vi.fn(); first.focus();
    rerender(createElement(ShowcaseScroller, { label: 'Speakers' }, card('First'), card('Changed')));
    expect(screen.getByRole('textbox', { name: 'First' })).toBe(first); expect(document.activeElement).toBe(first);
  });
  it('keeps focus and lifted cards inside padded unmasked paint space', () => {
    const { container } = render(createElement(ShowcaseScroller, { label: 'Speakers' }, createElement('a', { href: '/speaker', className: 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2' }, 'Ada')));
    const region = screen.getByRole('region', { name: 'Speakers' });
    expect(region.className).toContain('overflow-x-auto'); expect(region.className).toContain('p-4'); expect(region.className).toContain('-m-4'); expect(region.className).toContain('focus-visible:-outline-offset-2'); expect(region.className).toContain('focus-within:[mask-image:none]'); expect(region.className).not.toContain('outline-offset-4');
    region.focus();
    expect(document.activeElement).toBe(region);
    screen.getByRole('link', { name: 'Ada' }).scrollIntoView = vi.fn();
    screen.getByRole('link', { name: 'Ada' }).focus();
    expect(screen.getByRole('link', { name: 'Ada' }).scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'start', behavior: 'instant' }); expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Ada' })); expect(container.querySelector('ul')?.className).toContain('gap-4');
  });
  it.each(['ltr', 'negative', 'reverse', 'default'])('supports keyboard paging without stealing link keys and honors reduced motion', model => {
    const create = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag, options) => {
      const el = create(tag, options);
      el.style.direction = model === 'ltr' ? 'ltr' : 'rtl';
      let left = model === 'default' ? 1 : 0;
      Object.defineProperty(el, 'scrollLeft', { configurable: true, get: () => left, set: value => { left = model === 'negative' ? Math.min(0, value) : value; } });
      return el;
    });
    let measure!: FrameRequestCallback;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { measure = callback; return 1; });
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    render(createElement(ShowcaseScroller, { label: 'Speakers' }, ...['One', 'Two', 'Three'].map(name => createElement('a', { key: name, href: '/speaker' }, name))));
    const region = screen.getByRole('region', { name: 'Speakers' });
    let position = model === 'default' ? 800 : 0;
    const sign = model === 'negative' || model === 'default' ? -1 : 1;
    const scrollBy = vi.fn(({ left }) => { position = Math.max(model === 'negative' ? -800 : 0, Math.min(model === 'negative' ? 0 : 800, position + left)); fireEvent.scroll(region); });
    Object.defineProperties(region, { clientWidth: { value: 400 }, scrollWidth: { value: 1200 }, scrollBy: { value: scrollBy }, scrollLeft: { get: () => position } });
    act(() => measure(0));
    for (const label of ['More Speakers', 'Previous Speakers']) {
      for (let i = 0; i < 3; i++) { fireEvent.click(screen.getByRole('button', { name: label })); act(() => measure(0)); }
      expect(screen.getByRole('button', { name: label }).hasAttribute('disabled')).toBe(true);
    }
    act(() => region.focus());
    fireEvent.keyDown(region, { key: 'ArrowRight' });
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 340 * sign, behavior: 'auto' });
    fireEvent.keyDown(region, { key: 'ArrowLeft' });
    expect(scrollBy).toHaveBeenLastCalledWith({ left: -340 * sign, behavior: 'auto' });
    scrollBy.mockClear();
    fireEvent.keyDown(screen.getAllByRole('link')[0], { key: 'ArrowRight' });
    expect(scrollBy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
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
  expect(before?.className).toContain('h-11'); expect(before?.getAttribute('aria-hidden')).toBe('true');
  const geometry = before?.className;
  const region = host.querySelector('[role="region"]')!;
  Object.defineProperties(region, { clientWidth: { value: 320 }, scrollWidth: { value: 900 } });
  const root = hydrateRoot(host, element);
  await act(async () => {});
  act(() => measure(0));
  expect(host.querySelector('[data-showcase-controls]')?.className).toBe(geometry); expect(host.querySelector('[data-showcase-controls]')?.getAttribute('aria-hidden')).toBe('false'); expect(host.querySelector('button[aria-label="More Speakers"]')?.hasAttribute('disabled')).toBe(false);
  act(() => root.unmount());
});
it.each([false, true])('retains accessible organization names after every logo fails (reduced=%s)', reduced => {
  vi.stubGlobal('matchMedia', () => ({ matches: reduced, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1920 });
  const { container } = render(createElement(CompanyMarquee, { items: entries(2) }));
  const pause = screen.queryByRole('button'); pause?.focus();
  for (const name of ['Org 0', 'Org 1']) {
    fireEvent.error(container.querySelector(`img[alt="${name}"]`)!);
    const names = [...container.querySelectorAll('span')].filter(el => el.textContent === name && !el.closest('[aria-hidden="true"]'));
    expect(names).toHaveLength(1);
    if (pause) expect(document.activeElement).toBe(pause);
  }
  expect(container.querySelector('img')).toBeNull();
  if (!reduced) {
    const copies = [...container.querySelectorAll('.public-ticker-track > div')];
    expect(copies[0].innerHTML).toBe(copies[1].innerHTML); expect(copies[0].querySelector('[data-marquee-repeat]')).not.toBeNull();
    fireEvent.click(pause!); expect(screen.getByRole('button', { name: 'Resume scrolling' })).toBe(pause);
  }
});
it('keeps marquee hydration and resize bursts stable without rebuilding the roster', async () => {
  const commits = vi.fn(); const element = createElement(Profiler, { id: 'marquee', onRender: commits }, createElement(CompanyMarquee, { items: entries(2) }));
  const host = document.createElement('div'); host.innerHTML = renderToString(element); const before = host.innerHTML;
  const errors = vi.fn(); const root = hydrateRoot(host, element, { onRecoverableError: errors }); await act(async () => {});
  expect(host.innerHTML).toBe(before); expect(errors).not.toHaveBeenCalled(); commits.mockClear();
  for (let width = 800; width < 1000; width++) { Object.defineProperty(window, 'innerWidth', { configurable: true, value: width }); act(() => { window.dispatchEvent(new Event('resize')); }); }
  expect(commits).not.toHaveBeenCalled(); act(() => root.unmount());
});
