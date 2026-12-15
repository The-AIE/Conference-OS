/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// Deterministic browser proof: npm run test:showcase; also owned by test:e2e.
// Requests are fulfilled in memory; no app server, database or hosted preview.
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { build } from "esbuild";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { chromium, expect } from "@playwright/test";
import type { AxeResults } from "axe-core";
import { ShowcaseFixture } from "./showcase-fixture";

export async function runShowcase(count = 17, geometryOnly = false) {
  const rowCount = count >= 16 ? 2 : 1;
  const output = path.resolve("output/726/browser");
  await mkdir(output, { recursive: true });
  const bundle = await build({ entryPoints: ["tests/browser/showcase-entry.tsx"], bundle: true,
    write: false, format: "iife", platform: "browser",
    define: { "process.env": "{}", "process.env.NODE_ENV": '\"production\"' } });
  const js = bundle.outputFiles[0].text;
  const stylesheet = await postcss([tailwind()]).process(await readFile("src/app/globals.css", "utf8"), { from: "src/app/globals.css" });
  const css = stylesheet.css;
  const axe = await readFile("node_modules/axe-core/axe.min.js", "utf8");
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [390, 1920, 2560]) {
      for (const dir of ["ltr", "rtl"]) {
        const page = await browser.newPage({ viewport: { width, height: 1000 } });
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.route("**/*", (route) => {
          const url = new URL(route.request().url());
          if (url.pathname.endsWith(".svg"))
            return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="44"><rect width="128" height="44" rx="8" fill="#657080"/></svg>' });
          return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="en" dir="${dir}"><head><meta charset="utf-8"><title>Showcase proof</title><style>${css}</style></head><body><div id="root">${renderToString(createElement(ShowcaseFixture, { count }))}</div></body></html>` });
        });
        await page.goto("http://showcase.test/");
        const boxes = () => page.locator("[data-showcase-controls], [data-marquee-controls]").evaluateAll(
          (elements) => elements.map((el) => {
            const { x, y, width, height } = el.getBoundingClientRect();
            return [x, y, width, height];
          }),
        );
        const serverBoxes = await boxes();
        await page.addScriptTag({ content: js });
        assert.deepEqual(errors, []);
        await page.evaluate((value) => window.hydrateShowcase(value), count);
        const namedRegion = (name: string) => page.getByRole("region", { name, exact: true });
        const region = namedRegion("Featured speaker cards");
        const next = page.getByRole("button", { name: "Next Featured speaker cards" });
        const previous = page.getByRole("button", { name: "Previous Featured speaker cards" });
        await expect(next).toBeEnabled();
        assert.deepEqual(
          await boxes(),
          serverBoxes,
          "SSR to measured hydration must not shift geometry",
        );
        assert.deepEqual(await page.evaluate(() => window.hydrationErrors), []);
        const single = page.locator("[data-showcase-scroller]").last();
        await expect(single.locator("[data-showcase-controls]")).toHaveCSS(
          "visibility",
          "hidden",
        );
        assert.equal(
          await single
            .locator("[data-showcase-controls]")
            .evaluate((el) => el.getBoundingClientRect().height),
          44,
        );
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
        for (const button of await page.getByRole("button").all()) {
          const box = await button.boundingBox();
          assert(box && box.width >= 44 && box.height >= 44);
        }
        for (const strip of await page.locator("[data-marquee-strip]").all()) {
          await expect(strip).toHaveCSS("mask-image", /linear-gradient/);
          assert.equal(await strip.locator("button, a, [tabindex]").count(), 0);
        }
        const tracks = namedRegion("Companies").locator(".public-ticker-track");
        await expect(tracks).toHaveCount(rowCount);
        const motionTracks = page.locator("[data-speed-proof] .public-ticker-track");
        await expect(motionTracks).toHaveCount(rowCount * 2);
        const loopWidths: number[] = [];
        for (let row = 0; row < rowCount * 2; row++) {
          const geometry = await motionTracks.nth(row).evaluate((el) => {
            const copies = [...el.children].map(
              (copy) => copy.getBoundingClientRect().width,
            );
            const animation = el.getAnimations()[0];
            animation.pause();
            const duration = Number(animation.effect!.getTiming().duration);
            animation.currentTime = 0;
            const start = new DOMMatrix(getComputedStyle(el).transform).m41;
            animation.currentTime = duration / 2;
            const halfway = new DOMMatrix(getComputedStyle(el).transform).m41;
            animation.currentTime =
              duration * (1 - 0.05 / copies[0]);
            const beforeEnd = new DOMMatrix(getComputedStyle(el).transform).m41;
            animation.play();
            return {
              copies,
              duration,
              width: el.getBoundingClientRect().width,
              start,
              halfway,
              beforeEnd,
              direction: getComputedStyle(el).animationDirection,
            };
          });
          assert(Math.abs(geometry.copies[0] / (geometry.duration / 1000) - 8) < 0.01, "loop speed must remain 8px/s");
          loopWidths.push(geometry.copies[0]);
          console.log(JSON.stringify({ viewport: width, dir, count, row, copyWidth: geometry.copies[0], seconds: geometry.duration / 1000 }));
          assert(geometry.copies[0] >= width);
          assert(Math.abs(geometry.copies[0] - geometry.copies[1]) < 0.1);
          assert(Math.abs(geometry.width - geometry.copies[0] * 2) < 0.1);
          assert.equal(geometry.direction, row % rowCount ? "reverse" : "normal");
          assert(
            Math.abs(geometry.halfway + geometry.copies[0] / 2) < 0.1,
            "loop must translate exactly one copy per cycle",
          );
          assert(
            Math.abs(
              Math.abs(geometry.beforeEnd - geometry.start) -
                geometry.copies[0],
            ) < 0.1,
            "loop must travel one full copy before restarting",
          );
        }
        for (let marquee = 0; marquee < loopWidths.length; marquee += rowCount)
          assert(loopWidths.slice(marquee, marquee + rowCount).every((value) => Math.abs(value - loopWidths[marquee]) < 0.1), "rows in one marquee must share one loop distance");
        if (geometryOnly) {
          console.log(`PASS ${width}px ${dir}: hydration and loop geometry`);
          await page.close();
          continue;
        }
        await region.hover();
        await page.mouse.wheel(dir === "rtl" ? -200 : 200, 0);
        await expect
          .poll(() => region.evaluate((el) => Math.abs(el.scrollLeft)))
          .toBeGreaterThan(0);
        await page.waitForTimeout(400);
        await region.evaluate((el) =>
          el.scrollTo({ left: 0, behavior: "instant" }),
        );
        await expect(previous).toBeDisabled();
        // Native browser RTL is negative scrollLeft; assert the reached cards, not just a mocked sign.
        const links = region.getByRole("link");
        const seen = new Set<number>();
        async function visibleCards() {
          const indices = await links.evaluateAll((elements) =>
            elements.flatMap((el, index) => {
              const box = el.getBoundingClientRect();
              const viewport = el
                .closest('[role="region"]')!
                .getBoundingClientRect();
              return box.left >= viewport.left && box.right <= viewport.right
                ? [index]
                : [];
            }),
          );
          indices.forEach((index) => seen.add(index));
        }
        await visibleCards();
        for (const [control, other, key] of [[next, previous, "Enter"], [previous, next, "Space"]] as const) {
          await control.focus();
          for (let step = 0; step < 15 && (await control.isEnabled()); step++) {
            await control.press(key);
            await page.waitForTimeout(400);
            await visibleCards();
          }
          await expect(control).toBeDisabled();
          await expect(control).toBeFocused();
          const edge = await region.evaluate((el) => el.scrollLeft);
          await control.press(key);
          const disabledBox = await control.boundingBox();
          assert(disabledBox);
          await page.mouse.click(disabledBox.x + 22, disabledBox.y + 22);
          assert.equal(await region.evaluate((el) => el.scrollLeft), edge);
          await expect(other).toBeEnabled();
          assert.equal(seen.size, 8, "all cards must be reachable");
        }
        assert.equal(await region.evaluate((el) => el.scrollLeft), 0);
        await expect(page.getByRole("progressbar")).toHaveCount(0);
        await region.focus();
        await page.keyboard.press(dir === "rtl" ? "ArrowLeft" : "ArrowRight");
        await expect(previous).toBeEnabled();
        await page.waitForTimeout(400);
        await page.keyboard.press(dir === "rtl" ? "ArrowRight" : "ArrowLeft");
        await expect(previous).toBeDisabled();
        await expect.poll(() => region.evaluate((el) => el.scrollLeft)).toBe(0);
        // A real pointer sequence must retain its box, href, and scroll position through click.
        const target = links.nth(1);
        await target.evaluate((el) => {
          el.addEventListener("click", (event) => {
            event.preventDefault();
            el.setAttribute("data-clicked", "true");
          });
          const original = el.scrollIntoView.bind(el);
          el.scrollIntoView = (options) => {
            el.setAttribute("data-scrolled", "true");
            original(options);
          };
        });
        const resting = await target.boundingBox();
        assert(resting);
        // On mobile this is a partially visible card. Click its visible portion.
        const viewport = await region.boundingBox();
        assert(viewport);
        const x = Math.max(
          viewport.x + 30,
          Math.min(
            viewport.x + viewport.width - 30,
            resting.x + resting.width / 2,
          ),
        );
        await page.mouse.move(x, resting.y + 50);
        await page.waitForTimeout(250);
        const before = await target.boundingBox();
        assert(before);
        const scrollPosition = () => region.evaluate((el) => {
          const bounds = el.getBoundingClientRect(), content = el.firstElementChild!.getBoundingClientRect();
          return { physical: el.scrollLeft, logical: getComputedStyle(el).direction === "rtl" ? content.right - bounds.right : bounds.left - content.left };
        });
        const beforeScroll = await scrollPosition();
        await page.mouse.down();
        assert.deepEqual(await target.boundingBox(), before);
        await page.mouse.up();
        assert.deepEqual(await scrollPosition(), beforeScroll, "pointer click must not scroll its region");
        await expect(target).toHaveAttribute("data-clicked", "true");
        await expect(target).not.toHaveAttribute("data-scrolled", "true");
        await expect(target).toHaveAttribute(
          "href",
          "/events/workshop/speakers/speaker-1",
        );
        await region.focus();
        for (let index = 0; index < 8; index++)
          await page.keyboard.press("Tab");
        await expect(links.last()).toBeFocused();
        const paint = await links.last().evaluate((el) => {
          const box = el.getBoundingClientRect();
          const region = el.closest('[role="region"]')!;
          const bounds = region.getBoundingClientRect();
          return {
            gap: Math.min(
              box.left - bounds.left,
              bounds.right - box.right,
              box.top - bounds.top,
              bounds.bottom - box.bottom,
            ),
            mask: getComputedStyle(region).maskImage,
            outline: getComputedStyle(el).outlineWidth,
          };
        });
        assert(paint.gap >= 20, JSON.stringify(paint));
        assert.equal(paint.mask, "none");
        assert.equal(paint.outline, "2px");
        // Failure does not alter row width, timing or copy identity; every copy falls back.
        const mixed = namedRegion("Mixed entries");
        const geometry = () =>
          mixed
            .locator(".public-ticker-track")
            .evaluateAll((elements) =>
              elements.map((el) => [
                el.getBoundingClientRect().width,
                getComputedStyle(el).animationDuration,
              ]),
            );
        const initialGeometry = await geometry();
        await mixed.locator('img[alt="Cedar"]').first().dispatchEvent("error");
        await expect(mixed.locator('img[alt="Cedar"]')).toHaveCount(0);
        await mixed
          .locator('img[alt="Workshop 0"]')
          .first()
          .dispatchEvent("error");
        await expect(
          mixed.getByText("Workshop 0", { exact: true }),
        ).toHaveCount(2);
        assert.deepEqual(await geometry(), initialGeometry);
        while (await mixed.locator('img[alt^="Lanternwake"]').count()) await mixed.locator('img[alt^="Lanternwake"]').first().dispatchEvent("error");
        const fallbacks = mixed.locator('span').filter({ hasText: /^Lanternwake/ });
        await expect(fallbacks).toHaveCount(4);
        const rowBounds = await mixed.locator('.public-ticker-track').evaluateAll((rows) => rows.map((row) => ({ top: row.getBoundingClientRect().top, bottom: row.getBoundingClientRect().bottom })));
        assert(rowBounds[0].bottom < rowBounds[1].top, "fallback rows must not overlap");
        for (const fallback of await fallbacks.all()) {
          assert(await fallback.evaluate((el) => {
            const range = document.createRange(); range.selectNodeContents(el);
            const text = range.getBoundingClientRect(), box = el.getBoundingClientRect();
            return text.top >= box.top && text.bottom <= box.bottom && text.left >= box.left && text.right <= box.right && el.scrollHeight <= el.clientHeight;
          }), "long fallback text must stay inside its tile");
        }
        await page
          .getByRole("button", { name: "Pause scrolling" })
          .first()
          .click();
        await region.hover();
        for (const track of await tracks.all())
          await expect(track).toHaveCSS("animation-play-state", "paused");
        await page.addScriptTag({ content: axe });
        const accessibility = await page.evaluate(async () => {
          const runner = window as unknown as {
            axe: { run: () => Promise<AxeResults> };
          };
          return (await runner.axe.run()).violations.map(({ id, nodes }) => ({
            id,
            count: nodes.length,
          }));
        });
        assert.deepEqual(accessibility, []);
        if (dir === "ltr")
          await page.screenshot({
            path: `${output}/${width}.png`,
            fullPage: true,
          });
        await page.emulateMedia({ reducedMotion: "reduce" });
        await expect(page.locator(".public-ticker-track")).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: /scrolling/ }),
        ).toHaveCount(0);
        await expect(namedRegion("Companies").getByRole("img")).toHaveCount(count);
        await previous.click();
        assert.deepEqual(errors, []);
        console.log(
          `PASS ${width}px ${dir}: hydration, paging, pointer/Tab, paint, geometry, image failures, axe, reduced motion`,
        );
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}
if (process.argv[1]?.endsWith("/showcase-proof.ts"))
void runShowcase(Number(process.argv.find((arg) => arg.startsWith("--count="))?.split("=")[1] ?? 17), process.argv.includes("--geometry-only")).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
