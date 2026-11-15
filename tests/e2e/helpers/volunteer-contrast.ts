/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Shared volunteer color-contrast oracle. Specs do not import each other;
 * the owner journey and the public spec both call this helper.
 *
 * axe-core stays on the pinned 4.10.2 CDN already used by the public spec.
 * Serious color-contrast violations fail. Incomplete analyses and a scan
 * that checked zero nodes are reported in the assertion instead of counted
 * as a pass. Computed colors are attached for a later official contrast
 * calculation; this helper does not invent a ratio.
 */

import { writeFile } from 'node:fs/promises';
import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';

export const VOLUNTEER_AXE_CDN =
  'https://cdnjs.cloudflare.com/ajax/libs/axe-core/4.10.2/axe.min.js';
export const VOLUNTEER_AXE_VERSION = '4.10.2';

export type ContrastTarget = {
  name: string;
  locator: Locator;
};

type ContrastNode = {
  impact: string | null;
  target: string[];
  html: string;
  failureSummary: string | null;
};

type ContrastRule = {
  id: string;
  impact: string | null;
  description: string;
  help: string;
  nodeCount: number;
  targets: string[][];
  nodes: ContrastNode[];
};

type ContrastScan = {
  violations: ContrastRule[];
  incomplete: ContrastRule[];
  passes: ContrastRule[];
};

type ColorSample = {
  name: string;
  text: string;
  color: string;
  backgroundColor: string;
  compositedBackground: string | null;
  compositedForeground: string | null;
  fontSize: string;
  fontWeight: string;
  darkAncestor: boolean;
  backgroundLayers: string[];
};

export type ContrastEvidence = {
  label: string;
  axeVersion: string | null;
  checkedNodes: number;
  incompleteNodes: number;
  serious: ContrastRule[];
  scan: ContrastScan;
  colors: ColorSample[];
};

function seriousRules(scan: ContrastScan): ContrastRule[] {
  return scan.violations.filter((rule) => {
    if (rule.id !== 'color-contrast' || rule.nodes.length === 0) return false;
    return rule.impact === 'serious' || rule.impact === 'critical' || rule.impact == null;
  });
}

function nodeTotal(rules: ContrastRule[]): number {
  return rules
    .filter((rule) => rule.id === 'color-contrast')
    .reduce((sum, rule) => sum + rule.nodeCount, 0);
}

function checkedNodes(scan: ContrastScan): number {
  return nodeTotal(scan.passes) + nodeTotal(scan.violations);
}

function incompleteNodes(scan: ContrastScan): number {
  return nodeTotal(scan.incomplete);
}

async function ensureAxe(page: Page): Promise<void> {
  const present = await page.evaluate(() => {
    const axe = (globalThis as { axe?: { run?: unknown } }).axe;
    return typeof axe?.run === 'function';
  });
  if (!present) {
    await page.addScriptTag({ url: VOLUNTEER_AXE_CDN });
  }
}

export function volunteerWorkspaceRoot(page: Page): Locator {
  return page
    .getByRole('heading', { name: 'Volunteers', level: 1 })
    .locator('xpath=ancestor::div[contains(@class,"space-y-6")][1]');
}

async function readColor(locator: Locator, name: string): Promise<ColorSample> {
  await expect(locator, name).toBeVisible();
  return locator.evaluate((element, sampleName) => {
    function parseCssColor(input: string): { r: number; g: number; b: number; a: number } | null {
      const value = input.trim();
      if (value === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
      const match = value.match(/^rgba?\(([^)]+)\)$/i);
      if (!match?.[1]) return null;
      const parts = match[1].split('/');
      const channels = parts[0]?.trim().split(/[\s,]+/).filter(Boolean).map(Number) ?? [];
      if (channels.length < 3 || channels.slice(0, 3).some((channel) => Number.isNaN(channel))) {
        return null;
      }
      let alpha = 1;
      if (parts.length > 1) {
        const raw = parts[1]?.trim() ?? '';
        alpha = raw.endsWith('%') ? Number(raw.slice(0, -1)) / 100 : Number(raw);
      } else if (channels.length >= 4) {
        alpha = channels[3] ?? 1;
      }
      if (Number.isNaN(alpha)) return null;
      return { r: channels[0] ?? 0, g: channels[1] ?? 0, b: channels[2] ?? 0, a: alpha };
    }

    function rasterize(input: string): { r: number; g: number; b: number; a: number } | null {
      const canvas = element.ownerDocument.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext('2d');
      if (!context) return null;
      context.fillStyle = '#123456';
      const sentinel = String(context.fillStyle);
      context.fillStyle = input;
      if (String(context.fillStyle).toLowerCase() === sentinel.toLowerCase()) return null;
      context.clearRect(0, 0, 1, 1);
      context.fillRect(0, 0, 1, 1);
      const data = context.getImageData(0, 0, 1, 1).data;
      return {
        r: data[0] ?? 0,
        g: data[1] ?? 0,
        b: data[2] ?? 0,
        a: (data[3] ?? 0) / 255,
      };
    }

    function resolveColor(input: string) {
      return parseCssColor(input) ?? rasterize(input);
    }

    function composite(
      front: { r: number; g: number; b: number; a: number },
      back: { r: number; g: number; b: number; a: number },
    ) {
      const alpha = front.a + back.a * (1 - front.a);
      if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 };
      return {
        r: (front.r * front.a + back.r * back.a * (1 - front.a)) / alpha,
        g: (front.g * front.a + back.g * back.a * (1 - front.a)) / alpha,
        b: (front.b * front.a + back.b * back.a * (1 - front.a)) / alpha,
        a: alpha,
      };
    }

    function hex(color: { r: number; g: number; b: number }): string {
      const channel = (value: number) =>
        Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
      return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`;
    }

    const view = element.ownerDocument.defaultView;
    if (!view) {
      throw new Error('Computed style is unavailable');
    }
    const style = view.getComputedStyle(element);
    const layers: string[] = [];
    const paints: Array<{ r: number; g: number; b: number; a: number }> = [];
    let darkAncestor = false;
    let ancestor: Element | null = element;
    while (ancestor) {
      if (ancestor.classList.contains('dark')) darkAncestor = true;
      ancestor = ancestor.parentElement;
    }
    let node: Element | null = element;
    while (node) {
      const layerStyle = view.getComputedStyle(node);
      const parsed = resolveColor(layerStyle.backgroundColor);
      if (parsed && parsed.a > 0) {
        layers.push(`${node.tagName.toLowerCase()} ${layerStyle.backgroundColor}`);
        paints.push(parsed);
        if (parsed.a >= 1) break;
      }
      node = node.parentElement;
    }
    let composited = { r: 0, g: 0, b: 0, a: 0 };
    for (let index = paints.length - 1; index >= 0; index -= 1) {
      const paint = paints[index];
      if (paint) composited = composite(paint, composited);
    }
    const foreground = resolveColor(style.color);
    const opaqueBackdrop = composited.a >= 0.999;
    const compositedForeground = foreground && opaqueBackdrop
      ? hex(composite(foreground, { r: composited.r, g: composited.g, b: composited.b, a: 1 }))
      : null;
    return {
      name: sampleName,
      text: (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80),
      color: style.color,
      backgroundColor: style.backgroundColor,
      compositedBackground: opaqueBackdrop ? hex(composited) : null,
      compositedForeground,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      darkAncestor,
      backgroundLayers: layers.slice(0, 8),
    };
  }, name);
}

async function scan(scope: Locator): Promise<{ axeVersion: string | null; scan: ContrastScan }> {
  return scope.evaluate(async (root) => {
    const axe = (globalThis as {
      axe?: {
        version?: string;
        run: (node: Element, options: unknown) => Promise<{
          violations: Array<Record<string, unknown>>;
          incomplete: Array<Record<string, unknown>>;
          passes: Array<Record<string, unknown>>;
        }>;
      };
    }).axe;
    if (!axe) throw new Error('axe-core did not load');
    const results = await axe.run(root, {
      runOnly: { type: 'rule', values: ['color-contrast'] },
      resultTypes: ['violations', 'incomplete', 'passes'],
    });

    function nodes(value: unknown) {
      if (!Array.isArray(value)) return [];
      return value.slice(0, 30).map((node) => {
        const record = node as Record<string, unknown>;
        const target = Array.isArray(record.target)
          ? record.target.filter((item): item is string => typeof item === 'string').slice(0, 6)
          : [];
        return {
          impact: typeof record.impact === 'string' ? record.impact : null,
          target,
          html: typeof record.html === 'string' ? record.html.slice(0, 240) : '',
          failureSummary: typeof record.failureSummary === 'string'
            ? record.failureSummary.slice(0, 500)
            : null,
        };
      });
    }

    function rules(value: unknown, keepNodes: boolean) {
      if (!Array.isArray(value)) return [];
      return value
        .filter((rule) => (rule as { id?: string }).id === 'color-contrast')
        .map((rule) => {
          const record = rule as Record<string, unknown>;
          const parsedNodes = nodes(record.nodes);
          return {
            id: 'color-contrast',
            impact: typeof record.impact === 'string' ? record.impact : null,
            description: typeof record.description === 'string' ? record.description : '',
            help: typeof record.help === 'string' ? record.help : '',
            nodeCount: Array.isArray(record.nodes) ? record.nodes.length : parsedNodes.length,
            targets: parsedNodes.slice(0, 8).map((node) => node.target),
            nodes: keepNodes ? parsedNodes : [],
          };
        });
    }

    return {
      axeVersion: typeof axe.version === 'string' ? axe.version : null,
      scan: {
        violations: rules(results.violations, true),
        incomplete: rules(results.incomplete, true),
        passes: rules(results.passes, false),
      },
    };
  });
}

export async function scanScopedColorContrast(input: {
  page: Page;
  testInfo: TestInfo;
  scope: Locator;
  label: string;
  targets: ContrastTarget[];
}): Promise<ContrastEvidence> {
  await expect(input.scope, input.label).toBeVisible();
  await ensureAxe(input.page);
  const colors: ColorSample[] = [];
  for (const target of input.targets) {
    colors.push(await readColor(target.locator, target.name));
  }
  const scanned = await scan(input.scope);
  const evidence: ContrastEvidence = {
    label: input.label,
    axeVersion: scanned.axeVersion,
    checkedNodes: checkedNodes(scanned.scan),
    incompleteNodes: incompleteNodes(scanned.scan),
    serious: seriousRules(scanned.scan),
    scan: scanned.scan,
    colors,
  };
  const body = JSON.stringify(evidence, null, 2);
  await writeFile(input.testInfo.outputPath(`${input.label}-contrast.json`), body);
  await input.testInfo.attach(`${input.label}-contrast.json`, {
    body,
    contentType: 'application/json',
  });
  return evidence;
}

export function expectColorContrastClean(evidence: ContrastEvidence): void {
  const detail = JSON.stringify(
    {
      label: evidence.label,
      axeVersion: evidence.axeVersion,
      checkedNodes: evidence.checkedNodes,
      incompleteNodes: evidence.incompleteNodes,
      serious: evidence.serious,
      incomplete: evidence.scan.incomplete,
      colors: evidence.colors,
    },
    null,
    2,
  );
  expect(evidence.axeVersion, detail).toBe(VOLUNTEER_AXE_VERSION);
  expect(evidence.serious, detail).toEqual([]);
  expect(incompleteNodes(evidence.scan), detail).toBe(0);
  expect(evidence.incompleteNodes, detail).toBe(0);
  expect(evidence.checkedNodes, detail).toBeGreaterThan(0);
}

export async function withDocumentDark<T>(page: Page, run: () => Promise<T>): Promise<T> {
  const hadDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  await page.evaluate(() => {
    document.documentElement.classList.add('dark');
  });
  try {
    return await run();
  } finally {
    if (!hadDark) {
      await page.evaluate(() => {
        document.documentElement.classList.remove('dark');
      });
    }
  }
}
