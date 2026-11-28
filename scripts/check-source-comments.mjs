#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isMainModule } from './lib/is-main.mjs';
import { addedComments, checkHistory, garbleFailures, sourceComments, stripComments } from './source-comment-policy.mjs';

const SOURCE = /^src\/.*\.(?:ts|tsx|js|mjs)$/;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });

export async function githubIssueExists(number, { repository, token, fetchImpl = fetch }) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new Error('Invalid GitHub repository');
  const response = await fetchImpl(`https://api.github.com/repos/${repository}/issues/${number}`, {
    headers: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(15_000),
    redirect: 'error',
  });
  if (response.status === 404) return false;
  if (!response.ok) throw new Error(`GitHub issue lookup failed with HTTP ${response.status}`);
  const issue = await response.json();
  if (issue.number !== number || typeof issue.html_url !== 'string' ||
      !issue.html_url.startsWith(`https://github.com/${repository}/`)) {
    throw new Error('GitHub issue lookup returned an unexpected response');
  }
  return true;
}

export async function main(args = process.argv.slice(2)) {
  const values = new Map();
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    if (!['--base', '--head', '--mode'].includes(name) || !args[index + 1] || values.has(name)) {
      throw new Error('Usage: check-source-comments.mjs --base REF [--head REF] [--mode history|garble|cleanup]');
    }
    values.set(name, args[index + 1]);
  }
  const baseInput = values.get('--base');
  if (!baseInput) throw new Error('--base is required; refusing to guess the comparison baseline');
  const resolve = (ref) => git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim();
  const base = resolve(baseInput);
  const head = values.has('--head') ? resolve(values.get('--head')) : null;
  const mode = values.get('--mode') ?? 'history';
  if (!['history', 'garble', 'cleanup'].includes(mode)) throw new Error('Unknown comment check mode');
  const paths = [...new Set([
    ...git('diff', '--name-only', '-z', base, ...(head ? [head] : []), '--').split('\0'),
    ...(head ? [] : git('ls-files', '--others', '--exclude-standard', '-z', '--', 'src').split('\0')),
  ].filter(Boolean))];
  const repository = process.env.GITHUB_REPOSITORY ?? 'The-AIE/Conference-OS';
  const cache = new Map();
  const exists = async (number) => {
    if (!cache.has(number)) cache.set(number, await githubIssueExists(number, { repository, token: process.env.GITHUB_TOKEN }));
    return cache.get(number);
  };
  const failures = [];
  let count = 0;
  for (const file of paths) {
    if (!SOURCE.test(file)) {
      if (mode === 'cleanup' && !/^docs\/adr\/.*\.md$/.test(file)) failures.push(`${file}: outside cleanup source scope`);
      continue;
    }
    // Inspect tree membership before reading so missing files are deliberate additions/deletions,
    // while an unexpected git or filesystem read error still fails the check.
    const inTree = (ref) => git('ls-tree', '--name-only', ref, '--', file).trim() !== '';
    const before = inTree(base) ? git('show', `${base}:${file}`) : '';
    let after;
    if (head) after = inTree(head) ? git('show', `${head}:${file}`) : '';
    else {
      try { after = readFileSync(file, 'utf8'); }
      catch (error) { if (error.code === 'ENOENT') after = ''; else throw error; }
    }
    const oldComments = sourceComments(file, before);
    const newComments = sourceComments(file, after);
    count++;
    if (mode === 'cleanup' && stripComments(file, before) !== stripComments(file, after)) {
      failures.push(`${file}: executable content changed`);
    }
    const results = mode === 'history'
      ? await checkHistory(addedComments(oldComments, newComments), exists)
      : garbleFailures(oldComments, newComments);
    failures.push(...results.map((finding) => `${file}:${finding.line}: ${finding.message}`));
  }
  if (failures.length) {
    process.stderr.write(failures.join('\n') + '\n');
    return 1;
  }
  if (mode === 'history') process.stdout.write(`PASS: source comment history (${count} source files)\n`);
  else {
    process.stdout.write(`PASS: garble check (${count} source files; no malformed added comments, lost path slashes, or removed colors)\n`);
    if (mode === 'cleanup') process.stdout.write(`PASS: ${count} files are identical after TypeScript-parser comment stripping\n`);
  }
  return 0;
}

if (isMainModule(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    process.stderr.write(`Source comment check could not complete: ${error.message}\n`);
    process.exitCode = 2;
  });
}
