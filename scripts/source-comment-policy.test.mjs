/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { addedComments, checkHistory, DSAR_HISTORY_BASELINE, garbleFailures, historyReferences, isKnownHistoryBaseline, sourceComments, stripComments } from './source-comment-policy.mjs';
import { githubIssueExists } from './check-source-comments.mjs';
import { declarationDirectives } from './source-comment-directive-guard.mjs';

const comments = (text, file = 'src/example.ts') => sourceComments(file, text);
const garbles = (before, after) => garbleFailures(comments(before), comments(after)).map((f) => f.message);

test('parser distinguishes comments from URLs, regex literals, templates, and JSX text', () => {
  const source = 'const url = "https://example.com/#9999";\n' +
    'const regex = /https?:\\/\\/example/;\n' +
    'const template = `value ${url} // Codex #9999`;\n' +
    'const element = <div>round-2 review finding{/* Real comment. */}</div>;';
  assert.deepEqual(comments(source, 'src/example.tsx').map((c) => c.text), ['/* Real comment. */']);
});

test('parser rejects malformed source instead of silently skipping comments', () => {
  assert.throws(() => comments('const = ;'), /Cannot parse/);
});

test('comment stripping ignores prose but detects executable regex and template changes', () => {
  assert.equal(stripComments('x.ts', '/** Old. */ const x = 1;'), stripComments('x.ts', '/** New. */ const x = 1;'));
  for (const [before, after] of [
    ['const x = /a\\/\\/b/;', 'const x = /a\\/\\/c/;'],
    ['const x = `a ${1} // first`;', 'const x = `a ${1} // second`;'],
    ['const x = 1;', 'const x = 2;'],
  ]) assert.notEqual(stripComments('x.ts', before), stripComments('x.ts', after));
});

test('existing comments are exempt but a newly duplicated comment is checked', () => {
  const before = comments('// issue #9999\nconst x = 1;');
  const after = comments('// issue #9999\nconst x = 1;\n// issue #9999\nconst y = 2;');
  assert.equal(addedComments(before, after).length, 1);
  assert.equal(addedComments(before, before).length, 0);
});

test('history check resolves issue existence and fails on unknown numbers', async () => {
  const lookedUp = [];
  const result = await checkHistory(comments('// issue #123 and PR #9999\nconst x=1;'), async (number) => {
    lookedUp.push(number);
    return number === 123;
  });
  assert.deepEqual(lookedUp, [123, 9999]);
  assert.deepEqual(result.map((f) => f.message), ['issue/PR #9999 does not exist in this repository']);
});

test('history check preserves lookup failures instead of claiming success', async () => {
  await assert.rejects(checkHistory(comments('// issue #123\nconst x=1;'), async () => { throw new Error('offline'); }), /offline/);
});

test('history check recognizes narration split over lines and agent labels', () => {
  for (const text of ['// round-2 review', '// round 3\n// review finding', '// Codex #123', '// Devin review\n// finding', '/* CodeRabbit review: fix */', '/* Codex MEDIUM */', '// Gemini review: fix', '// Copilot review: fix', '// AI agent review: fix', '// Codex r1: fix']) {
    assert.equal(historyReferences(comments(text + '\nconst x=1;')[0]).narration, true, text);
  }
});

test('provider names, colors, paths, anchors, and real code references are not history', () => {
  for (const text of [
    '// Call Claude to generate a summary.',
    '// React error #185 means Maximum update depth exceeded.',
    '// XML character reference `#86`.',
    '// Code point of a numeric character reference body (`#86` or `#x56`).',
    '// Use background #123456 and bg #050710 with #fff.',
    '// Draw a constellation on #050710.',
    '// CSS selector #123 matches the element.',
    '// See https://example.com/#123 or /docs/#456.',
  ]) assert.deepEqual(historyReferences(comments(text + '\nconst x=1;')[0]), { narration: false, issues: [] }, text);
});

test('garble checks cover malformed additions without flagging unchanged legacy prose', () => {
  for (const [text, expected] of [
    ['//  Reason.', 'double space after comment marker'],
    ['/**  Reason. */', 'double space after comment marker'],
    ['// Reason ().', 'empty parentheses'],
    ['//, broken', 'comment starts with punctuation'],
    ['/**. */', 'comment starts with punctuation'],
    ['// Reason (missing', 'unclosed parenthesis'],
    ['// Invariant — see', 'dangling see reference'],
    ['// For details see', 'dangling see reference'],
    ['/** Reason\n * see\n */', 'dangling see reference'],
  ]) {
    const source = text + '\nconst x=1;';
    assert.ok(garbles('const x=1;', source).includes(expected), text);
    assert.deepEqual(garbles(source, source), [], text);
  }
});

test('complete multi-line parentheses and executable examples remain valid', () => {
  assert.deepEqual(garbles('', '// Keep the reason (including\n// this detail) with foo() and onConfirm={() => confirm()}.\nconst x=1;'), []);
  assert.deepEqual(garbles('', '// Reject stale tokens rather than storing text the buyer did not see.\nconst x=1;'), []);
});

test('garble check catches lost path slashes and real colors but permits issue removal', () => {
  assert.deepEqual(garbles('// Use /api/og/quote-card.\nconst x=1;', '// Use api/og/quote-card.\nconst x=1;'), ['path lost leading slash: /api/og/quote-card.']);
  assert.deepEqual(garbles('// Draw on #050710.\nconst x=1;', '// Draw the stars.\nconst x=1;'), ['removed color #050710']);
  for (const color of ['#050710', '#fff', '#abcd', '#0B1426', '#123456']) {
    assert.deepEqual(garbles(`// Use bg ${color}.\nconst x=1;`, '// Use the background.\nconst x=1;'), [`removed color ${color}`]);
  }
  assert.deepEqual(garbles('// issue #123 and PR #456\nconst x=1;', '// Keep the invariant.\nconst x=1;'), []);
});

test('GitHub lookup accepts issues and PRs, rejects missing references, and fails closed on service errors', async () => {
  const repository = 'The-AIE/Conference-OS';
  for (const kind of ['issues', 'pull']) {
    assert.equal(await githubIssueExists(42, { repository, fetchImpl: async () => new Response(JSON.stringify({ number: 42, html_url: `https://github.com/${repository}/${kind}/42` })) }), true);
  }
  assert.equal(await githubIssueExists(42, { repository, fetchImpl: async () => new Response('', { status: 404 }) }), false);
  for (const status of [401, 403, 429, 500]) {
    await assert.rejects(githubIssueExists(42, { repository, delay: async () => {}, fetchImpl: async () => new Response('', { status }) }), new RegExp(`HTTP ${status}`));
  }
  await assert.rejects(githubIssueExists(42, { repository, fetchImpl: async () => new Response('{}') }), /unexpected response/);
});


test('qualified and explicit issue references cannot bypass lookup or masquerade as colors', () => {
  for (const text of ['// The-AIE/Conference-OS#999999', '// issue 999999', '// PR 999999', '// Depends on #999999', '// https://github.com/The-AIE/Conference-OS/pull/999999']) {
    assert.deepEqual(historyReferences(comments(text + '\nconst x=1;')[0]).issues, [999999]);
  }
  assert.deepEqual(historyReferences(comments('// Depends on #123\nconst x=1;')[0]).issues, [123]);
  assert.equal(historyReferences(comments('// Claude review: preserve this\nconst x=1;')[0]).narration, true);
});

test('removing one repeated color occurrence still fails preservation', () => {
  assert.ok(garbles('// bg #fff\nconst a=1;\n// bg #fff\nconst b=2;', '// bg #fff\nconst a=1;\n// Background.\nconst b=2;').includes('removed color #fff'));
});


test('single-segment routes retain their leading slash', () => {
  assert.ok(garbles('// Allow /speaker and /sponsor.\nconst x=1;', '// Allow speaker and /sponsor.\nconst x=1;').some((message) => message.includes('path lost leading slash: /speaker')));
  for (const route of ['/404', '/_next', '/.well-known', '/[eventSlug]']) {
    assert.ok(garbles(`// Route ${route}.\nconst x=1;`, `// Route ${route.slice(1)}.\nconst x=1;`).some((message) => message.includes(`path lost leading slash: ${route}`)));
  }
  assert.deepEqual(garbles('// See `./confirmation-token.ts` and </button>.\nconst x=1;', '// See confirmation-token.ts and button.\nconst x=1;'), []);
});

test('whitespace-only comment damage is not hidden by history normalization', () => {
  assert.deepEqual(garbles('// Reason.\nconst x=1;', '//  Reason.\nconst x=1;'), ['double space after comment marker']);
});

test('zero-valued issue references are checked rather than silently ignored', async () => {
  assert.deepEqual(historyReferences(comments('// issue #0 and PR 0\nconst x=1;')[0]).issues, [0]);
  const result = await checkHistory(comments('// See #0.\nconst x=1;'), async () => false);
  assert.deepEqual(result.map((finding) => finding.message), ['issue/PR #0 does not exist in this repository']);
});

test('cross-repository references are rejected without treating their number as local', async () => {
  for (const ref of ['owner/repo#123', 'The-AIE/conference-os-private#123', 'https://github.com/owner/repo/issues/123']) {
    const calls = [];
    const result = await checkHistory(comments(`// See ${ref}.\nconst x=1;`), async (n) => { calls.push(n); return true; });
    assert.ok(result.some((f) => /cross-repository/.test(f.message)), ref);
    assert.deepEqual(calls, [], ref);
  }
});

test('numeric hex colors and ordinary round or review-queue language are not history', () => {
  for (const body of ['Use #999999.', 'Use #123456.', 'round 2 decimal places', 'Round 1 seats', 'The agent review queue is empty.']) {
    assert.deepEqual(historyReferences(comments(`// ${body}\nconst x=1;`)[0]), { narration: false, issues: [] }, body);
  }
  for (const body of ['round-2: preserve the invariant', 'Round 2 review finding', 'round 3: fix the guard']) {
    assert.equal(historyReferences(comments(`// ${body}\nconst x=1;`)[0]).narration, true, body);
  }
});

test('JSX display text is excluded even at adjacent token boundaries', () => {
  const source = 'const el = <div>/* issue #999999 */<span />// round-2 review{/* Real comment. */}</div>;';
  assert.deepEqual(comments(source, 'src/example.tsx').map((c) => c.text), ['/* Real comment. */']);
});

test('CRLF continuation prose and indented malformed markers are handled', () => {
  assert.deepEqual(garbles('', '// Keep the reason (including\r\n// this detail).\r\nconst x=1;'), []);
  assert.ok(garbles('', 'function f() {\n  // First.\n  //  Second.\n  return 1;\n}').includes('double space after comment marker'));
  assert.ok(garbles('', 'function f() {\n  // First.\n  //, broken\n  return 1;\n}').includes('comment starts with punctuation'));
});

test('history lookups are deduplicated and bounded but concurrent', async () => {
  let active = 0; let peak = 0; const calls = [];
  const result = await checkHistory(comments('// issue #1 #2 #3 #4 #5 #6 #1\nconst x=1;'), async (number) => {
    calls.push(number); active++; peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--; return true;
  });
  assert.deepEqual(result, []);
  assert.deepEqual(calls.sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
  assert.ok(peak > 1 && peak <= 4, `concurrency ${peak}`);
});

test('GitHub lookups retry transient errors and still fail closed after exhaustion', async () => {
  const repository = 'The-AIE/Conference-OS'; let calls = 0;
  const options = { repository, delay: async () => {}, fetchImpl: async () => {
    calls++;
    if (calls === 1) throw new DOMException('timed out', 'TimeoutError');
    if (calls === 2) return new Response('', { status: 503 });
    return new Response(JSON.stringify({ number: 42, html_url: `https://github.com/${repository}/issues/42` }));
  } };
  assert.equal(await githubIssueExists(42, options), true);
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(githubIssueExists(42, { ...options, fetchImpl: async () => { calls++; return new Response('', { status: 503 }); } }), /HTTP 503/);
  assert.equal(calls, 3);
});


test('deleted and transferred issues remain existing references without following redirects', async () => {
  for (const status of [301, 410]) {
    const exists = (number) => githubIssueExists(number, {
      repository: 'The-AIE/Conference-OS',
      fetchImpl: async (_url, options) => {
        assert.equal(options.redirect, 'manual');
        return new Response('', { status });
      },
    });
    assert.equal(await exists(42), true);
    const findings = await checkHistory(comments('// Round-2 review: issue #42\nconst x=1;'), exists);
    assert.deepEqual(findings.map((f) => f.message), ['review-round or agent narration']);
  }
});

test('permission denial fails closed with actionable permissions guidance', async () => {
  let calls = 0;
  await assert.rejects(githubIssueExists(42, {
    repository: 'The-AIE/Conference-OS',
    fetchImpl: async () => { calls++; return new Response('{"message":"Resource not accessible by integration"}', { status: 403 }); },
  }), /HTTP 403.*issues: read.*pull-requests: read/);
  assert.equal(calls, 1);
});

test('rate limits and server failures back off, honor Retry-After, and fail closed after three attempts', async () => {
  for (const [status, body, headers, expected] of [
    [403, '{"message":"You have exceeded a secondary rate limit."}', {}, [60000, 120000]],
    [403, '', { 'retry-after': '2' }, [2000, 4000]],
    [403, '', { 'x-ratelimit-remaining': '0' }, [60000, 120000]],
    [429, '', {}, [60000, 120000]],
    [503, '', {}, [100, 200]],
  ]) {
    const waits = [];
    let calls = 0;
    await assert.rejects(githubIssueExists(42, {
      repository: 'The-AIE/Conference-OS',
      delay: async (ms) => { waits.push(ms); },
      fetchImpl: async () => { calls++; return new Response(body, { status, headers }); },
    }), new RegExp(`HTTP ${status}`));
    assert.equal(calls, 3);
    assert.deepEqual(waits, expected);
  }
});

test('directive guard preserves text and never reads directive-like string contents as comments', () => {
  const directive = '// @ts-expect-error -- deliberate test';
  assert.deepEqual(declarationDirectives('x.ts', `function f() {\n  ${directive}\n  return 1;\n}`), [directive]);
  assert.deepEqual(declarationDirectives('x.ts', 'const text = "// @ts-ignore"; // ordinary reason'), []);
});

test('retired DSAR comment exceptions never qualify for the baseline', () => {
  const retired = [
  {
    "file": "src/inngest/data-subject-request-watchdog.ts",
    "line": 6,
    "text": "/**\n * Stale DataSubjectRequest recovery (#1608).\n *\n * `eraseDataSubject` creates a PROCESSING row, then runs the erasure inside\n * an interactive transaction. A crash (or a thrown error whose FAILED\n * catch-write itself fails) can leave that row PROCESSING forever \u2014 the\n * subject may be fully intact (rolled back) or the catch never ran. This\n * cron finds those rows and transitions them to FAILED so they surface in\n * the existing compliance UI for an admin re-trigger.\n *\n * Never auto-resolves to COMPLETED. A watchdog must not manufacture a\n * success state; only a real completed erasure may claim completion.\n * Re-running erasure after FAILED is safe: skip-if-redacted is idempotent.\n */"
  },
  {
    "file": "src/inngest/data-subject-request-watchdog.ts",
    "line": 100,
    "text": "// Round-2 review: the FAILED transition and its audit record must be\n    // one transaction. As separate autocommit writes, an audit-insert\n    // failure after the status flip left a FAILED row whose retry is\n    // filtered out by the PROCESSING predicate \u2014 the promised compliance\n    // record would never be created. Atomic: both persist or neither."
  },
  {
    "file": "src/lib/data-subject-rights/subject.ts",
    "line": 75,
    "text": "/**\n * Interactive-transaction budget for one subject's erasure.\n *\n * Prisma's default interactive-transaction `timeout` is 5s. Erasure used to\n * issue one write per row for registrations, registration answers,\n * scholarship applications, virtual registrations, ticket orders, group\n * seats, CFP submissions, speaker comms, volunteer profiles, and volunteer\n * benefit grants. An earlier comment called that \"seven\" loops; that count\n * left out volunteer profiles and grants. Those writes are now one\n * `updateMany` per distinct erasure payload, except volunteer profiles,\n * which stay one `update` per profile because `volunteerProfileErasureUpdate`\n * derives the alias from `profile.id` (known limit: profile writes still\n * grow with the number of live profiles). Serializable isolation, this 30s\n * timeout, and the 10s maxWait are unchanged. Revisit (and escalate to the\n * #1608 1b step-machine) if distinct payload groups, or the volunteer\n * profile count, still exceed the budget.\n */"
  },
  {
    "file": "src/lib/data-subject-rights/index.ts",
    "line": 6,
    "text": "/**\n * GDPR/CCPA data-subject rights (#140): export + erase/anonymize.\n *\n * Erasure anonymizes PII in place (no hard deletes) so financial/order\n * referential integrity is preserved. Export is scoped strictly to the\n * subject email and any clerkUserId values found on that subject's rows.\n */"
  }
];
  assert.deepEqual(DSAR_HISTORY_BASELINE, []);
  for (const entry of retired) {
    assert.equal(isKnownHistoryBaseline(entry.file, entry), false);
    assert.equal(isKnownHistoryBaseline('src/other.ts', entry), false);
    assert.equal(isKnownHistoryBaseline(entry.file, { ...entry, line: entry.line + 1 }), false);
    assert.equal(isKnownHistoryBaseline(entry.file, { ...entry, text: entry.text + ' changed' }), false);
  }
});

test('non-GitHub URL fragments and local path anchors are not repository references', () => {
  for (const ref of ['https://example.com/path#123', '/docs/section#123']) {
    assert.deepEqual(historyReferences(comments(`// See ${ref}.\nconst x=1;`)[0]), { narration: false, issues: [] });
  }
});


test('bare repository and GH issue references cannot evade history checks', async () => {
  for (const ref of ['cos#1348', 'conference-os-private#12', 'the-gibson#517']) {
    const findings = await checkHistory(comments(`// See ${ref}.\nconst x=1;`), async () => { throw new Error('foreign lookup'); });
    assert.deepEqual(findings.map((f) => f.message), [`cross-repository issue/PR reference ${ref}`]);
  }
  for (const [ref, number] of [['Conference-OS#12', 12], ['GH-1234', 1234]]) {
    assert.deepEqual(historyReferences(comments(`// See ${ref}.\nconst x=1;`)[0]).issues, [number]);
    const findings = await checkHistory(comments(`// See ${ref}.\nconst x=1;`), async () => false);
    assert.deepEqual(findings.map((f) => f.message), [`issue/PR #${number} does not exist in this repository`]);
  }
});

test('three-digit numeric colors need color or CSS context', () => {
  for (const body of ['color #999', 'colour #999', 'background: #999', 'border: 1px solid #999', '#999 on white']) {
    assert.deepEqual(historyReferences(comments(`// ${body}\nconst x=1;`)[0]).issues, [], body);
    assert.deepEqual(garbles(`// ${body}\nconst x=1;`, '// Clear explanation.\nconst x=1;'), ['removed color #999'], body);
  }
  for (const body of ['See #999', 'See #012', 'issue #999 on white']) {
    assert.deepEqual(historyReferences(comments(`// ${body}\nconst x=1;`)[0]).issues, [Number(body.match(/#(\d+)/)[1])], body);
  }
});

test('transfer to a different repository proves existence without forwarding credentials', async () => {
  let calls = 0;
  assert.equal(await githubIssueExists(42, {
    repository: 'The-AIE/Conference-OS', token: 'fixture-token',
    fetchImpl: async (url, options) => {
      calls++;
      assert.equal(url, 'https://api.github.com/repos/The-AIE/Conference-OS/issues/42');
      assert.equal(options.redirect, 'manual');
      return new Response('', { status: 301, headers: { location: 'https://api.github.com/repos/other/repository/issues/99' } });
    },
  }), true);
  assert.equal(calls, 1);
});

test('excessive Retry-After and reset waits fail before sleeping', async () => {
  for (const headers of [
    { 'retry-after': '3600' },
    { 'retry-after': new Date(Date.now() + 3_600_000).toUTCString() },
    { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.ceil(Date.now() / 1000) + 3600) },
  ]) {
    const waits = [];
    await assert.rejects(githubIssueExists(42, {
      repository: 'The-AIE/Conference-OS',
      delay: async (ms) => { waits.push(ms); },
      fetchImpl: async () => new Response('', { status: 429, headers }),
    }), /GitHub issue lookup retry wait budget exhausted.*180000ms.*job timeout/);
    assert.deepEqual(waits, []);
  }
});

test('total retry wait budget is shared across issue lookups', async () => {
  const retryBudget = { remainingMs: 180_000 };
  const waits = [];
  const options = {
    repository: 'The-AIE/Conference-OS', retryBudget,
    delay: async (ms) => { waits.push(ms); },
    fetchImpl: async () => new Response('', { status: 429, headers: { 'retry-after': '100' } }),
  };
  await assert.rejects(githubIssueExists(42, options), /retry wait budget exhausted/);
  await assert.rejects(githubIssueExists(43, options), /retry wait budget exhausted/);
  assert.deepEqual(waits, [100_000]);
  assert.equal(retryBudget.remainingMs, 80_000);
});

test('color context ends before a later sentence, line, or reference clause', async () => {
  for (const separator of ['. ', '.\n// ', '\n// ', '; ', ', see ', ' and see ']) {
    const source = `// Set background: #fff${separator}See #999.\nconst x = 1;`;
    const lookedUp = [];
    const findings = await checkHistory(comments(source), async (number) => { lookedUp.push(number); return false; });
    assert.deepEqual(lookedUp, [999], separator);
    assert.deepEqual(findings.map((finding) => finding.message), ['issue/PR #999 does not exist in this repository']);
  }
});

test('GitHub body stream failures retry within the shared attempt and sleep budgets', async () => {
  for (const status of [200, 503]) {
    let calls = 0;
    const waits = [];
    const retryBudget = { remainingMs: 300 };
    const found = await githubIssueExists(42, {
      repository: 'The-AIE/Conference-OS', retryBudget,
      delay: async (ms) => { waits.push(ms); },
      fetchImpl: async () => {
        calls++;
        if (calls === 1) throw new TypeError('network disconnected');
        if (calls === 2) return new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('body disconnected')); } }), { status });
        return Response.json({ number: 42, html_url: 'https://github.com/The-AIE/Conference-OS/issues/42' });
      },
    });
    assert.equal(found, true);
    assert.equal(calls, 3);
    assert.deepEqual(waits, [100, 200]);
    assert.equal(retryBudget.remainingMs, 0);
  }
});

test('GitHub body stream failures exhaust retries and cannot exceed the sleep budget', async () => {
  for (const remainingMs of [300, 100]) {
    let calls = 0;
    const waits = [];
    await assert.rejects(githubIssueExists(42, {
      repository: 'The-AIE/Conference-OS', retryBudget: { remainingMs },
      delay: async (ms) => { waits.push(ms); },
      fetchImpl: async () => {
        calls++;
        return new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('body disconnected')); } }));
      },
    }), remainingMs === 300 ? /body disconnected/ : /retry wait budget exhausted/);
    assert.equal(calls, remainingMs === 300 ? 3 : 2);
    assert.deepEqual(waits, remainingMs === 300 ? [100, 200] : [100]);
  }
});

test('malformed JSON and invalid issue responses are terminal without retrying', async () => {
  for (const body of ['{', '{}']) {
    let calls = 0;
    const waits = [];
    await assert.rejects(githubIssueExists(42, {
      repository: 'The-AIE/Conference-OS',
      delay: async (ms) => { waits.push(ms); },
      fetchImpl: async () => { calls++; return new Response(body); },
    }));
    assert.equal(calls, 1);
    assert.deepEqual(waits, []);
  }
});
