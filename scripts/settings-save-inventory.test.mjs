/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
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
  assert.deepEqual(report.affectedFiles, [...new Set(report.affectedFiles)].sort());
});
