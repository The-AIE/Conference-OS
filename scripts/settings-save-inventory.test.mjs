/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inventory, sections } from './settings-save-inventory.mjs';

test('diagnostic inventory covers all sections without claiming enforcement', () => {
  const directory = 'src/app/(admin)/organizer/events/[slug]/settings/sections';
  assert.deepEqual(Object.keys(sections).sort(), readdirSync(directory).filter(name => name.endsWith('.tsx')).map(name => name.replace('.tsx', '')).sort());
  const report = inventory();
  assert.match(report.scope, /no enforcement/);
  assert.equal(report.actions.find(action => action.action === 'updateAiAgent').dispositions[0], 'changed-directly');
  assert.equal(report.handlers.find(handler => handler.handler === 'handleSaveAiAgent').disposition, 'migrated');
  assert.ok(report.actions.find(action => action.action === 'updateAiAgent').callers.some(caller => caller.file === 'tests/integration/release-fixture-independence.test.ts'));
  assert.equal(report.manualCount, report.manual.length);
  assert.equal('affectedFiles' in report, false);
  assert.deepEqual(report.diagnostics, []);
});

test('inventory prefilters irrelevant source and reports unmapped sections without enforcing a baseline', () => {
  const root = mkdtempSync(join(tmpdir(), 'settings-inventory-'));
  const settings = 'src/app/(admin)/organizer/events/[slug]/settings';
  try {
    for (const dir of [`${settings}/actions`, `${settings}/sections`, 'tests']) mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, `${settings}/actions/sample.ts`), 'export async function save() {}');
    writeFileSync(join(root, `${settings}/sections/new-section.tsx`), 'import { save } from "../actions/sample"; const handleSave = () => save();');
    writeFileSync(join(root, 'tests/irrelevant.ts'), 'const unrelated = true;');
    const report = inventory(root);
    assert.equal(report.parsedFiles, 2);
    assert.deepEqual(report.diagnostics, ['Unmapped settings section: new-section; classify its handlers.']);
    assert.equal(report.handlers[0].disposition, 'unclassified');
    assert.equal(report.actions[0].callers[0].local, 'save');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
