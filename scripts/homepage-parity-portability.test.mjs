/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { mkdtempSync, writeFileSync, symlinkSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join, resolve } from 'node:path'; import { spawn, spawnSync } from 'node:child_process'; import assert from 'node:assert/strict'; import test from 'node:test';
test('homepage harness starts without setsid (#534)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'parity-')); let occupied;
  try {
    for (const name of ['env', 'openssl', 'perl', 'grep', 'diff', 'wc', 'cat', 'sleep', 'seq', 'curl']) symlinkSync(spawnSync('/bin/sh', ['-c', 'command -v "$1"', 'sh', name], { encoding: 'utf8' }).stdout.trim(), join(dir, name));
    const mock = '#!/bin/bash\ncase "${0##*/}" in\ngit) case "$1" in rev-parse) [ "$2" = HEAD ] && echo HEAD || echo "$PWD";; symbolic-ref|merge-base) echo HEAD;; esac;;\nnpm) :;;\nnode) [ "$1" = -e ] && exec "$REAL_NODE" "$@"; exec "$REAL_NODE" -e \'require("node:http").createServer((q,s)=>s.end(`<main id="events" id="subscribe" aria-label="Site directory"></main>`)).listen(process.argv[1])\' "${@: -1}";;\nesac\n';
    for (const name of ['git', 'npm', 'node']) writeFileSync(join(dir, name), mock, { mode: 0o755 });
    const env = { ...process.env, PATH: dir, REAL_NODE: process.execPath, PARITY_EXPECT: 'identical', PARENT_SNAP: join(dir, 'parent'), LANE_SNAP: join(dir, 'lane') }; const run = () => spawnSync('/bin/bash', [resolve('scripts/dev/homepage-parity.sh')], { encoding: 'utf8', timeout: 5000, env }); const open = port => spawnSync(process.execPath, ['-e', 'const s=require("node:net").connect({host:"127.0.0.1",port:+process.argv[1]},()=>{s.destroy();process.exit(0)});s.on("error",()=>process.exit(1))', String(port)]).status === 0;
    occupied = spawn(process.execPath, ['-e', 'require("node:http").createServer((q,s)=>s.end("stale")).listen(3131)']); for (let i = 0; i < 50 && !open(3131); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    const stale = run(); assert.notEqual(stale.status, 0, 'pre-occupied parity port must fail'); assert.match(stale.stderr, /port 3131 is already in use/);
    occupied.kill(); occupied = undefined; for (let i = 0; i < 50 && open(3131); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    const result = run(); assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /PARITY OK: normalised output is identical/);
    assert.equal(open(3131) || open(3132), false, 'parity servers must release both ports');
  } finally { occupied?.kill(); rmSync(dir, { recursive: true, force: true }); }
});
