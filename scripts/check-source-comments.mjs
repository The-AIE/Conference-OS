#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isMainModule } from './lib/is-main.mjs';
import { resolveComparisonCommits } from './agent-quality-sensors-lib.mjs';
import { addedComments, checkHistory, garbleFailures, isKnownHistoryBaseline, sourceComments, stripComments } from './source-comment-policy.mjs';

const SOURCE = /^src\/.*\.(?:ts|tsx|js|mjs)$/;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });

// Bound total retry sleeps across the scan below the ten-minute CI job timeout.
const RETRY_WAIT_BUDGET_MS = 180_000;

export async function githubIssueExists(number, {
  repository, token, fetchImpl = fetch,
  retryBudget = { remainingMs: RETRY_WAIT_BUDGET_MS },
  delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new Error('Invalid GitHub repository');
  const wait = async (ms) => {
    if (ms > retryBudget.remainingMs) {
      throw new Error(`GitHub issue lookup retry wait budget exhausted (${RETRY_WAIT_BUDGET_MS}ms total); refusing to wait past the job timeout`);
    }
    retryBudget.remainingMs -= ms;
    await delay(ms);
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    let body;
    let issue;
    try {
      response = await fetchImpl(`https://api.github.com/repos/${repository}/issues/${number}`, {
        headers: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        signal: AbortSignal.timeout(15_000),
        redirect: 'manual',
      });
      // Body reads can fail after headers arrive; they share the request's
      // attempt and sleep budgets. JSON syntax errors remain terminal.
      if (response.ok) issue = await response.json();
      else if (![301, 404, 410].includes(response.status)) body = await response.text();
    } catch (error) {
      if (attempt === 2 || !['TimeoutError', 'AbortError', 'TypeError'].includes(error.name)) throw error;
      await wait(100 * 2 ** attempt);
      continue;
    }
    if (response.status === 404) return false;
    // Gone and transferred issues prove the original number existed. Do not follow
    // a transfer with our token or misreport historical references as invented.
    if (response.status === 301 || response.status === 410) {
      await response.body?.cancel();
      return true;
    }
    if (!response.ok) {
      const retryAfter = response.headers.get('retry-after');
      const rateLimited = response.status === 429 || (response.status === 403 && (
        retryAfter !== null || response.headers.get('x-ratelimit-remaining') === '0' ||
        /secondary rate limit|rate limit exceeded|abuse detection/i.test(body)
      ));
      if (attempt < 2 && (rateLimited || response.status >= 500)) {
        const retryMs = retryAfter === null ? 0 : /^\d+$/.test(retryAfter)
          ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
        const resetMs = response.headers.get('x-ratelimit-remaining') === '0'
          ? Number(response.headers.get('x-ratelimit-reset')) * 1000 - Date.now() : 0;
        const waitMs = Math.max(
          Number.isFinite(retryMs) ? retryMs : 0,
          Number.isFinite(resetMs) ? resetMs : 0,
          rateLimited ? (retryMs > 0 ? retryMs : 60_000) * 2 ** attempt : 100 * 2 ** attempt,
        );
        await wait(waitMs);
        continue;
      }
      if (response.status === 403 && !rateLimited) {
        throw new Error('GitHub issue lookup failed with HTTP 403: token cannot read repository issues; verify repository access and issues: read and pull-requests: read permissions');
      }
      throw new Error(`GitHub issue lookup failed with HTTP ${response.status}`);
    }
    if (!issue || issue.number !== number || typeof issue.html_url !== 'string' ||
        !issue.html_url.startsWith(`https://github.com/${repository}/`)) {
      throw new Error('GitHub issue lookup returned an unexpected response');
    }
    return true;
  }
  throw new Error('GitHub issue lookup exhausted retries');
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
  const comparison = resolveComparisonCommits(baseInput, values.get('--head') ?? 'HEAD');
  const base = comparison.base;
  const head = values.has('--head') ? comparison.head : null;
  const mode = values.get('--mode') ?? 'history';
  if (!['history', 'garble', 'cleanup'].includes(mode)) throw new Error('Unknown comment check mode');
  const paths = [...new Set([
    ...git('diff', '--name-only', ...(mode === 'cleanup' ? ['--no-renames'] : []), '-z', base, ...(head ? [head] : []), '--').split('\0'),
    ...(head ? [] : git('ls-files', '--others', '--exclude-standard', '-z', '--', ...(mode === 'cleanup' ? [] : ['src'])).split('\0')),
  ].filter(Boolean))];
  const repository = process.env.GITHUB_REPOSITORY ?? 'The-AIE/Conference-OS';
  const cache = new Map();
  const retryBudget = { remainingMs: RETRY_WAIT_BUDGET_MS };
  const exists = async (number) => {
    if (!cache.has(number)) cache.set(number, githubIssueExists(number, { repository, token: process.env.GITHUB_TOKEN, retryBudget }));
    return cache.get(number);
  };
  const failures = [];
  const historyComments = [];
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
    if (mode === 'history') {
      historyComments.push(...addedComments(oldComments, newComments)
        .filter((comment) => !isKnownHistoryBaseline(file, comment))
        .map((comment) => ({ ...comment, file })));
    } else {
      failures.push(...garbleFailures(oldComments, newComments)
        .map((finding) => `${file}:${finding.line}: ${finding.message}`));
    }
  }
  if (mode === 'history') {
    failures.push(...(await checkHistory(historyComments, exists))
      .map((finding) => `${finding.file}:${finding.line}: ${finding.message}`));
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
