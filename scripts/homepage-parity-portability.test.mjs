/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { mkdtempSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import test from 'node:test';
test('homepage harness starts without setsid (#534)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'parity-'));
  try {
    for (const name of ['env', 'openssl', 'perl', 'grep', 'diff', 'wc', 'cat', 'sleep']) symlinkSync(spawnSync('/bin/sh', ['-c', 'command -v "$1"', 'sh', name], { encoding: 'utf8' }).stdout.trim(), join(dir, name));
    const mock = '#!/bin/bash\ncase "${0##*/}" in\ngit) case "$1" in rev-parse) echo "$PWD";; symbolic-ref|merge-base) echo HEAD;; esac;;\nnpm) :;;\nnode) echo ready > "$MARKER";;\nseq) echo 1;;\ncurl) for n in {1..30}; do [ -f "$MARKER" ] && break; sleep .01; done; [ -f "$MARKER" ] || exit 1; if [ "$1" = -s ]; then echo \'<main id="events" id="subscribe" aria-label="Site directory"></main>\' > "$3"; echo 200; fi;;\nesac\n';
    for (const name of ['git', 'npm', 'node', 'seq', 'curl']) writeFileSync(join(dir, name), mock, { mode: 0o755 });
    const result = spawnSync('/bin/bash', [resolve('scripts/dev/homepage-parity.sh')], {
      encoding: 'utf8', timeout: 5000,
      env: { ...process.env, PATH: dir, MARKER: join(dir, 'ready'), PARITY_EXPECT: 'identical', PARENT_SNAP: join(dir, 'parent'), LANE_SNAP: join(dir, 'lane') },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /PARITY OK: normalised output is identical/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
