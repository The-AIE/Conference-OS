/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { expect, type Page } from "@playwright/test";

export async function motionSample(page: Page, initialize = false) {
  return page.locator('[data-speed-proof] .public-ticker-track').evaluateAll((rows, initialize) => rows.map((row) => {
    const animation = row.getAnimations()[0]; animation.pause();
    if (initialize) animation.currentTime = 5000;
    return new DOMMatrix(getComputedStyle(row).transform).m41;
  }), initialize);
}
export async function continuousMotion(page: Page, before: number[], width: number) {
  const compare = async (label: string) => {
    const after = await motionSample(page);
    assert(after.every((x, i) => Math.abs(x - before[i]) < 0.1), `${label}: translation jumped ${JSON.stringify({ before, after })}`);
    before = after;
  };
  await compare('hydration');
  for (const size of [width + 120, width]) {
    await page.setViewportSize({ width: size, height: 1000 });
    await page.waitForTimeout(100); await compare('resize');
  }
  await page.locator('[data-speed-proof] .public-ticker-track').evaluateAll((rows) => rows.forEach((row) => row.getAnimations()[0].play()));
}
export async function touchAndDirection(page: Page, width: number, dir: string) {
  const region = page.getByRole('region', { name: 'Featured speaker cards', exact: true });
  const next = page.getByRole('button', { name: 'Next Featured speaker cards' });
  const previous = page.getByRole('button', { name: 'Previous Featured speaker cards' });
  if (width === 390) {
    await region.evaluate((el) => el.scrollTo({ left: 0, behavior: 'instant' }));
    await expect(previous).toBeDisabled();
    const link = region.getByRole('link').nth(1);
    await link.evaluate((el) => {
      const region = el.closest('[role="region"]')!;
      const samples: unknown[] = [];
      for (const type of ['pointerdown', 'pointerup', 'focus', 'click']) el.addEventListener(type, (event) => {
        const a = region.getBoundingClientRect(), b = region.firstElementChild!.getBoundingClientRect();
        samples.push([type, region.scrollLeft, getComputedStyle(region).direction === 'rtl' ? b.right - a.right : a.left - b.left]);
        el.setAttribute('data-touch-samples', JSON.stringify(samples));
        if (type === 'click') event.preventDefault();
      });
    });
    const a = await region.boundingBox(), b = await link.boundingBox(); assert(a && b);
    assert(b.x < a.x || b.x + b.width > a.x + a.width, 'touch target must be partly visible');
    const session = await page.context().newCDPSession(page);
    const point = { x: Math.max(a.x + 30, Math.min(a.x + a.width - 30, b.x + b.width / 2)), y: b.y + 50 };
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.detach();
    const samples = JSON.parse((await link.getAttribute('data-touch-samples'))!) as [string, number, number][];
    assert.deepEqual(samples.map(([type]) => type), ['pointerdown', 'pointerup', 'focus', 'click']);
    assert(samples.every((sample) => sample[1] === samples[0][1] && sample[2] === samples[0][2]), 'touch down through delivered click must retain physical and logical offsets');
    await region.focus(); for (let i = 0; i < 8; i++) await page.keyboard.press('Tab');
    await expect(region.getByRole('link').last()).toBeInViewport();
    const companies = page.getByRole('region', { name: 'Companies', exact: true });
    await companies.locator('[data-marquee-strip]').tap({ position: { x: 195, y: 20 } });
    const rows = companies.locator('.public-ticker-track');
    for (const row of await rows.all()) await expect(row).toHaveCSS('animation-play-state', 'running');
    const before = await rows.evaluateAll((els) => els.map((el) => Number(el.getAnimations()[0].currentTime)));
    await page.waitForTimeout(100);
    assert((await rows.evaluateAll((els) => els.map((el) => Number(el.getAnimations()[0].currentTime)))).every((time, i) => time > before[i]), 'touch must not latch either row');
    await companies.getByRole('button', { name: 'Pause scrolling' }).tap();
    await expect(companies.getByRole('button', { name: 'Resume scrolling' })).toHaveAttribute('aria-pressed', 'true');
    for (const row of await rows.all()) await expect(row).toHaveCSS('animation-play-state', 'paused');
    await companies.getByRole('button', { name: 'Resume scrolling' }).tap();
    for (const row of await rows.all()) await expect(row).toHaveCSS('animation-play-state', 'running');
  }
  for (const direction of [dir === 'ltr' ? 'rtl' : 'ltr', dir]) {
    await page.evaluate((value) => { document.documentElement.dir = value; }, direction);
    await region.evaluate((el) => el.scrollTo({ left: 0, behavior: 'instant' }));
    await expect(previous).toBeDisabled(); await expect(next).toBeEnabled();
    await region.focus(); await page.keyboard.press(direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight');
    await expect.poll(() => region.evaluate((el) => el.scrollLeft * (getComputedStyle(el).direction === 'rtl' ? -1 : 1))).toBeGreaterThan(0);
    await page.waitForTimeout(400); await previous.click(); await expect(previous).toBeDisabled();
    await next.click(); await expect(previous).toBeEnabled(); await page.waitForTimeout(400);
    await region.focus(); await page.keyboard.press(direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft'); await expect(previous).toBeDisabled();
    await region.evaluate((el) => el.scrollTo({ left: el.scrollWidth * (getComputedStyle(el).direction === 'rtl' ? -1 : 1), behavior: 'instant' }));
    await expect(next).toBeDisabled(); await expect(previous).toBeEnabled();
  }
}
