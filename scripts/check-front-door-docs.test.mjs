/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import '../tests/fixtures/operator-identifiers.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkFrontDoorDocs,
  checkDocumentation, checkOperationalDocContracts,
  checkRepositoryMarkdownLinks, markdownReader,
  countQuickstartCommands,
  repoPathFromToken,
} from './check-front-door-docs.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const QUICK = '```bash\nnpm ci\nnpm run dev\n```\n';

function writeFixture(overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'front-door-'));
  const files = {
    'package.json': JSON.stringify({
      scripts: {
        dev: 'next dev -p 3111',
        test: 'vitest run',
        lint: 'eslint .',
        'typecheck:ci': 'tsc --noEmit',
      },
    }),
    'README.md': `# ConferenceOS\n\n${QUICK}\n[License](LICENSE)\n`,
    'ARCHITECTURE.md': '# Architecture\n\nThe client is `src/lib/db.ts`.\n',
    'CONTRIBUTING.md': '# Contributing\n\nRun `npm run test`.\n',
    LICENSE: 'license\n',
    'src/lib/db.ts': 'export {}\n',
    '.env.example': 'DATABASE_URL=\n',
    ...overrides,
  };
  for (const [rel, content] of Object.entries(files)) {
    if (content == null) continue;
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return root;
}

function codes(result) {
  return result.violations.map((item) => item.code);
}

function cleanup(root) {
  rmSync(root, { recursive: true, force: true });
}

function inFixture(overrides, check) {
  const root = writeFixture(overrides);
  try { return check(root); } finally { cleanup(root); }
}

test('a readable fixture with a real quickstart command passes', () => {
  const root = writeFixture();
  try {
    const readme = readFileSync(join(root, 'README.md'), 'utf8');
    assert.equal(countQuickstartCommands(readme) > 0, true);
    JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const result = checkFrontDoorDocs(root);
    assert.deepEqual(result.violations, [], JSON.stringify(result.violations));
    assert.equal(result.ok, true);
  } finally {
    cleanup(root);
  }
});

test('a missing relative link fails, and the markdown still parses', () => {
  const readme = `# Hi\n\n[Gone](./no-such-file.md)\n\n${QUICK}`;
  assert.equal(readme.includes('[Gone](./no-such-file.md)'), true);
  const root = writeFixture({ 'README.md': readme });
  try {
    const roundTrip = readFileSync(join(root, 'README.md'), 'utf8');
    assert.equal(roundTrip, readme);
    JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('broken-relative-link'));
  } finally {
    cleanup(root);
  }
});

test('quoted sample fences cannot close an outer fence or hide later prose', () => { for (const prefix of ['', '> ']) inFixture({ 'docs/fences.md': `${prefix}\`\`\`md\n${prefix}> \`\`\`\n${prefix}[Sample](./ignored.md)\n${prefix}\`\`\`\n[Live](./missing.md)\n\`\`\`md\n[Sample](./also-ignored.md)\n\`\`\`\n` }, (root) => { const result = checkRepositoryMarkdownLinks(root); assert.deepEqual(result.violations.map(({ code, line }) => ({ code, line })), [{ code: 'broken-relative-link', line: 5 }]); }); });
 test('list-shaped indented code does not change the following prose base', () => { for (const [parent, indent] of [['', '    '], ['- Parent\n', '      ']]) inFixture({ 'DOCUMENTATION.md': `${parent}\n${indent}- [Sample](./ignored.md) \`scripts/ignored.mjs\`\n\n    [Live](./missing.md) \`scripts/missing.mjs\`\n`, 'scripts/existing.mjs': '' }, (root) => { const result = checkRepositoryMarkdownLinks(root); assert.deepEqual(result.violations.map(({ code }) => code), parent ? ['broken-relative-link', 'missing-repo-path'] : []); }); });
 test('section citations use full paths and only real headings', () => { for (const heading of ['## 7. Real', '```md\n## 7. Sample\n```', '    ## 7. Indented', '<!--\n## 7. Hidden\n-->\n## 8. Other']) inFixture({ 'src/check.ts': '// docs/release-architecture/nested/plan.md §7\n', 'docs/release-architecture/nested/plan.md': heading, 'docs/runbooks/plan.md': '## 7. Wrong file' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), heading.startsWith('##') ? [] : ['missing-doc-section'])); for (const hidden of ['<script>\n## 9. Hidden\n</script>', '<div>\n## 9. Hidden\n\n']) inFixture({ 'src/check.ts': '// docs/runbooks/plan.md §9\n', 'docs/runbooks/plan.md': hidden }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['missing-doc-section'], hidden)); inFixture({ 'src/check.ts': '// docs/runbooks/plan.md §1\n', 'docs/runbooks/plan.md': '## 1. Real\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), [])); inFixture({ 'src/check.ts': '// docs/release-architecture/missing/plan.md §7\n', 'docs/runbooks/plan.md': '## 7. Wrong file' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['missing-repo-path'])); });
test('HTML-comment headings cannot satisfy Markdown heading links', () => { for (const [file, source] of [['NOTES.md', '[hidden](docs/plan.md#7-hidden)'], ['docs/guide.md', '[hidden](./plan.md#7-hidden)']]) inFixture({ 'docs/plan.md': '<!--\n## 7. Hidden\n-->\n## 8. Rendered\n', [file]: source }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['missing-doc-section'])); inFixture({ 'docs/plan.md': '<!--\n## 7. Hidden\n-->\n## 8. Rendered\n[see](#7-hidden)\n[rendered](#8-rendered)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'])); });
test('quoted lazy paragraph links remain rendered after an unquoted continuation', () => inFixture({
  'docs/guide.md': '> Quoted guidance\nlazy continuation\n>     [Missing](./missing.md)\n',
}, (root) => assert.deepEqual(
  checkRepositoryMarkdownLinks(root).violations.map(({ code, line }) => ({ code, line })),
  [{ code: 'broken-relative-link', line: 3 }],
)));
test('the production scanner uses one decoded case-folded fragment contract without slugifying authored ids', () => {
  const target = '<a id="v1.2"></a>\n## Install!\n';
  const ordinary = '[id](./target.md#V1%2E2)\n[heading](./target.md#INSTALL)\n[flat](./target.md#v12)\n[bang](./target.md#install!)\n[dot](./target.md#in.stall)\n';
  inFixture({
    'docs/target.md': target,
    'docs/ordinary.md': ordinary,
    'src/citation.ts': 'export const source = { runbook: "docs/target.md#V1%2E2" };\n',
  }, (root) => {
    const result = checkRepositoryMarkdownLinks(root);
    assert.deepEqual(
      result.violations.map(({ code, detail }) => ({ code, detail })),
      [
        { code: 'missing-doc-section', detail: './target.md is missing heading #v12' },
        { code: 'missing-doc-section', detail: './target.md is missing heading #install!' },
        { code: 'missing-doc-section', detail: './target.md is missing heading #in.stall' },
      ],
    );
  });
});
test('invalid percent-encoded fragments fail consistently through the real repository gate', () => inFixture({
  'docs/target.md': '<a id="v1.2"></a>\n',
  'docs/ordinary.md': '[bad](./target.md#v1%)\n',
  'src/citation.ts': 'export const source = { runbook: "docs/target.md#v1%" };\n',
}, (root) => assert.deepEqual(
  checkRepositoryMarkdownLinks(root).violations.map(({ code }) => code),
  ['broken-relative-link', 'missing-doc-section'],
)));
test('an injected parseMarkdown-shaped reader remains a supported production-scanner contract', () => inFixture({
  'docs/injected.md': '[Missing](#missing)\n',
}, (root) => {
  const readMarkdown = (file) => {
    const text = readFileSync(join(root, file), 'utf8');
    return {
      lines: text.split('\n'),
      states: text.split('\n').map(() => ({ code: false, fenced: false, listContent: 0 })),
      masked: text,
      unclosedFence: 0,
    };
  };
  let result;
  assert.doesNotThrow(() => { result = checkRepositoryMarkdownLinks(root, { readMarkdown }); });
  assert.deepEqual(codes(result), ['broken-relative-link']);
  assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link']);
}));
test('dedented block interruptions end open code spans while genuine lazy text remains inside', () => {
  const interrupting = [
    '## Later', '```\n```', '- item', '1. item', '---', '> quote', '<script>\n</script>',
    '| a |\n| --- |',
  ];
  for (const boundary of interrupting) inFixture({
    'docs/margin.md': `- see \`start\n${boundary}\n[Missing](#missing) \`\n`,
  }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'], boundary));
  for (const markdown of [
    '- see `start\nlazy text\n[Missing](#missing) `\n',
    '- outer\n  - see `start\n        ## Code heading\n    [Missing](#missing) `\n',
  ]) inFixture({ 'docs/lazy.md': markdown }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), [], markdown));
  for (const markdown of [
    '> - see `start\n> ## Later\n> [Missing](#missing) `\n',
    '- outer\n  - see `start\n- [Missing](#missing) `\n',
    '- see `start\n\n[Missing](#missing) `\n',
    '- see `start\n  ## Later\n  [Missing](#missing) `\n',
    '    ## Code heading\n[Missing](#code-heading)\n',
  ]) inFixture({ 'docs/control.md': markdown }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'], markdown));
  for (const markdown of [
    '- outer\n  - see `start\n    2. item\n    [Missing](#missing) `\n',
    '- outer\n  - see `start\n    | a |\n    | -- |\n    [Missing](#missing) `\n',
    '- outer\n  - see `start\n    <div>\n    [Missing](#missing) `\n',
  ]) inFixture({ 'docs/masked.md': markdown }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), [], markdown));
});
test('Setext candidates contain only open paragraph lines in the production scanner', () => {
  for (const [markdown, expected] of [
    ['[id]: #here\nmore\n---\n[A](#more)\n[B](#id-here-more)\n', ['broken-relative-link', 'broken-relative-link']],
    ['- item\n  more\n---\n[A](#more)\n', ['broken-relative-link']],
    ['- ### Listed heading\n  [Valid](#listed-heading)\nParagraph heading\n---\n[Valid](#paragraph-heading)\n', []],
    ['[Missing](#gone)\nmore\n---\n[Valid](#missing-more)\n', ['broken-relative-link']],
    ['![Image](./image.png)\nmore\n---\n[Valid](#image-more)\n', ['broken-relative-link']],
  ]) inFixture({ 'docs/setext.md': markdown }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), expected, markdown));
});
test('rendered HTML tags supply complete case-insensitive link and explicit-anchor attributes only', () => {
  for (const source of [
    '<a HREF=#missing>text</a>\n',
    '<a HREF="#missing">text</a>\n',
    '<img SRC=missing.png>\n',
  ]) inFixture({ 'docs/html.md': source }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'], source));
  inFixture({ 'docs/html.md': 'See href=#missing and src=missing.png in prose.\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), []));
  for (const source of [
    '<a title=">" id="custom"></a>\n[Go](#custom)\n',
    '<a title=\'>\' name=legacy id=modern></a>\n[L](#legacy) [M](#modern)\n',
  ]) inFixture({ 'docs/html.md': source }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), [], source));
  for (const source of [
    '`<a id="fake"></a>`\n[Go](#fake)\n',
    '```html\n<a id="fake"></a>\n```\n[Go](#fake)\n',
  ]) inFixture({ 'docs/html.md': source }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'], source));
});
test('comment openers use backslash parity and retain established masking controls', () => {
  for (const source of [
    '<!-- <a id="fake"></a> -->\n[Go](#fake)\n',
    '\\\\<!-- <a id="fake"></a> -->\n[Go](#fake)\n',
    '```html\n<a id="fake"></a>\n```\n[Go](#fake)\n',
  ]) inFixture({ 'docs/comments.md': source }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'], source));
  inFixture({ 'docs/comments.md': '`<!-- <a id="fake"></a>`\n[Go](#fake)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link']));
  inFixture({ 'docs/comments.md': 'unmatched ` tick\n[Go](#fake)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link']));
});
test('only CommonMark type-2 openers begin block comments', () => {
  for (const source of [
    '    <!-- not a comment\n[Missing](./missing.md)\n',
    'See `code <!--\n[Missing](./missing.md)\n',
    'See <!-- comment\n[Missing](#missing)\n',
  ]) inFixture({ 'docs/comment-boundary.md': source }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'], source));
});
test('front matter and raw HTML blocks cannot invent rendered links or anchors', () => {
  inFixture({ 'docs/metadata.md': '---\ntitle: "[Hidden](#missing)"\n---\n## Present\n[Present](#present)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), []));
  for (const tag of ['script', 'pre', 'style', 'textarea']) inFixture({
    'docs/html-block.md': `<${tag}>\n<a id="${/pre|textarea/.test(tag) ? 'live' : 'fake'}"></a> ## Fake heading\n</${tag}>\n[Go](#fake-heading)\n`,
  }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'], tag));
});
test('CommonMark type 6 and 7 HTML blocks mask headings through the ending blank line', () => {
  for (const tag of ['div', 'details', 'h1', 'table', 'span']) inFixture({
    'docs/html-block-heading.md': `<${tag}>\n## Fake heading\n</${tag}>\n\n[Go](#fake-heading)\n`,
  }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'], tag));
  inFixture({
    'docs/html-block-heading.md': '<div>\n## Fake heading\n</div>\n\n## Real heading\n[Go](#real-heading)\n',
  }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), []));
  inFixture({
    'docs/html-inline.md': 'Paragraph starts\n<span>\n## Real heading\n[Go](#real-heading)\n',
  }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), []));
});

test('type 6 HTML tag followers cannot hide rendered relative links', () => {
  for (const opener of ['<div/foo>', '<div/', '</div/foo>', '<h2/id>']) {
    for (const prefix of ['', '  ', '> ']) {
      const source = `${prefix === '  ' ? '- item\n' : ''}${prefix}${opener}\n${prefix}[Missing](./missing.md)\n`;
      inFixture({ 'docs/follower.md': source }, (root) => {
        assert.deepEqual(checkRepositoryMarkdownLinks(root).violations.filter(({ detail }) => detail === './missing.md (docs/missing.md)').map(({ code, line }) => ({ code, line })),
          [{ code: 'broken-relative-link', line: prefix === '  ' ? 3 : 2 }], source);
      });
    }
  }
  for (const opener of ['<div>', '<div/>', '<div', '<div class=x>', '<div\tclass=x>', '</div>']) {
    inFixture({ 'docs/follower.md': `${opener}\n[Hidden](./hidden.md)\n\n[Missing](./missing.md)\n` }, (root) => {
      assert.deepEqual(checkRepositoryMarkdownLinks(root).violations.map(({ code, line }) => ({ code, line })),
        [{ code: 'broken-relative-link', line: 4 }], opener);
    });
  }
});
test('fence masking and unclosed diagnostics come from the same container-aware parse', () => { for (const source of ['- item\n  ```\n  [Hidden](#missing)\n  ```\n', '```\n[Hidden](#missing)\n```\n', '> ```\n> [Hidden](#missing)\n> ```\n']) inFixture({ 'docs/fence.md': source }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), [], source)); inFixture({ 'docs/fence.md': '- item\n  ```\n  hidden\n```\n[After](#after)\n## Later\n[Later](#later)\n' }, (root) => { const result = checkRepositoryMarkdownLinks(root); assert.deepEqual(codes(result), ['unclosed-fence']); assert.equal(result.violations[0].line, 4); }); });
test('blank lines remain inside list-item fences and prose after the closer stays live', () => inFixture({ 'docs/list-fence.md': '1. Step\n   ```bash\n   echo a\n\n   # not a heading [hidden](./ignored.md)\n   ```\n\n[Missing](./missing.md)\n' }, (root) => assert.deepEqual(checkRepositoryMarkdownLinks(root).violations.map(({ code, line }) => ({ code, line })), [{ code: 'broken-relative-link', line: 8 }])));
test('an unquoted blank ends a quoted fence while top-level blanks remain fenced', () => { for (const newline of ['\n', '\r\n']) inFixture({ 'docs/quoted-fence.md': `> \`\`\`${newline}> code${newline}${newline} [x](missing.md)${newline}` }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'], JSON.stringify(newline))); inFixture({ 'docs/top-fence.md': '```\ncode\n\n[x](missing.md)\n```\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), [])); });
test('comment spans mask only valid comment bytes and leave surrounding links live', () => {
  for (const source of [
    '[Before](./before.md) <!-- todo\n--> and [After](./after.md)\n',
    '[Before](./before.md) <!-- todo --> [After](./after.md)\n',
  ]) inFixture({ 'docs/comment-span.md': source }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link', 'broken-relative-link'], source));
  inFixture({ 'docs/comment-blank.md': 'Paragraph <!-- unfinished\n\n[After](./after.md)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link']));
  inFixture({ 'docs/comment-container.md': '> - <!-- block\n>\n>   [Hidden](./hidden.md) --> [After](./after.md)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link']));
  for (const source of [
    '    <!-- code opener\n[After](./after.md)\n',
    '`code <!-- across\nlines`\n[After](./after.md)\n',
  ]) inFixture({ 'docs/comment-control.md': source }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'], source));
  for (const closed of ['<!-->', '<!--->']) inFixture({ 'docs/comment-closed.md': `${closed} [After](./after.md)\n` }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'], closed));
});
test('multi-line HTML tags retain rendered links, images, ids, and names', () => {
  inFixture({ 'docs/multiline-html.md': '<img\n  src="./missing.png"\n  width="600">\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link']));
  for (const anchor of ['id="rendered"', 'name="rendered"']) inFixture({ 'docs/multiline-anchor.md': `<a\n  ${anchor}\n></a>\n[Go](#rendered)\n` }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), [], anchor));
  inFixture({ 'docs/blank-stop.md': '<img\n\n[Missing](./missing.md)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link']));
  inFixture({ 'docs/malformed-tag.md': '<img title="unfinished\n\n[Missing](./missing.md)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link']));
});
test('pre and textarea retain rendered links and anchors while script and style stay inert', () => {
  for (const tag of ['pre', 'textarea']) {
    inFixture({ 'docs/live-html-link.md': `<${tag}>\n<a href="./missing.md">missing</a>\n</${tag}>\n` }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'], tag));
    inFixture({ 'docs/live-html-anchor.md': `<${tag}>\n<a id="live"></a>\n</${tag}>\n[Go](#live)\n` }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), [], tag));
  }
  for (const tag of ['script', 'style']) inFixture({ 'docs/inert-html.md': `<${tag}>\n<a href="./missing.md" id="inert"></a>\n</${tag}>\n[Go](#inert)\n` }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'], tag));
});
test('HTML blocks end with their quote or list container and quoted blanks end types 6 and 7', () => { for (const source of ['> <script>\n> var x = 1;\n\n[Missing](./missing.md)\n', '> <style>\n> x {}\n\n[Missing](./missing.md)\n', '- item\n  <script>\n  var x\n\n[Missing](./missing.md)\n', '> <script>\n> x\n> </script>\n[Missing](./missing.md)\n']) inFixture({ 'docs/container-html.md': source }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'], source)); inFixture({ 'docs/container-html.md': '> <div>\n> <a href="./missing.md">x</a>\n>\n> [After](./after.md)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link', 'broken-relative-link'])); inFixture({ 'docs/container-html.md': '<script>\n[Hidden](./hidden.md)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), [])); });
test('type 6 and 7 HTML blocks expose all live raw attributes but no Markdown', () => { for (const source of ['<div>\n<a href="./missing.md">x</a>\n</div>\n', '<div align="center"><a href="./missing.md"><img src="./missing.png"></a></div>\n', '<table>\n<tr><td><a href="./missing.md">x</a></td></tr>\n</table>\n']) inFixture({ 'docs/raw-html.md': source }, (root) => assert.ok(codes(checkRepositoryMarkdownLinks(root)).every((code) => code === 'broken-relative-link') && codes(checkRepositoryMarkdownLinks(root)).length === (source.includes('missing.png') ? 2 : 1), source)); inFixture({ 'docs/raw-html.md': '<div\n id="real-anchor">\n</div>\n\n[Go](#real-anchor)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), [])); inFixture({ 'docs/raw-html.md': '<div>\n## Fake heading\n</div>\n\n## Real heading\n[Fake](#fake-heading) [Real](#real-heading)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'])); });
test('astral text keeps rendered HTML and following records on UTF-16 offsets', () => inFixture({ 'docs/emoji-html.md': '😀 before\n\n<div\n id="real">\n<a\n href="./missing.md">x</a>\n</div>\n\n[Real](#real)\n## After\n[After](#after)\n' }, (root) => assert.deepEqual(checkRepositoryMarkdownLinks(root).violations.map(({ code, line, detail }) => ({ code, line, detail })), [{ code: 'broken-relative-link', line: 6, detail: './missing.md (docs/missing.md)' }])));
test('GitHub heading tags exclude HTML but retain comparisons', () => { for (const [heading, good, bad] of [['A < b > C', 'a--b--c', 'a--c'], ['A <= B', 'a--b', 'a'], ['A >= B', 'a--b', 'a'], ['A <b>B</b> C', 'a-b-c', 'a-bb-c']]) inFixture({ 'docs/heading-tags.md': `## ${heading}\n[Good](#${good}) [Bad](#${bad})\n` }, (root) => assert.deepEqual(checkRepositoryMarkdownLinks(root).violations.map(({ detail }) => detail), [`missing heading #${bad}`], heading)); });
test('empty heading slugs do not perturb real duplicate suffixes', () => inFixture({ 'docs/duplicates.md': '## !!!\n## 😀\n## -1\n## -1\n## Same\n## Same\n## Same\n[Dash](#-1) [Dash duplicate](#-1-1) [Wrong](#-1-2) [Zero](#same) [One](#same-1) [Two](#same-2)\n' }, (root) => assert.deepEqual(checkRepositoryMarkdownLinks(root).violations.map(({ detail }) => detail), ['missing heading #-1-2'])));
test('pre and textarea share raw-HTML heading, fragment, section, and attribute semantics', () => { for (const tag of ['pre', 'textarea']) { const document = `<${tag}>\n## 9. Hidden\n<a href="./missing.md" id="live"></a>\n</${tag}>\n## 1. Real\n[Nine](#9-hidden) [One](#1-real) [Live](#live)\n`; inFixture({ 'docs/runbooks/plan.md': document, 'src/hidden.ts': '// docs/runbooks/plan.md §9\n', 'src/real.ts': '// docs/runbooks/plan.md §1\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link', 'broken-relative-link', 'missing-doc-section'], tag)); } });
test('list-item raw HTML uses its measured content margin and hides sample headings', () => { for (const source of ['- <pre>\n  ## 9. Hidden\n  </pre>\n  [Missing](./missing.md)\n  ## 1. Real\n', '- <textarea>\n  ## 9. Hidden\n  </textarea>\n  [Missing](./missing.md)\n  ## 1. Real\n', '1.  <pre>\n    ## 9. Hidden\n    </pre>\n    [Missing](./missing.md)\n    ## 1. Real\n', '10. <textarea>\n    ## 9. Hidden\n    </textarea>\n    [Missing](./missing.md)\n    ## 1. Real\n', '- item\n\n    <pre>\n    ## 9. Hidden\n    </pre>\n    [Missing](./missing.md)\n    ## 1. Real\n', '- <div>\n  ## 9. Hidden\n\n  [Missing](./missing.md)\n  ## 1. Real\n', '- outer\n  - <pre>\n    ## 9. Hidden\n    </pre>\n    [Missing](./missing.md)\n    ## 1. Real\n', '> - <pre>\n>   ## 9. Hidden\n>   </pre>\n>   [Missing](./missing.md)\n>   ## 1. Real\n', ' > - <pre>\n >   ## 9. Hidden\n >   </pre>\n >   [Missing](./missing.md)\n >   ## 1. Real\n', '   > - <pre>\n   >   ## 9. Hidden\n   >   </pre>\n   >   [Missing](./missing.md)\n   >   ## 1. Real\n', '- outer\n  > - <pre>\n  >   ## 9. Hidden\n  >   </pre>\n  >   [Missing](./missing.md)\n  >   ## 1. Real\n', '- item\n\t<pre>\n\t## 9. Hidden\n\t</pre>\n\t[Missing](./missing.md)\n\t## 1. Real\n', ...['- item\n<script>\n## 9. Hidden\n[Hidden](./hidden.md)\n</script>\n## 1. Real\n[Missing](./missing.md)\n', '- item\n<pre>\n## 9. Hidden\n[Hidden](./hidden.md)\n</pre>\n## 1. Real\n[Missing](./missing.md)\n', '- item\n<style>\n## 9. Hidden\n[Hidden](./hidden.md)\n</style>\n## 1. Real\n[Missing](./missing.md)\n', '10. item\n<textarea>\n## 9. Hidden\n[Hidden](./hidden.md)\n</textarea>\n## 1. Real\n[Missing](./missing.md)\n', '- item\n\n<script>\n## 9. Hidden\n[Hidden](./hidden.md)\n</script>\n## 1. Real\n[Missing](./missing.md)\n', '> - item\n<script>\n## 9. Hidden\n[Hidden](./hidden.md)\n</script>\n## 1. Real\n[Missing](./missing.md)\n', '- item\r\n<script>\r\n## 9. Hidden\r\n[Hidden](./hidden.md)\r\n</script>\r\n## 1. Real\r\n[Missing](./missing.md)\r\n']]) inFixture({ 'docs/runbooks/plan.md': `${source}[Nine](#9-hidden) [One](#1-real)\n`, 'src/hidden.ts': '// docs/runbooks/plan.md §9\n', 'src/real.ts': '// docs/runbooks/plan.md §1\n' }, (root) => assert.deepEqual(checkRepositoryMarkdownLinks(root).violations.map(({ code, detail }) => ({ code, detail })), [{ code: 'broken-relative-link', detail: './missing.md (docs/runbooks/missing.md)' }, { code: 'broken-relative-link', detail: 'missing heading #9-hidden' }, { code: 'missing-doc-section', detail: 'docs/runbooks/plan.md is missing heading §9' }], source)); });
test('quoted multiline HTML attributes ignore container markers but literal greater-than ends a tag', () => { for (const [source, detail] of [['> <a\n> href="./missing.md">x</a>\n', './missing.md (docs/missing.md)'], ['> <a href=\n> "./missing.md">x</a>\n', './missing.md (docs/missing.md)'], ['> <img\n> src="./missing.png" id="live">\n> [Go](#live)\n', './missing.png (docs/missing.png)'], ['> <img src="./missing.png" id=\n> "live">\n> [Go](#live)\n', './missing.png (docs/missing.png)'], ['- item\n\n  > <img\n  > src="./missing.png">\n', './missing.png (docs/missing.png)'], ['- item\n\n  > <a href=\n  > "./missing.md">x</a>\n', './missing.md (docs/missing.md)'], ['<div\n> id="not-an-id">\n\n[Go](#not-an-id)\n', 'missing heading #not-an-id']]) inFixture({ 'docs/quoted-attributes.md': source }, (root) => assert.deepEqual(checkRepositoryMarkdownLinks(root).violations.map(({ code, detail }) => ({ code, detail })), [{ code: 'broken-relative-link', detail }], source)); });
test('type 1 HTML attributes cross blanks while type 6 attributes stop there', () => { for (const tag of ['pre', 'textarea']) inFixture({ 'docs/raw-blank.md': `<${tag}>\n<a\n id="live"\n href="./missing.png"\n\n>\n</${tag}>\n[Go](#live)\n` }, (root) => assert.deepEqual(checkRepositoryMarkdownLinks(root).violations.map(({ code, detail }) => ({ code, detail })), [{ code: 'broken-relative-link', detail: './missing.png (docs/missing.png)' }], tag)); inFixture({ 'docs/raw-blank.md': '<div>\n<a href="./missing.md"\n\n>\n</div>\n\n[After](./after.md)\n' }, (root) => assert.deepEqual(checkRepositoryMarkdownLinks(root).violations.map(({ code, detail }) => ({ code, detail })), [{ code: 'broken-relative-link', detail: './after.md (docs/after.md)' }])); });
test('paragraphs, unterminated tag-like prose, and code spans have bounded forward work', () => { for (const lines of [200, 400, 800]) inFixture({ 'docs/linear-code.md': Array.from({ length: lines }, (_, index) => `text < comparison ${index} \`code\``).join('\n') + '\n## Target\n[Go](#target)\n' }, (root) => { const diagnostics = {}; assert.deepEqual(checkRepositoryMarkdownLinks(root, { diagnostics }).violations, []); assert.ok(diagnostics.inlineSteps <= lines * 60 && diagnostics.htmlSteps <= lines * 4, `${lines}: ${JSON.stringify(diagnostics)}`); }); });
test('container and inline analysis traverses a long document with bounded forward work', () => inFixture({
  'docs/linear.md': Array.from({ length: 2_000 }, (_, index) => `> - row ${index} \`code <!-- ${index}\``).join('\n') + `\n${Array.from({ length: 4_000 }, () => 'text <!--').join(' ')}\n## Target\n[Go](#target)\n`,
}, (root) => {
  const diagnostics = {};
  assert.deepEqual(checkRepositoryMarkdownLinks(root, { diagnostics }).violations, []);
  assert.ok(diagnostics.structureSteps <= 12_500, JSON.stringify(diagnostics));
  assert.ok(diagnostics.inlineSteps <= 250_000, JSON.stringify(diagnostics));
}));
test('one container model governs quoted list code spans, comments, fences, and live links', () => inFixture({
  'docs/shared-model.md': '> - `sample <!--\n>   still code`\n>   ```md\n>   [Hidden](./hidden.md)\n>   ```\n>   <!-- hidden [Hidden](./also-hidden.md) -->\n>   [Live](./missing.md)\n',
}, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'])));
test('public Markdown recursion checks archive and every other nested directory', () => {
  const root = writeFixture({
    'docs/kept.md': '[Missing](./missing.md)\n',
    'docs/archive/deep/checked.md': '[Checked](./missing.md)\n',
    'docs/nested/node_modules/deep/public.md': '[Public](./missing.md)\n',
    'docs/nested/vendor/deep/public.md': '[Public](./missing.md)\n',
    'docs/nested/generated/deep/public.md': '[Public](./missing.md)\n',
    'docs/nested/archive/deep/public.md': '[Public](./missing.md)\n',
  });
  const visited = [];
  const readDirectory = (path, options) => {
    visited.push(path);
    return readdirSync(path, options);
  };
  try {
    const result = checkRepositoryMarkdownLinks(root, { readDirectory });
    assert.equal(codes(result).filter((code) => code === 'broken-relative-link').length, 6);
    assert.ok(visited.some((path) => path.endsWith('/docs/nested')));
    assert.equal(visited.some((path) => path.includes('/docs/archive')), true, 'docs/archive');
    for (const name of ['node_modules', 'vendor', 'generated', 'archive'])
      assert.equal(visited.some((path) => path.includes(`/docs/nested/${name}`)), true, name);
  } finally { cleanup(root); }
});
test('front matter closes across blank lines but malformed metadata remains visible', () => {
  inFixture({ 'docs/front-matter.md': '---\ntitle: Example\n\nsummary: "[Hidden](./hidden.md)"\n## Phantom\n---\n## Real\n[Real](#real)\n[Missing](./missing.md)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link']));
  for (const source of ['---\ntitle: Example\n\n[Visible](./missing.md)\n', '---\nnot metadata\n---\n[Visible](./missing.md)\n']) inFixture({ 'docs/malformed-front-matter.md': source }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'], source));
});
test('a missing relative link in a nested documentation file fails', () => inFixture({ 'docs/guides/setup.md': '# Setup\n\n[Missing](../missing.md)\n' }, (root) => assert.ok(checkRepositoryMarkdownLinks(root).violations.some((item) => item.code === 'broken-relative-link' && item.file === 'docs/guides/setup.md'))));
test('a backticked missing path in a nested documentation file fails', () => inFixture({ 'DOCUMENTATION.md': '# Reference\n\nSee `scripts/does-not-exist.mjs`.\n', 'scripts/existing.mjs': '' }, (root) => assert.ok(codes(checkRepositoryMarkdownLinks(root)).includes('missing-repo-path'))));
test('a cross-file heading and a source runbook citation must exist', () => inFixture({ 'docs/runbook.md': '# Runbook\n\n## Existing step\n', 'docs/guide.md': '[Missing step](./runbook.md#missing-step)\n', 'src/check.ts': 'export const check = { runbook: "docs/runbook.md#missing-step" };\n// docs/runbooks/runbook.md §9\n', 'docs/runbooks/runbook.md': '# Runbook\n\n## 1. Existing step\n' }, (root) => assert.equal(checkRepositoryMarkdownLinks(root).violations.filter((item) => item.detail.includes('missing heading')).length, 3)));
test('deployment safety prose is pinned against exact negative mutations', () => {
  const files = { 'docs/DEPLOYMENT.md': 'Every deployed environment, including Vercel Preview, refuses to start without signing material.\nPublic fallbacks are limited to local development/test or `VERCEL_ENV=development` unless `NEXT_PUBLIC_APP_ENV=production`.\nProduction requires a valid `SECRETS_ENCRYPTION_KEY`.\nRun `npx prisma migrate deploy` directly only against nonproduction databases; Production uses the reviewed `production-migrate` workflow.\nRead `DEMO_DATABASE_HOST_MARKER` from the demo install\'s `neon.production.endpointFingerprint` in committed `config/install-database-map.json`.', 'GETTING_STARTED.md': '`scripts/build.mjs` applies pending committed migrations during eligible nonproduction Vercel builds. Install-map production databases are not migrated during Vercel builds; use the reviewed production migration workflow. A missing migration file alone does not fail that protected production build.\n', 'DOCUMENTATION.md': 'Event workspaces allow global admins, opted-in demo visitors, and active event members.\nThe current `MondayAdapter` in `src/lib/crm/adapter.ts` makes env-gated push calls to the Monday.com GraphQL API.\nHistorical per-event configuration: `mondayBoardId` and `mondayApiKey` are not current `Event` fields.\nThis subdomain rewrite is a historical example, not current `next.config.ts` configuration.\n', 'src/lib/crm/adapter.ts': 'export class MondayAdapter {}\n', 'docs/runbooks/demo-refresh.md': 'Read `DEMO_DATABASE_HOST_MARKER` from the demo install\'s `neon.production.endpointFingerprint` in committed `config/install-database-map.json`.\n', 'scripts/seed-ai-space-jam.ts': 'Read DEMO_DATABASE_HOST_MARKER from the demo install\'s neon.production.endpointFingerprint in committed config/install-database-map.json.\n' };
  const mutations = [
    ['docs/DEPLOYMENT.md', 'including Vercel Preview', 'missing-deployment-runtime-contract'], ['docs/DEPLOYMENT.md', 'Production requires a valid `SECRETS_ENCRYPTION_KEY`.', 'missing-deployment-runtime-contract'], ['docs/DEPLOYMENT.md', 'directly only against nonproduction databases', 'missing-deployment-migration-boundary'], ['GETTING_STARTED.md', 'eligible nonproduction Vercel builds', 'missing-build-migration-refusal'], ['GETTING_STARTED.md', 'not migrated during Vercel builds', 'missing-build-migration-refusal'], ['GETTING_STARTED.md', 'missing migration file alone does not fail', 'missing-build-migration-refusal'], ['docs/DEPLOYMENT.md', 'committed `config/install-database-map.json`', 'inconsistent-demo-marker-source'], ['docs/runbooks/demo-refresh.md', 'committed `config/install-database-map.json`', 'inconsistent-demo-marker-source'], ['scripts/seed-ai-space-jam.ts', 'committed config/install-database-map.json', 'inconsistent-demo-marker-source'], ['DOCUMENTATION.md', 'global admins, opted-in demo visitors, and active event members', 'inaccurate-organizer-access'], ['DOCUMENTATION.md', 'current `MondayAdapter`', 'inaccurate-monday-documentation'], ['DOCUMENTATION.md', '`mondayBoardId` and `mondayApiKey` are not current `Event` fields', 'inaccurate-monday-documentation'],
  ];
  inFixture(files, (root) => assert.equal(codes(checkOperationalDocContracts(root)).includes('inconsistent-demo-marker-source'), false));
  for (const [file, phrase, code] of mutations) inFixture({ ...files, [file]: files[file].replace(phrase, '') }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes(code), `${file}: ${phrase}`));
  inFixture({ ...files, 'docs/DEPLOYMENT.md': `${files['docs/DEPLOYMENT.md']}\noperator-supplied private install map\n` }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('inconsistent-demo-marker-source')));
  for (const falseClaim of ['`scripts/build.mjs` applies it with `migrate deploy` in every deployed environment', 'a schema change without a committed migration file fails the protected production build']) inFixture({ ...files, 'GETTING_STARTED.md': `${files['GETTING_STARTED.md']}\n${falseClaim}\n` }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('inaccurate-build-migration-policy'), falseClaim));
  for (const stale of ['Monday.com credentials (`mondayBoardId`, `mondayApiKey`) are stored per-event', 'Configured in `next.config.ts`:\n\n```javascript\nasync rewrites()']) inFixture({ ...files, 'DOCUMENTATION.md': `${files['DOCUMENTATION.md']}\n${stale}\n` }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('inaccurate-historical-documentation'), stale));
});
test('migration operator docs pin the protected-production policy', () => { const policy = 'Install-map and canonical production databases are never migrated during Vercel builds. Eligible nonproduction builds apply pending committed migrations only when the target host is not protected. Missing pending migration alone is logged and does not fail a protected production build. Non-additive drift and destructive SQL still fail. A Preview or Development build pointed at a protected host refuses. Production apply runs through the reviewed `production-migrate` workflow.', files = Object.fromEntries(['docs/README.md', 'AGENTS.md', 'DOCUMENTATION.md', 'docs/runbooks/query-indexes.md', 'docs/release-architecture/staged-promotion-pipeline.md'].map((file) => [file, policy])); inFixture(files, (root) => assert.equal(codes(checkOperationalDocContracts(root)).includes('inaccurate-build-migration-policy'), false)); inFixture(Object.fromEntries(Object.keys(files).map((file) => [file, 'Vercel builds never migrate canonical or install-map production databases. Nonproduction builds apply only to unprotected hosts. Missing pending migrations do not cause build failure. Non-additive drift and destructive SQL still fail. Preview or Development refuses a protected host. Use production-migrate for production apply.'])), (root) => assert.equal(codes(checkOperationalDocContracts(root)).includes('missing-build-migration-refusal'), false)); for (const [file, claim] of [['docs/README.md', 'Production applies migrations through `scripts/build.mjs`.'], ['AGENTS.md', 'Deployed environments apply the committed history with `prisma migrate deploy` in `scripts/build.mjs`.'], ['DOCUMENTATION.md', 'Run `npx prisma migrate deploy` during the build step (or use a build command override).'], ['docs/runbooks/query-indexes.md', 'The protected production build fails solely because the database differs from `schema.prisma`.'], ['docs/release-architecture/staged-promotion-pipeline.md', 'Production schema apply runs in `scripts/build.mjs`.']]) inFixture({ ...files, [file]: `${files[file]}\n${claim}\n` }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('inaccurate-build-migration-policy'), `${file}: ${claim}`)); });
test('DOCUMENTATION does not present removed cron endpoints as current routes', () => {
  for (const route of ['/api/comms/schedule', '/api/reports/daily', '/api/comms/ticklers']) inFixture({ 'DOCUMENTATION.md': `## Current cron endpoint\n\nUse \`${route}\` with CRON_SECRET.\n` }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('inaccurate-current-route'), route));
  inFixture({ 'DOCUMENTATION.md': 'The removed `/api/comms/schedule` route stays unavailable.\n' }, (root) => assert.equal(codes(checkOperationalDocContracts(root)).includes('inaccurate-current-route'), false));
  for (const claim of ['These routes are removed\nUse `/api/comms/schedule` daily', 'These routes are removed.\nUse `/api/comms/schedule` daily.', '<!-- removed -->\nUse `/api/comms/schedule` with CRON_SECRET.', 'Configure Vercel cron to hit the removed /api/comms/schedule with CRON_SECRET.', 'Configure Vercel cron to hit\nthe removed /api/comms/schedule with CRON_SECRET.', 'Use\nthe removed /api/comms/schedule daily.', '```\nUse `/api/comms/schedule` daily\n```', '- Use `/api/comms/schedule` daily', '> Use `/api/comms/schedule` daily']) inFixture({ 'DOCUMENTATION.md': `${claim}\n` }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('inaccurate-current-route'), claim));
});
test('migration claim matching stays within one rendered sentence', () => { const policy = 'Install-map and canonical production databases are never migrated during Vercel builds. Eligible nonproduction builds apply pending committed migrations only when the target host is not protected. Missing pending migration alone is logged and does not fail a protected production build. Non-additive drift and destructive SQL still fail. A Preview or Development build pointed at a protected host refuses. Production apply runs through the reviewed `production-migrate` workflow.', files = { 'docs/README.md': `${policy}\nA protected production build fails on non-additive drift. Missing pending migration alone is logged and does not fail.\n`, 'AGENTS.md': policy, 'DOCUMENTATION.md': policy, 'docs/runbooks/query-indexes.md': policy, 'docs/release-architecture/staged-promotion-pipeline.md': policy }; inFixture(files, (root) => assert.equal(codes(checkOperationalDocContracts(root)).includes('inaccurate-build-migration-policy'), false)); inFixture({ ...files, 'docs/README.md': `${policy}\nProduction applies\n\nmigrations through \`scripts/build.mjs\`.\n` }, (root) => assert.equal(codes(checkOperationalDocContracts(root)).includes('inaccurate-build-migration-policy'), false)); for (const claim of ['Production applies migrations through\n`scripts/build.mjs`.', 'Production applies\nmigrations through `scripts/build.mjs`.', 'The protected production build\nfails solely because the database differs from `schema.prisma`.', 'Run `npx prisma migrate deploy`\nduring the build step.', '`scripts/build.mjs` applies it with `migrate deploy` in\nevery deployed environment', '```\nProduction applies migrations through `scripts/build.mjs`.\n```', '- Production applies migrations through `scripts/build.mjs`.', '> Production applies migrations through `scripts/build.mjs`.']) inFixture({ ...files, 'docs/README.md': `${policy}\n${claim}\n` }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('inaccurate-build-migration-policy'), claim)); for (const file of ['GETTING_STARTED.md', 'docs/README.md']) for (const claim of ['The production build applies migrations through scripts/build.mjs.', 'scripts/build.mjs applies pending migrations in every deployed environment.', 'During the build step, run npx prisma migrate deploy.']) inFixture({ ...files, [file]: `${files[file] ?? ''}\n${claim}\n` }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('inaccurate-build-migration-policy'), `${file}: ${claim}`)); });
test('Vercel cron documentation follows configured authenticated routes', () => { const fact = 'Vercel Cron invokes `/api/meetup/sync` and `/api/meetup/recordings-sync` with CRON_SECRET; Inngest handles the remaining scheduled work.', docs = `### Authentication Flow\n${fact}\n### Vercel Deployment Steps\n${fact}\n### Security Model Summary\n${fact}\n---\nThe removed \`/api/comms/schedule\`, \`/api/reports/daily\`, and \`/api/comms/ticklers\` routes stay unavailable.`, files = { 'DOCUMENTATION.md': docs, 'GETTING_STARTED.md': docs, 'docs/README.md': docs, 'vercel.json': JSON.stringify({ crons: [{ path: '/api/meetup/sync' }, { path: '/api/meetup/recordings-sync' }] }), 'src/app/api/meetup/sync/route.ts': 'verifyCronSecret(auth, process.env.CRON_SECRET)', 'src/app/api/meetup/recordings-sync/route.ts': 'verifyCronSecret(auth, process.env.CRON_SECRET)' }; inFixture(files, (root) => assert.equal(codes(checkOperationalDocContracts(root)).includes('inaccurate-vercel-cron-documentation'), false)); inFixture({ ...files, 'vercel.json': JSON.stringify({ crons: [{ path: '/api/meetup/new-sync' }] }) }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('inaccurate-vercel-cron-documentation'))); for (const file of ['DOCUMENTATION.md', 'GETTING_STARTED.md', 'docs/README.md']) inFixture({ ...files, [file]: `${files[file]}\nScheduled work runs through Inngest, not Vercel cron; vercel.json has no crons key.\n` }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('inaccurate-vercel-cron-documentation'), file)); for (const falseClaim of ['Inngest owns scheduled job invocation.', 'Scheduled work -- Inngest invokes registered functions through the Inngest route.', 'Configure Inngest for scheduled and background work.']) inFixture({ ...files, 'DOCUMENTATION.md': `${docs}\n${falseClaim}\n` }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('inaccurate-vercel-cron-documentation'), falseClaim)); });
test('ATA promotion requires operator-controlled bootstrap and rejects demo seeding', () => { inFixture({ 'docs/runbooks/ata-upgrade.md': 'IMAGE_REMOTE_HOSTS' }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('incomplete-ata-promotion-prerequisites'))); const guidance = 'Use an operator-reviewed, install-specific bootstrap with tenant values from the private operator inventory. Do not run demo seed commands. Configure IMAGE_REMOTE_HOSTS.', files = { 'DOCUMENTATION.md': '# Contract\n', 'docs/runbooks/ata-upgrade.md': guidance, 'scripts/bootstrap.ts': "{ key: 'IMAGE_REMOTE_HOSTS' }" }; inFixture(files, (root) => assert.equal(codes(checkOperationalDocContracts(root)).includes('incomplete-ata-promotion-prerequisites'), false)); for (const field of ['operator-reviewed, install-specific bootstrap', 'private operator inventory', 'Do not run demo seed commands', 'IMAGE_REMOTE_HOSTS']) inFixture({ ...files, 'docs/runbooks/ata-upgrade.md': guidance.replace(field, '') }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('incomplete-ata-promotion-prerequisites'), field)); inFixture({ ...files, 'docs/runbooks/ata-upgrade.md': `${guidance}\nnpm run seed:org -- --apply` }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('incomplete-ata-promotion-prerequisites'), 'demo seed mutation')); });
test('ATA section 3 pins the branch-attached link-then-deploy contract', () => { const required = ['set -eu', 'git worktree add <worktree-path> <git-branch>', 'cd <worktree-path>', 'test "$(git rev-parse HEAD)" = "$(git rev-parse <target-sha>)"', 'expected_host="$(node scripts/resolve-deployment-database-url.mjs --project <vercel-project> --branch <git-branch> --target preview --host-only)"', 'test -n "$expected_host"', 'vercel link --yes --project <vercel-project> --scope <team-scope>', 'deployment_url="$(vercel deploy --yes --scope <team-scope>)"', 'actual_host="$(node scripts/resolve-deployment-database-url.mjs "$deployment_url" --host-only)"', 'test -n "$actual_host"', 'test "$actual_host" = "$expected_host"']; const valid = `## 3. Rehearsal cleanup and CLI fallback\n${required.join('\n')}\n`; inFixture({ 'docs/runbooks/ata-upgrade.md': valid }, (root) => assert.equal(codes(checkOperationalDocContracts(root)).includes('incomplete-ata-fallback-procedure'), false)); for (const phrase of required) inFixture({ 'docs/runbooks/ata-upgrade.md': valid.replace(phrase, '') }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('incomplete-ata-fallback-procedure'), phrase)); for (const unsafe of ['vercel deploy --yes -p', 'vercel deploy --public', 'vercel deploy --project example']) inFixture({ 'docs/runbooks/ata-upgrade.md': `${valid}\n${unsafe}\n` }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('unsafe-vercel-deploy-argv'), unsafe)); inFixture({ 'docs/runbooks/ata-upgrade.md': `${valid}\nnode scripts/resolve-deployment-database-url.mjs --target production --allow-protected\n` }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('incomplete-ata-fallback-procedure'))); for (const falseClaim of ['deploy `-p` means `--public`', '`vercel deploy` does not accept `--project`', 'deploy lacks `--project`']) inFixture({ 'docs/runbooks/ata-upgrade.md': `${valid}\n${falseClaim}\n` }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('inaccurate-vercel-cli-claim'), falseClaim)); });
test('ATA CLI fallback matches the Vercel guard and rehearsal implementation', () => { const runbook = readFileSync(join(REPO_ROOT, 'docs/runbooks/ata-upgrade.md'), 'utf8'), guard = readFileSync(join(REPO_ROOT, 'scripts/vercel-auto-create-guard.mjs'), 'utf8'), rehearsal = readFileSync(join(REPO_ROOT, 'scripts/rehearse-install-upgrade.mjs'), 'utf8'); assert.match(guard, /Deploy argv must omit `-p`, `--public`, and `--project`/); assert.match(rehearsal, /"link",[\s\S]{0,160}install\.vercelProject[\s\S]{0,500}\["deploy", "--yes", "--scope", opts\.scope\]/); assert.match(runbook, /vercel link --yes --project <vercel-project>[\s\S]{0,240}vercel deploy --yes --scope <team-scope>/); assert.doesNotMatch(runbook, /deploy `-p` means|deploy` does not accept `--project`|deploy lacks `--project`/i); });
test('ATA host acceptance fails closed on resolver errors', () => { const root = mkdtempSync(join(tmpdir(), 'ata-fallback-')), bin = join(root, 'bin'), worktree = join(root, 'worktree'), trace = join(root, 'trace'); mkdirSync(bin); const shim = (name, body) => { const file = join(bin, name); writeFileSync(file, `#!/bin/sh\n${body}\n`); chmodSync(file, 0o755); }; shim('node', 'echo "node $*" >> "$TRACE"\ncase "$*" in *deployment.invalid*) printf %s "$ACTUAL_OUTPUT"; exit "$ACTUAL_STATUS";; *--branch*) printf %s "$EXPECTED_OUTPUT"; exit "$EXPECTED_STATUS";; esac'); shim('vercel', 'echo "vercel $*" >> "$TRACE"\nif [ "$1" = deploy ]; then printf %s https://deployment.invalid; fi'); shim('git', 'echo "git $*" >> "$TRACE"\nif [ "$1" = worktree ]; then mkdir -p "$3"; else printf %s target; fi'); const runbook = readFileSync(join(REPO_ROOT, 'docs/runbooks/ata-upgrade.md'), 'utf8'), section = runbook.match(/^## 3\.[\s\S]*?(?=^## 4\.)/m)?.[0] ?? '', script = section.match(/```bash\n([\s\S]*?)\n```/)?.[1].replaceAll('<vercel-project>', 'project').replaceAll('<git-branch>', 'branch').replaceAll('<worktree-path>', worktree).replaceAll('<target-sha>', 'target').replaceAll('<team-scope>', 'team'); assert.ok(script); const run = (extra = {}) => execFileSync('bash', ['-c', script], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TRACE: trace, EXPECTED_OUTPUT: 'same.example', EXPECTED_STATUS: '0', ACTUAL_OUTPUT: 'same.example', ACTUAL_STATUS: '0', ...extra } }); try { assert.doesNotThrow(() => run()); assert.deepEqual(readFileSync(trace, 'utf8').trim().split('\n').map((line) => line.split(' ')[0]), ['git', 'git', 'git', 'node', 'vercel', 'vercel', 'node']); writeFileSync(trace, ''); assert.throws(() => run({ EXPECTED_OUTPUT: '', EXPECTED_STATUS: '1' })); assert.deepEqual(readFileSync(trace, 'utf8').trim().split('\n').map((line) => line.split(' ')[0]), ['git', 'git', 'git', 'node']); } finally { cleanup(root); } });
test('documented public route facts require matching pages', () => inFixture({ 'DOCUMENTATION.md': '## 5. Public Pages\n| Page | Path | Description |\n|---|---|---|\n| Missing | `/events/[eventSlug]/missing` | absent |\n\n## 6. Next\n' }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('inaccurate-public-route'))));
test('a relative link with an anchor still requires the file', () => {
  const readme = `# Hi\n\n[Gone](./no-such-file.md#section)\n\n${QUICK}`;
  const root = writeFixture({ 'README.md': readme });
  try {
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('broken-relative-link'));
  } finally {
    cleanup(root);
  }
});

test('a reference-style link to a missing file fails', () => {
  const readme = `# Hi\n\nSee [gone][missing].\n\n[missing]: ./no-such-file.md\n\n${QUICK}`;
  const root = writeFixture({ 'README.md': readme });
  try {
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('broken-relative-link'));
  } finally {
    cleanup(root);
  }
});

test('an autolink and an HTML href to a missing file fail', () => {
  const readme = `# Hi\n\n<./no-such-file.md>\n<a href="./also-missing.md">x</a>\n\n${QUICK}`;
  const root = writeFixture({ 'README.md': readme });
  try {
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    const hits = result.violations.filter((item) => item.code === 'broken-relative-link');
    assert.ok(hits.length >= 2, JSON.stringify(result.violations));
  } finally {
    cleanup(root);
  }
});

test('an empty link target fails', () => {
  const readme = `# Hi\n\n[Empty]()\n\n${QUICK}`;
  const root = writeFixture({ 'README.md': readme });
  try {
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('broken-relative-link'));
  } finally {
    cleanup(root);
  }
});

test('https, mailto, and site-absolute links are not repository files', () => {
  const readme =
    '# Hi\n\n[Web](https://example.com/missing.md)\n' +
    '[Mail](mailto:dev@example.com)\n' +
    '[Site](/organizer)\n\n' +
    QUICK;
  const root = writeFixture({ 'README.md': readme });
  try {
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, true, JSON.stringify(result.violations));
  } finally {
    cleanup(root);
  }
});

test('a broken link inside a fence is not a link; the same link outside is', () => {
  const fenced = `# Hi\n\n\`\`\`md\n[Gone](./no-such-file.md)\n\`\`\`\n\n${QUICK}`;
  const live = `# Hi\n\n[Gone](./no-such-file.md)\n\n${QUICK}`;
  const fencedRoot = writeFixture({ 'README.md': fenced });
  const liveRoot = writeFixture({ 'README.md': live });
  try {
    const fencedResult = checkFrontDoorDocs(fencedRoot);
    assert.equal(fencedResult.ok, true, JSON.stringify(fencedResult.violations));
    const liveResult = checkFrontDoorDocs(liveRoot);
    assert.equal(liveResult.ok, false);
    assert.ok(codes(liveResult).includes('broken-relative-link'));
  } finally {
    cleanup(fencedRoot);
    cleanup(liveRoot);
  }
});

test('fence closers require the same marker, sufficient length, and whitespace-only suffix', () => {
  const hidden = '[Gone](./no-such-file.md)\n## Hidden\n`docs/no-such.md`';
  for (const close of ['```', '~~~', '~~~~literal']) inFixture({ 'docs/fences.md': `~~~~md\n${close}\n${hidden}\n~~~~\n[Hidden](#hidden)\n` }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'], close));
  inFixture({ 'docs/fences.md': '~~~~md\n~~~~literal\n' }, (root) => assert.ok(codes(checkRepositoryMarkdownLinks(root)).includes('unclosed-fence')));
  inFixture({ 'docs/crlf.md': '~~~text\r\nexample\r\n~~~\r\n[Missing](./missing.md)\r\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link']));
  inFixture({ 'docs/pseudo.md': '```js `not-a-fence\n[Missing](./missing.md)\n```\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['unclosed-fence', 'broken-relative-link']));
  inFixture({ 'docs/quoted.md': '>```\n[Live](./missing.md)\n```\n' }, (root) => assert.ok(codes(checkRepositoryMarkdownLinks(root)).includes('broken-relative-link')));
  inFixture({ 'docs/quoted.md': '>```\n>[Sample](./ignored.md)\n>```\n[Live](./missing.md)\n' }, (root) => assert.equal(codes(checkRepositoryMarkdownLinks(root)).filter((code) => code === 'broken-relative-link').length, 1));
});
test('an indented fenced example is not parsed as a link', () => inFixture({ 'README.md': `    \`\`\`md\n    [Example](./no-such-file.md)\n    \`\`\`\n${QUICK}`, 'docs/tabbed.md': '\t```md\n\t[Example](./no-such-file.md)\n\t```\n' }, (root) => { const result = checkRepositoryMarkdownLinks(root); assert.equal(result.ok, true, JSON.stringify(result.violations)); }));
test('four-space code cannot open a fence that masks following prose', () => inFixture({ 'docs/indent.md': '    ~~~md\n    [Example](./no-such.md)\n[Live](./no-such.md)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'])));
test('four-space paragraph continuations remain scanned', () => inFixture({ 'docs/paragraph.md': 'Paragraph text\n    [Missing](./missing.md)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'])));
test('blank-line-separated top-level indented code remains unscanned', () => inFixture({ 'docs/code.md': 'Paragraph text\n\n    [Example](./missing.md)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), [])));
test('four-space nested-list links remain scanned', () => inFixture({ 'docs/list.md': '- Parent\n    - [Missing](./missing.md)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'])));
test('tab-indented nested-list repo paths remain scanned', () => inFixture({ 'DOCUMENTATION.md': '- Parent\n\t- See `scripts/missing.mjs`.\n', 'scripts/existing.mjs': '' }, (root) => assert.ok(codes(checkRepositoryMarkdownLinks(root)).includes('missing-repo-path'))));
test('four-space list continuation links remain scanned', () => inFixture({ 'docs/list.md': '- Parent\n\n    [Missing](./missing.md)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'])));
test('lazy list continuations remain prose but list-relative code stays excluded', () => inFixture({ 'docs/list.md': '- Parent\nlazy continuation\n\n    [Missing](./missing.md)\n\n      [Code](./ignored.md)\n1. Ordered\nlazy ordered continuation\n\n   [Also missing](./also-missing.md)\n', 'DOCUMENTATION.md': '- Parent\nlazy continuation\n\n    `scripts/missing.mjs`\n\n      `scripts/ignored.mjs`\n', 'scripts/existing.mjs': '' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)).filter((code) => code === 'broken-relative-link' || code === 'missing-repo-path'), ['missing-repo-path', 'broken-relative-link', 'broken-relative-link'])));
test('nested-list links after two blank lines remain scanned', () => inFixture({ 'docs/list.md': '- Parent\n\n\n    - [Missing](./missing.md)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'])));
test('list-relative indented code remains unscanned', () => inFixture({ 'docs/list.md': '- Parent\n\n      [Example](./missing.md)\n', 'DOCUMENTATION.md': '- Parent\n\n      `scripts/missing.mjs`\n', 'scripts/existing.mjs': '' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)).filter((code) => code === 'broken-relative-link' || code === 'missing-repo-path'), [])));
test('nested list fences are measured relative to list content', () => inFixture({ 'docs/list.md': '-   Parent\n\n    ```md\n    [Example](./ignored.md)\n    ```\n\n    [Missing](./missing.md)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)).filter((code) => code === 'broken-relative-link'), ['broken-relative-link'])));
test('top-level fences directly after lists share link path and balance state', () => inFixture({ 'DOCUMENTATION.md': '1. Run:\n```md\n[Ignored](./missing.md)\n`scripts/missing.mjs`\n```\n```yaml\n- name: x\n```\n```md\n[Also ignored](./also-missing.md)\n```\n', 'scripts/existing.mjs': '' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)).filter((code) => ['broken-relative-link', 'missing-repo-path', 'unclosed-fence'].includes(code)), [])));
test('list-relative fences hide backticks and headings in every Markdown pass', () => inFixture({ 'DOCUMENTATION.md': '-   Parent\n\n    ```md\n    ## Not a heading\n    `scripts/missing.mjs`\n    ```\n\n    [No heading](#not-a-heading)\n', 'scripts/existing.mjs': '' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)).filter((code) => ['missing-repo-path', 'broken-relative-link'].includes(code)), ['broken-relative-link'])));

test('the repository pass leaves front-door files to the richer front-door pass', () => inFixture({ 'README.md': `# Hi\n\n${QUICK}\n\`\`\`md\n` }, (root) => { assert.equal(codes(checkFrontDoorDocs(root)).filter((code) => code === 'unclosed-fence').length, 1); assert.equal(checkRepositoryMarkdownLinks(root).violations.some((item) => item.file === 'README.md'), false); }));

test('an unreadable nested Markdown file is a finding instead of an exception', () => inFixture({ 'docs/unreadable.md': '# Unreadable\n' }, (root) => { const result = checkRepositoryMarkdownLinks(root, { readFile: (path, encoding) => { if (String(path).endsWith('unreadable.md')) throw Object.assign(new Error('denied'), { code: 'EACCES' }); return readFileSync(path, encoding); } }); assert.ok(result.violations.some((item) => item.code === 'missing-doc' && item.file === 'docs/unreadable.md')); }));
test('an injected read failure and dangling contract input are deterministic findings', () => inFixture({ 'docs/unreadable.md': '# Unreadable\n', 'DOCUMENTATION.md': '# Contract\n', 'docs/DEPLOYMENT.md': null }, (root) => { const readFile = (path, encoding) => { if (String(path).endsWith('unreadable.md')) throw Object.assign(new Error('denied'), { code: 'EACCES' }); return readFileSync(path, encoding); }, links = checkRepositoryMarkdownLinks(root, { readFile }), contracts = checkOperationalDocContracts(root, { readFile }); assert.ok(links.violations.some((item) => item.code === 'missing-doc' && item.file === 'docs/unreadable.md')); assert.ok(contracts.violations.some((item) => item.code === 'missing-doc' && item.file === 'docs/DEPLOYMENT.md')); }));
test('unreadable linked Markdown and malformed source anchors are findings, not crashes', () => inFixture({ 'README.md': `# Hi\n\n[Unreadable](docs/target.md#heading)\n\n${QUICK}`, 'docs/target.md/placeholder': '', 'docs/runbook.md': '# Runbook\n', 'src/check.ts': 'export const check = { runbook: "docs/runbook.md#100%" };\n' }, (root) => { const front = checkFrontDoorDocs(root); assert.ok(front.violations.some((item) => item.code === 'missing-doc' && item.file === 'docs/target.md')); const repository = checkRepositoryMarkdownLinks(root); assert.ok(repository.violations.some((item) => item.code === 'missing-doc-section' && item.file === 'src/check.ts')); }));
test('Markdown targets are read and parsed once when repeatedly cited', () => inFixture({ 'docs/target.md': '# Target\n', 'docs/guide.md': '[One](./target.md#target)\n[Two](./target.md#target)\n', 'src/check.ts': 'export const one = { runbook: "docs/target.md#target" };\nexport const two = { runbook: "docs/target.md#target" };\n' }, (root) => { const reads = new Map(); const result = checkRepositoryMarkdownLinks(root, { readFile: (path, encoding) => { const key = String(path); reads.set(key, (reads.get(key) ?? 0) + 1); return readFileSync(path, encoding); } }); assert.equal(result.ok, true, JSON.stringify(result.violations)); assert.equal(reads.get(join(root, 'docs/target.md')), 1); }));

test('an unclosed fence fails instead of hiding a broken link', () => {
  const hidden = `# Hi\n\n${QUICK}\n\`\`\`md\n[Gone](./no-such-file.md)\n`;
  const root = writeFixture({ 'README.md': hidden });
  try {
    const raw = readFileSync(join(root, 'README.md'), 'utf8');
    assert.equal(raw, hidden);
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('unclosed-fence'));
    assert.equal(codes(result).includes('broken-relative-link'), false);
  } finally {
    cleanup(root);
  }
});

test('a same-file heading anchor must exist', () => {
  const good = `# Hi\n\n## Install\n\n[Install](#install)\n\n${QUICK}`;
  const bad = `# Hi\n\n[Missing](#not-a-heading)\n\n${QUICK}`;
  const goodRoot = writeFixture({ 'README.md': good });
  const badRoot = writeFixture({ 'README.md': bad });
  try {
    assert.equal(checkFrontDoorDocs(goodRoot).ok, true);
    const badResult = checkFrontDoorDocs(badRoot);
    assert.equal(badResult.ok, false);
    assert.ok(codes(badResult).includes('broken-relative-link'));
  } finally {
    cleanup(goodRoot);
    cleanup(badRoot);
  }
});

test('same-file anchors case-fold and decode fragments without slugifying them', () => inFixture({ 'docs/anchors.md': '## Install!\n[Case](#Install)\n[Decoded](#Install%21)\n[Missing](#Install-later)\n' }, (root) => {
  const violations = checkRepositoryMarkdownLinks(root).violations.filter(({ file }) => file === 'docs/anchors.md');
  assert.deepEqual(violations.map(({ detail }) => detail), ['missing heading #Install!', 'missing heading #Install-later']);
}));

test('repository Markdown inventory covers root, plugins, and agent skills', () => {
  const areas = ['FEATURES.md', 'plugins/example/README.md', '.agents/skills/example/SKILL.md'];
  inFixture(Object.fromEntries(areas.map((file) => [file, '## Present\n[Valid](#present)\n[Missing](#missing)\n'])), (root) => {
    const findings = checkRepositoryMarkdownLinks(root).violations.filter(({ detail }) => detail === 'missing heading #missing');
    assert.deepEqual(findings.map(({ file }) => file).sort(), [...areas].sort());
  });
  inFixture(Object.fromEntries(areas.map((file) => [file, '## Present\n[Valid](#present)\n'])), (root) => assert.deepEqual(checkRepositoryMarkdownLinks(root).violations, []));
});

test('ATX and Setext fragments require paragraph heading text', () => inFixture({ 'docs/headings.md': '   ## Real heading\nSetup\n=====\n- missing\n---\n[Real](#real-heading)\n[Setup](#setup)\n[Missing](#missing)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'])));
test('GitHub fragments preserve repeated hyphens and underscores', () => inFixture({ 'docs/headings.md': '## A--B_C\n[Valid](#a--b_c)\n[Collapsed](#a-bc)\n[Encoded](#a%2D%2Db_c)\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'])));
test('reference definitions allow three spaces and open-list indentation', () => inFixture({ 'docs/refs.md': '[zero]: ./missing-zero.md\n   [three]: ./missing-three.md\n- item\n\n  [list]: ./missing-list.md\n' }, (root) => assert.equal(codes(checkRepositoryMarkdownLinks(root)).filter((code) => code === 'broken-relative-link').length, 3)));
test('reference definitions in block quotes and with continued destinations are scanned', () => { for (const source of ['   [guide]:\n      ./missing.md\n', '[guide]:\n       ./missing.md\n', '[guide]:\n        ./missing.md\n', '[guide]:\n\t\t./missing.md\n', '>    [guide]:\n>       ./missing.md\n', '- item\n\n     [guide]:\n           ./missing.md\n', '> - item\n>\n>     [guide]: ./missing.md\n', '> - item\n>\n>      [guide]:\n>         ./missing.md\n', '- item\n\n    > [guide]: ./missing.md\n', '- item\n\n    > [guide]:\n    >     ./missing.md\n']) inFixture({ 'docs/continued-ref.md': source }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'], JSON.stringify(source))); inFixture({ 'docs/blockquote-ref.md': '> [guide]: ./missing.md\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'])); inFixture({ 'docs/continued-ref.md': '[guide]:\n./missing.md\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), ['broken-relative-link'])); });
test('a blank-line-separated four-space reference definition remains indented code', () => inFixture({ 'docs/code-ref.md': '[guide]:\n\n    ./missing.md\n' }, (root) => assert.deepEqual(codes(checkRepositoryMarkdownLinks(root)), [])));

test('a link whose case does not match the filename fails', () => {
  const readme = `# Hi\n\n[License](license)\n\n${QUICK}`;
  const root = writeFixture({ 'README.md': readme });
  try {
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('broken-relative-link'));
  } finally {
    cleanup(root);
  }
});

test('a relative link that leaves the repository fails even when the file exists', () => {
  const readme = `# Hi\n\n[Secret](../secret.md)\n\n${QUICK}`;
  const root = writeFixture({ 'README.md': readme });
  const outside = join(dirname(root), 'secret.md');
  writeFileSync(outside, 'secret\n');
  try {
    assert.equal(readFileSync(outside, 'utf8').includes('secret'), true);
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('path-escapes-repo'), JSON.stringify(result.violations));
  } finally {
    cleanup(root);
    rmSync(outside, { force: true });
  }
});

test('a symlink inside the repo that points outside fails', () => {
  const root = writeFixture();
  const outsideDir = mkdtempSync(join(tmpdir(), 'front-door-out-'));
  const outside = join(outsideDir, 'secret.md');
  writeFileSync(outside, 'secret\n');
  symlinkSync(outside, join(root, 'leaked.md'));
  writeFileSync(join(root, 'README.md'), `# Hi\n\n[Leak](leaked.md)\n\n${QUICK}`);
  try {
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('path-escapes-repo'), JSON.stringify(result.violations));
  } finally {
    cleanup(root);
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('a backticked missing path fails and a real path passes', () => {
  const bad = `# Architecture\n\nSee \`src/no-such-file.ts\`.\n`;
  const good = `# Architecture\n\nSee \`src/lib/db.ts\`.\n`;
  const badRoot = writeFixture({ 'ARCHITECTURE.md': bad });
  const goodRoot = writeFixture({ 'ARCHITECTURE.md': good });
  try {
    assert.equal(readFileSync(join(badRoot, 'ARCHITECTURE.md'), 'utf8'), bad);
    const badResult = checkFrontDoorDocs(badRoot);
    assert.equal(badResult.ok, false);
    assert.ok(codes(badResult).includes('missing-repo-path'));
    assert.equal(checkFrontDoorDocs(goodRoot).ok, true);
  } finally {
    cleanup(badRoot);
    cleanup(goodRoot);
  }
});

test('a local .env name is not a repo path; a typo of a committed dotfile is', () => {
  const top = new Set(['.env.example', '.github', '.githooks']);
  assert.equal(repoPathFromToken('.env', top), null);
  assert.equal(repoPathFromToken('.env.example', top).kind, 'path');
  const text = '# Architecture\n\nCopy `.env.exampl` to `.env`.\n';
  const root = writeFixture({ 'ARCHITECTURE.md': text });
  try {
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('missing-repo-path'));
  } finally {
    cleanup(root);
  }
});

test('commands, env keys, symbols, and tools/list are not repo paths', () => {
  const text =
    '# Architecture\n\n' +
    'Run `npm run dev` with `DATABASE_URL`.\n' +
    'Call `tools/list` and `page.tsx`.\n';
  const root = writeFixture({ 'ARCHITECTURE.md': text });
  try {
    const top = new Set(['src', 'README.md']);
    assert.equal(repoPathFromToken('npm run dev', top), null);
    assert.equal(repoPathFromToken('DATABASE_URL', top), null);
    assert.equal(repoPathFromToken('tools/list', top), null);
    assert.equal(repoPathFromToken('page.tsx', top), null);
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, true, JSON.stringify(result.violations));
  } finally {
    cleanup(root);
  }
});

test('an @/ import resolves under src, and a missing alias fails', () => {
  const good = '# Architecture\n\nImport `@/lib/db`.\n';
  const bad = '# Architecture\n\nImport `@/lib/missing`.\n';
  const goodRoot = writeFixture({ 'ARCHITECTURE.md': good });
  const badRoot = writeFixture({ 'ARCHITECTURE.md': bad });
  try {
    assert.equal(checkFrontDoorDocs(goodRoot).ok, true);
    const badResult = checkFrontDoorDocs(badRoot);
    assert.equal(badResult.ok, false);
    assert.ok(codes(badResult).includes('missing-repo-path'));
  } finally {
    cleanup(goodRoot);
    cleanup(badRoot);
  }
});

test('a backticked glob fails when it matches nothing and passes when it matches', () => {
  const bad = '# Architecture\n\n`scripts/no-such-*.mjs`\n';
  const goodRoot = writeFixture({
    'ARCHITECTURE.md': '# Architecture\n\n`scripts/*.mjs`\n',
    'scripts/check-front-door-docs.mjs': '// marker\n',
  });
  const badRoot = writeFixture({ 'ARCHITECTURE.md': bad });
  try {
    assert.equal(checkFrontDoorDocs(goodRoot).ok, true, 'expected a matching glob to pass');
    const badResult = checkFrontDoorDocs(badRoot);
    assert.equal(badResult.ok, false);
    assert.ok(codes(badResult).includes('missing-repo-path'));
  } finally {
    cleanup(goodRoot);
    cleanup(badRoot);
  }
});

test('npm run rejects an unknown key and accepts a real one, including quotes', () => {
  const bad = `# Hi\n\n\`npm run not-a-script\`\n\n${QUICK}`;
  const quoted = `# Hi\n\nRun \`npm run "typecheck:ci"\`.\n\n${QUICK}`;
  const badRoot = writeFixture({ 'README.md': bad });
  const quotedRoot = writeFixture({ 'README.md': quoted });
  try {
    const badResult = checkFrontDoorDocs(badRoot);
    assert.equal(badResult.ok, false);
    assert.ok(codes(badResult).includes('unknown-npm-script'));
    assert.equal(
      badResult.violations.some((item) => item.detail.includes('not-a-script')),
      true
    );
    assert.equal(checkFrontDoorDocs(quotedRoot).ok, true);
  } finally {
    cleanup(badRoot);
    cleanup(quotedRoot);
  }
});

test('npm run with no key on the same line fails', () => {
  const readme = `# Hi\n\nnpm run\n\n${QUICK}`;
  const root = writeFixture({ 'README.md': readme });
  try {
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('malformed-npm-run'));
  } finally {
    cleanup(root);
  }
});

test('two npm run keys on one line are both checked', () => {
  const readme = `# Hi\n\nnpm run dev && npm run not-a-script\n\n${QUICK}`;
  const root = writeFixture({ 'README.md': readme });
  try {
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('unknown-npm-script'));
  } finally {
    cleanup(root);
  }
});

test('README with only npm install has zero quickstart commands', () => {
  const readme = '# Hi\n\n```bash\nnpm install\n```\n';
  assert.equal(countQuickstartCommands(readme), 0);
  const root = writeFixture({ 'README.md': readme });
  try {
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('no-quickstart-command'));
  } finally {
    cleanup(root);
  }
});

test('npm ci alone satisfies the quickstart count', () => {
  const readme = '# Hi\n\n```bash\nnpm ci\n```\n';
  const root = writeFixture({ 'README.md': readme });
  try {
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, true, JSON.stringify(result.violations));
  } finally {
    cleanup(root);
  }
});

test('node scripts/ of a missing file fails even when npm ci is present', () => {
  const readme = `# Hi\n\n\`\`\`bash\nnpm ci\nnode scripts/does-not-exist.mjs\n\`\`\`\n`;
  const root = writeFixture({ 'README.md': readme });
  try {
    assert.equal(countQuickstartCommands(readme) > 0, true);
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('missing-script-file'));
    assert.equal(codes(result).includes('no-quickstart-command'), false);
  } finally {
    cleanup(root);
  }
});

test('node --test scripts glob with zero matches fails', () => {
  const readme = `# Hi\n\nnode --test scripts/*.test.mjs\n\n${QUICK}`;
  const root = writeFixture({ 'README.md': readme });
  try {
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('missing-script-file'));
  } finally {
    cleanup(root);
  }
});

test('cp .env.example .env fails when the template is missing', () => {
  const readme = `# Hi\n\ncp .env.example .env\n\n${QUICK}`;
  const root = writeFixture({ 'README.md': readme, '.env.example': null });
  try {
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('missing-quickstart-source'));
  } finally {
    cleanup(root);
  }
});

test('a missing front-door doc fails instead of passing', () => {
  const root = writeFixture({ 'README.md': null });
  try {
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(result.violations.some((item) => item.code === 'missing-doc' && item.file === 'README.md'));
  } finally {
    cleanup(root);
  }
});

test('unreadable package.json fails instead of treating every script as allowed', () => {
  const root = writeFixture({
    'package.json': '{ this is not json',
    'README.md': `# Hi\n\n\`npm run not-a-script\`\n\n${QUICK}`,
  });
  try {
    assert.throws(() => JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')));
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('unreadable-package-json'));
  } finally {
    cleanup(root);
  }
});

test('package.json whose scripts value is not an object fails', () => {
  const root = writeFixture({
    'package.json': JSON.stringify({ scripts: 'dev' }),
  });
  try {
    const parsed = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    assert.equal(typeof parsed.scripts, 'string');
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('unreadable-package-json'));
  } finally {
    cleanup(root);
  }
});

test('a README over 200 lines fails', () => {
  const lines = ['# Hi', '', '```bash', 'npm ci', '```', ''];
  while (lines.length < 201) lines.push('A line of prose.');
  const readme = `${lines.join('\n')}\n`;
  const root = writeFixture({ 'README.md': readme });
  try {
    const result = checkFrontDoorDocs(root);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('readme-too-long'));
  } finally {
    cleanup(root);
  }
});

test('the repository front door passes', () => {
  const result = checkDocumentation(REPO_ROOT);
  assert.equal(result.ok, true, JSON.stringify(result.violations, null, 2));
});

test('the DCO 1.1 block matches origin/main byte for byte', () => {
  let mainText;
  try {
    mainText = execFileSync('git', ['show', 'origin/main:CONTRIBUTING.md'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
  } catch (error) {
    assert.fail(`cannot read origin/main CONTRIBUTING.md: ${error.message}`);
  }
  const current = readFileSync(join(REPO_ROOT, 'CONTRIBUTING.md'), 'utf8');
  const marker = '```\nDeveloper Certificate of Origin\nVersion 1.1\n';
  const mainStart = mainText.indexOf(marker);
  const currentStart = current.indexOf(marker);
  assert.ok(mainStart >= 0, 'DCO block missing on origin/main');
  assert.ok(currentStart >= 0, 'DCO block missing in the working tree');
  const mainEnd = mainText.indexOf('\n```', mainStart + marker.length);
  const currentEnd = current.indexOf('\n```', currentStart + marker.length);
  assert.ok(mainEnd > mainStart);
  assert.ok(currentEnd > currentStart);
  const mainBlock = mainText.slice(mainStart, mainEnd + 4);
  const currentBlock = current.slice(currentStart, currentEnd + 4);
  assert.equal(currentBlock, mainBlock);
});

test('operational abbreviations continue only into lowercase prose', () => { for (const claim of ['The endpoint is /api/comms/schedule, etc. Historical notes follow.', 'The endpoint is /api/comms/schedule, cf. See historical notes.']) inFixture({ 'DOCUMENTATION.md': claim }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('inaccurate-current-route'), claim)); for (const abbreviation of ['etc.', 'cf.', 'vs.']) { for (const claim of [`Configure ${abbreviation} The removed /api/comms/schedule stays unavailable.`, `Configure ${abbreviation}? The removed /api/comms/schedule stays unavailable.`, `Configure ${abbreviation}! The removed /api/comms/schedule stays unavailable.`, `Configure ${abbreviation}\n\nThe removed /api/comms/schedule stays unavailable.`]) inFixture({ 'DOCUMENTATION.md': claim }, (root) => assert.equal(codes(checkOperationalDocContracts(root)).includes('inaccurate-current-route'), false, claim)); } for (const [file, claim, code] of [['docs/README.md', 'Production applies migrations, etc. through scripts/build.mjs.', 'inaccurate-build-migration-policy'], ['DOCUMENTATION.md', 'Configure the cron, cf. the removed /api/comms/schedule daily.', 'inaccurate-current-route'], ['DOCUMENTATION.md', 'Configure the cron, vs. the removed /api/comms/schedule daily.', 'inaccurate-current-route']]) inFixture({ [file]: claim }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes(code), claim)); });
test('periods before sentence-closing delimiters preserve route finding boundaries', () => { for (const claim of ['The endpoint is "/api/comms/schedule." Historical notes follow.', 'Point clients at /api/comms/schedule.) Historical notes follow.', 'Configure vercel.json for the removed /api/comms/schedule daily.', 'Configure README.md removed /api/comms/schedule daily.', 'Configure e.g. for the removed /api/comms/schedule daily.', 'The endpoint is "/api/comms/schedule." **Historical** notes follow.', 'The endpoint is "/api/comms/schedule." (Removed in 2024.)', 'Point clients at /api/comms/schedule.) "Removed routes stay listed."', 'The endpoint is "/api/comms/schedule." ) Historical notes follow.', 'The endpoint is "/api/comms/schedule." historical notes follow.', 'The endpoint is "/api/comms/schedule." **Retired** notes follow.', 'The endpoint is "/api/comms/schedule." *Unavailable* after cutover.', 'The endpoint is /api/comms/schedule, e.g.) **Historical** notes follow.', '**The endpoint is /api/comms/schedule.** Historical notes follow.', '**The endpoint is /api/comms/schedule.** removed routes stay listed.', 'The endpoint is `/api/comms/schedule.` **Historical** notes follow.', 'The endpoint is `/api/comms/ticklers.` retired after cutover.', '*Point clients at /api/comms/schedule.* Removed routes stay listed.', 'The endpoint is _/api/comms/schedule._ Historical notes follow.', '~~The endpoint is /api/reports/daily.~~ Historical notes follow.', 'The endpoint is /api/comms/schedule.(Removed in 2024.)', 'The endpoint is /api/comms/schedule.[Historical](notes.md) follow.', 'The endpoint is /api/comms/schedule.—Historical notes follow.', 'The endpoint is /api/comms/schedule.\u200bhistorical notes follow.']) inFixture({ 'DOCUMENTATION.md': claim }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('inaccurate-current-route'), claim)); for (const claim of ['Configure." The removed /api/comms/schedule stays unavailable.', 'Configure.) The removed /api/comms/schedule stays unavailable.', 'Configure." **The** removed /api/comms/schedule stays unavailable.', 'Configure.) (The removed /api/comms/schedule stays unavailable.)', 'Configure.** **The** removed /api/comms/schedule stays unavailable.', 'Configure.` **The** removed /api/comms/schedule stays unavailable.', 'Configure.* **The** removed /api/comms/schedule stays unavailable.', 'Configure. **The** removed /api/comms/schedule stays unavailable.', 'The endpoint /api/comms/schedule.Historical notes follow.']) inFixture({ 'DOCUMENTATION.md': claim }, (root) => assert.equal(codes(checkOperationalDocContracts(root)).includes('inaccurate-current-route'), false, claim)); });
test('operational ellipses continue only into lowercase prose', () => { for (const file of ['docs/README.md', 'GETTING_STARTED.md']) for (const claim of ['Production applies migrations... through scripts/build.mjs.', 'Production applies migrations, etc... through scripts/build.mjs.', 'Production applies migrations...\u00a0through scripts/build.mjs.', 'Production applies migrations...\r\nthrough scripts/build.mjs.', 'Production applies migrations, e.g.\u00a0through scripts/build.mjs.', 'Production applies migrations...\u2009through scripts/build.mjs.']) inFixture({ [file]: claim }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('inaccurate-build-migration-policy'), `${file}: ${claim}`)); for (const claim of ['Configure e.g.\u00a0for the removed /api/comms/schedule daily.', 'The endpoint is /api/comms/schedule.\u00a0historical notes follow.', 'The endpoint is /api/comms/schedule... Historical notes follow.', 'The endpoint is /api/comms/schedule... It was removed.', 'The endpoint is /api/comms/schedule… Historical notes follow.', 'The endpoint is /api/comms/schedule… It was removed.', 'The endpoint is /api/comms/schedule． Historical notes follow.']) inFixture({ 'DOCUMENTATION.md': claim }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('inaccurate-current-route'), claim)); for (const stop of [' The workflow is separate.', '? The workflow is separate.', '! The workflow is separate.', '\n\nThe workflow is separate.']) inFixture({ 'docs/README.md': `Production applies migrations...${stop} scripts/build.mjs performs build checks.` }, (root) => assert.equal(codes(checkOperationalDocContracts(root)).includes('inaccurate-build-migration-policy'), false, stop)); for (const claim of ['Configure e.g. The removed /api/comms/schedule stays unavailable.', 'The endpoint is /api/comms/schedule... historical notes follow.', 'The endpoint is /api/comms/schedule… historical notes follow.']) inFixture({ 'DOCUMENTATION.md': claim }, (root) => assert.equal(codes(checkOperationalDocContracts(root)).includes('inaccurate-current-route'), false, claim)); }); test('disclaimers are standalone and negated within contrast-aware clauses', () => { for (const claim of ['The endpoint is /api/comms/schedule and it is not removed.', 'Point clients at /api/comms/schedule because it was not removed.', 'Clients should call /api/comms/schedule; the route is not historical.', 'The endpoint is /api/comms/schedule, which was never removed.', 'The endpoint is /api/comms/schedule and remains unremoved.', 'Use /api/comms/schedule and it is not removed.', 'The endpoint is /api/comms/schedule. It is not removed.', "The endpoint is /api/comms/schedule and wasn't removed.", "The endpoint is /api/comms/schedule and hasn't been removed.", 'The endpoint is /api/comms/schedule and it is non-historical.', 'The endpoint is /api/comms/schedule and remains non-removed.', 'The endpoint is /api/comms/schedule and remains un-removed.', 'The endpoint is /api/comms/schedule (see historical.md).', 'Clients should call /api/comms/schedule and update the removed-route inventory.', 'The endpoint is /api/comms/schedule. See historical.md.', 'The endpoint is /api/comms/schedule and cannot be considered removed.', 'Clients should call /api/comms/schedule; it cannot be considered historical.', 'The endpoint is /api/comms/schedule and is neither removed nor retired.', 'The endpoint is /api/comms/schedule without being removed.', 'The endpoint is /api/comms/schedule (removed: no).', 'The endpoint is /api/comms/schedule (historical: no).']) inFixture({ 'DOCUMENTATION.md': claim }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('inaccurate-current-route'), claim)); for (const claim of ['The removed /api/comms/schedule stays unavailable.', 'The endpoint is /api/comms/schedule for historical reasons only.', 'The route was removed.', 'The route was removed: /api/comms/schedule.', 'The endpoint is /api/comms/schedule and is not current but historical.', 'The endpoint is /api/comms/schedule and is not current but retired.', 'The endpoint is /api/comms/schedule and has no live path but is unavailable.', 'The removed /api/comms/schedule is not a live route.', 'The endpoint is /api/comms/schedule for historical reasons, not for production calls.', 'The endpoint is not a demo, and /api/comms/schedule was removed.']) inFixture({ 'DOCUMENTATION.md': claim }, (root) => assert.equal(codes(checkOperationalDocContracts(root)).includes('inaccurate-current-route'), false, claim)); });
test('the required repository assertion catches restored production migration claims', () => {   const result = checkDocumentation(REPO_ROOT, { readFile: (path, encoding) => readFileSync(path, encoding) + (path.endsWith('/GETTING_STARTED.md') ? '\nscripts/build.mjs runs migrate deploy in every deployed environment.\n' : '') });   assert.ok(codes(result).includes('inaccurate-build-migration-policy')); });
test('shared readers cache parsed Markdown and lazy slug sets across both passes', () => inFixture({ 'README.md': `${QUICK}[Target](docs/target.md#target)`, 'docs/target.md': '# Target', 'docs/guide.md': '[Target](target.md#target)', 'src/check.ts': 'const entry = { runbook: "docs/target.md#target" };' }, (root) => {   const reads = new Map(), reader = markdownReader((file) => { reads.set(file, (reads.get(file) ?? 0) + 1); return readFileSync(join(root, file), 'utf8'); });   const target = reader('docs/target.md');   assert.equal(reader('docs/target.md'), target);   assert.equal(target.slugs, target.slugs);   assert.ok(target.slugs instanceof Set);   const counts = new Map();   checkDocumentation(root, { readFile: (path, encoding) => { counts.set(path, (counts.get(path) ?? 0) + 1); return readFileSync(path, encoding); } });   assert.equal(reads.get('docs/target.md'), 1);   assert.equal(counts.get(join(root, 'docs/target.md')), 1);   assert.equal(counts.get(join(root, 'README.md')), 1); }));
test('ATA resolver help and wrapper citations describe surviving content', () => {   const help = execFileSync(process.execPath, ['scripts/resolve-deployment-database-url.mjs', '--help'], { cwd: REPO_ROOT, encoding: 'utf8' });   assert.match(help, /docs\/runbooks\/tenant-upgrade-pipeline\.md §1/);   assert.doesNotMatch(help, /three failure modes documented in docs\/runbooks\/ata-upgrade/);   const wrapper = readFileSync(join(REPO_ROOT, 'scripts/rehearse-install-upgrade.mjs'), 'utf8');   assert.match(wrapper, /Automates Preview deployment and log checks; docs\/runbooks\/ata-upgrade\.md §2/);   assert.doesNotMatch(wrapper, /Wraps the manual steps/); });
test('operational facts must be visible prose and permit equivalent wording', () => {   const file = 'docs/DEPLOYMENT.md', original = readFileSync(join(REPO_ROOT, file), 'utf8');   const fact = 'Every deployed environment, including Vercel Preview, refuses to start without signing material.';   for (const hidden of [`<!-- ${fact} -->`, `\n\`\`\`md\n${fact}\n\`\`\`\n`]) inFixture({ [file]: original.replace(fact, hidden) }, (root) => assert.ok(codes(checkOperationalDocContracts(root)).includes('missing-deployment-runtime-contract')));   inFixture({ [file]: original.replace(fact, 'Vercel Preview requires signing material to start, as do all deployed environments.') }, (root) => assert.equal(codes(checkOperationalDocContracts(root)).includes('missing-deployment-runtime-contract'), false));   const gettingStarted = readFileSync(join(REPO_ROOT, 'GETTING_STARTED.md'), 'utf8');   inFixture({ 'GETTING_STARTED.md': gettingStarted.replace(/Install-map production\s*>?\s*databases are not migrated during Vercel builds/, 'Vercel builds never migrate install-map production databases') }, (root) => assert.equal(codes(checkOperationalDocContracts(root)).includes('missing-build-migration-refusal'), false)); });
test('self-hosted contracts do not require absent platform-specific inputs', () => inFixture({ 'DOCUMENTATION.md': '# Reference' }, (root) => {   const result = checkOperationalDocContracts(root);   for (const file of ['vercel.json', 'docs/runbooks/ata-upgrade.md', 'scripts/seed-ai-space-jam.ts', 'scripts/bootstrap.ts']) assert.equal(result.violations.some((item) => item.code === 'missing-doc' && item.file === file), false, file); }));
test('real Vercel cron behavior and visible route facts remain required', () => {   for (const mutate of [     (path, text) => path.endsWith('/vercel.json') ? JSON.stringify({ crons: [{ path: '/api/nonexistent' }] }) : text,     (path, text) => path.endsWith('/src/app/api/meetup/sync/route.ts') ? text.replaceAll('verifyCronSecret', 'removedGuard') : text,     (path, text) => path.endsWith('/DOCUMENTATION.md') ? `<!-- ${text} -->` : text,   ]) assert.ok(codes(checkOperationalDocContracts(REPO_ROOT, { readFile: (path, encoding) => mutate(path, readFileSync(path, encoding)) })).includes('inaccurate-vercel-cron-documentation')); });

test('HTML block backslashes preserve raw links while inline escapes remain literal', () => {
  for (const source of ['<div>\\<a href="missing.md">link</a></div>', '<div>\n\\<a href="missing.md">link</a>\n</div>']) {
    inFixture({ 'docs/guide.md': source }, (root) => {
      assert.ok(checkRepositoryMarkdownLinks(root).violations.some(({ file, code }) => file === 'docs/guide.md' && code === 'broken-relative-link'));
    });
  }
  inFixture({ 'docs/guide.md': 'Guidance: \\<a href="missing.md">link\\</a>' }, (root) => {
    assert.deepEqual(checkRepositoryMarkdownLinks(root).violations, []);
  });
});

test('the restore contract fails closed for absent or unreadable self-hosting guides', () => {
  inFixture({}, (root) => {
    assert.deepEqual(checkOperationalDocContracts(root).violations.filter(({ file }) => file === 'docs/user/self-hosting.md').map(({ code }) => code), ['missing-doc']);
    const result = checkOperationalDocContracts(root, { readText: () => null });
    assert.ok(result.violations.some(({ file, code }) => file === 'docs/user/self-hosting.md' && code === 'local-restore-command-contract'));
    const guide = readFileSync(join(REPO_ROOT, 'docs/user/self-hosting.md'), 'utf8');
    const supplied = checkOperationalDocContracts(root, { readText: (file) => file === 'docs/user/self-hosting.md' ? guide : null });
    assert.deepEqual(supplied.violations, []);
  });
});

test('the restore contract consumes the shared cached parse and anchor analysis', () => {
  const file = 'docs/user/self-hosting.md', guide = readFileSync(join(REPO_ROOT, file), 'utf8');
  let reads = 0;
  const diagnostics = {};
  const readText = (name) => { if (name !== file) return null; reads += 1; return guide; };
  const readMarkdown = markdownReader(readText, diagnostics);
  const parsed = readMarkdown(file), analysis = parsed.anchorAnalysis, before = { ...diagnostics };
  // Existing dependency injection must be used; all relevant fields come from
  // this parse. Proxies observe access without a production-only test seam.
  let analysisReads = 0, fenceReads = 0;
  const observed = new Proxy(parsed, { get(target, key) {
    if (key === 'anchorAnalysis') analysisReads += 1;
    if (key === 'fences') fenceReads += 1;
    return Reflect.get(target, key);
  } });
  inFixture({}, (root) => {
    const result = checkOperationalDocContracts(root, { readText, readMarkdown: (name) => name === file ? observed : readMarkdown(name) });
    assert.deepEqual(result.violations, []);
  });
  assert.equal(reads, 1);
  assert.ok(fenceReads > 0);
  assert.equal(analysisReads, 1);
  assert.equal(readMarkdown(file), parsed);
  assert.equal(parsed.anchorAnalysis, analysis);
  assert.deepEqual(diagnostics, before);
});
