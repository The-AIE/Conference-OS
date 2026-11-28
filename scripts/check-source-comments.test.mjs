/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('./check-source-comments.mjs', import.meta.url));

test('CLI checks real git diffs, untracked source, ADR scope, committed heads, and failure exits', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cos-source-comments-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (file, content) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  };
  const run = (...args) => spawnSync(process.execPath, [script, ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, GITHUB_TOKEN: '' },
  });
  const commit = () => {
    git('add', '.');
    git('commit', '-s', '-m', 'test: comment sensor fixture', '--trailer', 'Agent-Vendor: codex');
    return git('rev-parse', 'HEAD');
  };
  try {
    git('init');
    git('config', 'user.name', 'Comment Sensor Test');
    git('config', 'user.email', 'comment-sensor@example.invalid');
    git('config', 'commit.gpgsign', 'false');
    write('src/example.ts', '// Reason.\nexport const value = 1;\n');
    const base = commit();
    write('src/example.ts', '// Clearer reason.\nexport const value = 1;\n');
    let result = run('--base', base, '--mode', 'cleanup');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /1 files are identical after TypeScript-parser comment stripping/);

    write('docs/adr/001-reason.md', '# Decision\nPreserve the invariant.\n');
    git('add', 'docs');
    assert.equal(run('--base', base, '--mode', 'cleanup').status, 0);

    write('scripts/change.mjs', 'export const changed = true;\n');
    git('add', 'scripts');
    result = run('--base', base, '--mode', 'cleanup');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /outside cleanup source scope/);
    git('rm', '--cached', 'scripts/change.mjs');
    rmSync(path.join(root, 'scripts'), { recursive: true });

    write('src/untracked.ts', '// Codex review: corrected.\nexport const added = 1;\n');
    result = run('--base', base, '--mode', 'history');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /src\/untracked.ts:1: review-round or agent narration/);
    rmSync(path.join(root, 'src/untracked.ts'));

    const head = commit();
    write('src/example.ts', '// Clearer reason.\nexport const value = 2;\n');
    result = run('--base', base, '--mode', 'cleanup');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /executable content changed/);
    assert.equal(run('--base', base, '--head', head, '--mode', 'cleanup').status, 0);

    write('src/example.ts', '//  malformed\nexport const value = 1;\n');
    result = run('--base', base, '--mode', 'garble');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /double space after comment marker/);
    assert.equal(run('--base', 'not-a-real-ref').status, 2);
    assert.equal(run().status, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
