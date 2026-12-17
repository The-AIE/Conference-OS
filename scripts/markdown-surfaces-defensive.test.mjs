/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parseMarkdown } from "./lib/markdown-surfaces.mjs";
import { MAX_SEMANTIC_INPUT_BYTES } from "./lib/input-bounds.mjs";
import * as contract from "./lib/local-restore-contract.mjs";
import * as entries from "./check-front-door-docs.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const guide = readFileSync(new URL(`../${contract.LOCAL_RESTORE_GUIDE}`, import.meta.url));
const heading = "## Upgrade and restore a local install";
// These strings are scanner input only. No shell or database executes them.
function checkSurface(surface, executable, checker = contract, front = entries) {
  assert.ok(guide.includes(heading));
  const input = Buffer.from(guide.toString().replace(heading, `${heading}\n\n${surface}`));
  for (const name of ["checkLocalRestoreSemantics", "checkLocalRestoreContract"]) {
    assert.equal(checker[name](input, input) !== null, executable, `${name}: ${surface}`);
    assert.equal(checker[name](guide, guide), null, "unchanged reviewed guide remains accepted");
  }
  const readFile = (path, encoding) => {
    const file = relative(root, String(path));
    return [contract.LOCAL_RESTORE_GUIDE, contract.LOCAL_RESTORE_REVIEWED_COPY].includes(file)
      ? encoding ? input.toString(encoding) : input : readFileSync(path, encoding);
  };
  for (const name of ["checkDocumentation", "checkOperationalDocContracts"]) {
    const violations = front[name](root, { readFile }).violations.filter(({ code }) => code === "local-restore-command-contract");
    assert.equal(violations.length, executable ? 1 : 0, `${name}: ${surface}`);
  }
}

test("scanner paragraph openers honor escape parity while raw HTML remains live", () => {
  for (const count of [0, 1, 2, 3, 4]) {
    const surface = `See ${"\\".repeat(count)}<pre>example\\</pre> now.`;
    checkSurface(surface, count % 2 === 0);
    assert.equal(parseMarkdown(surface).blocks.length, count % 2 === 0 ? 1 : 0);
  }
  checkSurface('<div>\\<pre>example\\</pre></div>', true);
});

test("scanner malformed candidates cannot consume later paragraph or block openers", () => {
  for (const surface of [
    'See <broken <pre>dropdb conference_os_local</pre>',
    'See <broken\n\n<pre>dropdb conference_os_local</pre>',
    'See <broken title="unterminated\n\n<div><pre>dropdb conference_os_local</pre></div>',
    'See <broken =bad <pre\n title="valid">dropdb conference_os_local</pre>',
    '<div><broken <pre>dropdb conference_os_local</pre></div>',
    '<div><broken title="unterminated\n\nSee <pre>dropdb conference_os_local</pre>',
  ]) {
    assert.equal(parseMarkdown(surface).blocks.filter(({ kind }) => kind === "html").length, 1, surface);
    checkSurface(surface, true);
  }
});

test("scanner candidates cannot bridge a raw block start or a container exit", () => {
  for (const surface of [
    'See <broken title="\n<div><pre title=">">dropdb conference_os_local</pre></div>',
    '> <div title="\n<div><pre title=">">dropdb conference_os_local</pre></div>',
    '- <div title="\n<div><pre title=">">dropdb conference_os_local</pre></div>',
  ]) {
    assert.deepEqual(parseMarkdown(surface).blocks.map(({ start, kind }) => [start, kind]), [[2, 'html']], surface);
    checkSurface(surface, true);
  }
});

test("scanner attribute backticks precede inline masking and genuine code spans remain inert", () => {
  for (const surface of [
    'See <pre title="`">dropdb conference_os_local</pre> `',
    "See <pre\n title='`'>dropdb conference_os_local</pre> `",
    'See <a title="`">link</a> <pre>dropdb conference_os_local</pre> `',
  ]) checkSurface(surface, true);
  for (const surface of [
    'See ``<pre title="`">dropdb conference_os_local</pre>`` now.',
    'See `<pre title="plain">dropdb conference_os_local</pre>` now.',
    'See `<pre\n title="plain">dropdb conference_os_local</pre>` now.',
    'See <a title="<pre>inert</pre> `">link</a> `',
  ]) checkSurface(surface, false);
});

test("scanner unterminated paragraph comments leave later live command surfaces visible", () => {
  for (const surface of [
    'See <!-- interrupted\n\n<pre>dropdb conference_os_local</pre>',
    'See <!-- interrupted\n\n<div><pre>dropdb conference_os_local</pre></div>',
    'See <!-- interrupted\n\nSee <pre>dropdb conference_os_local</pre>',
    'See <!-- interrupted\n\nSee <pre>dropdb conference_os_local</pre> -->',
    'See <!-- interrupted <pre>dropdb conference_os_local</pre>',
  ]) checkSurface(surface, true);
  checkSurface('See <!-- <pre>inert</pre> --> now.', false);
  assert.equal(parseMarkdown('<!-- interrupted\n\n<pre>inert</pre>').blocks.length, 0);
  assert.equal(parseMarkdown('> <!-- interrupted\n>\n> <pre>inert</pre>').blocks.length, 0);
});

test("scanner preserves permissive raw attributes, containers, exclusions, order and deduplication", () => {
  for (const attribute of ['title=foo=bar', 'title=`', '/bogus']) {
    assert.equal(parseMarkdown(`See <pre ${attribute}>example</pre>`).blocks.length, 0);
    checkSurface(`<div><pre ${attribute}>example</pre></div>`, true);
  }
  for (const surface of [
    '> See <pre\n> title="`">example</pre> `',
    '- See <pre\n  title="valid">example</pre>',
    '<div><!-- <pre>inert</pre> --><pre>live</pre></div>',
  ]) checkSurface(surface, true);
  for (const surface of [
    '```text\n<pre>inert</pre>\n```',
    '    <pre>inert</pre>',
    '<div title="<pre>inert</pre>"></div>',
  ]) assert.equal(parseMarkdown(surface).blocks.filter(({ kind }) => kind === "html").length, 0);
  const source = 'See <pre>one</pre>\n\n<pre>two</pre>\n\n<div><textarea>three</textarea><listing>four</listing></div>';
  assert.deepEqual(parseMarkdown(source).blocks.map(({ start, kind }) => [start, kind]), [[1, 'html'], [3, 'html'], [5, 'html'], [5, 'html']]);
});

test("scanner many-candidate work is linear and retains later valid multiline tags", () => {
  for (const count of [2000, 20000]) for (const candidate of ['<a ', '<a title="', "<a title='"]) {
    const source = `See ${candidate.repeat(count)}<pre\n title="valid">example</pre>`;
    const diagnostics = {};
    assert.equal(parseMarkdown(source, diagnostics).blocks.filter(({ kind }) => kind === "html").length, 1);
    assert.ok(diagnostics.htmlScannerSteps > 0, "count actual scanner work");
    assert.ok(diagnostics.htmlScannerSteps <= 48 * source.length, JSON.stringify(diagnostics));
  }
  const suffix = '<pre\n title="valid">example</pre>';
  const prefix = 'See ' + '<a title="'.repeat(Math.floor((MAX_SEMANTIC_INPUT_BYTES - suffix.length - 4) / 10));
  const source = prefix.padEnd(MAX_SEMANTIC_INPUT_BYTES - suffix.length, ' ') + suffix;
  const diagnostics = {};
  assert.equal(Buffer.byteLength(source), MAX_SEMANTIC_INPUT_BYTES);
  assert.equal(parseMarkdown(source, diagnostics).blocks.length, 1);
  assert.ok(diagnostics.htmlScannerSteps <= 48 * source.length, JSON.stringify(diagnostics));
  assert.throws(() => parseMarkdown(source + 'x'), { message: 'Markdown exceeds 2 MiB' });
});

// Load isolated mutations of the production modules without changing working
// files. Consumers still use the real semantic and documentation entry points.
const moduleUrl = (source, base, overrides = {}) => `data:text/javascript;base64,${Buffer.from(source.replace(/^import ([\s\S]*?) from (['"])([^'"\n]+)\2/gm, (match, names, quote, specifier) => specifier.startsWith(".") ? `import ${names} from ${quote}${overrides[specifier] ?? new URL(specifier, base).href}${quote}` : specifier === "dotenv" ? match.replace('"dotenv"', `"${import.meta.resolve("dotenv")}"`) : match)).toString("base64")}`;
const sourceOf = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
function mutate(source, before, after) {
  assert.equal(source.split(before).length, 2, "isolated mutation must match exactly once");
  return source.replace(before, after);
}
async function mutatedEntries(parser, anchors) {
  const anchorUrl = anchors && moduleUrl(anchors, new URL("./markdown-anchor-contracts.mjs", import.meta.url));
  const parserUrl = moduleUrl(parser, new URL("./lib/markdown-surfaces.mjs", import.meta.url), anchorUrl ? { "../markdown-anchor-contracts.mjs": anchorUrl } : {});
  const contractUrl = moduleUrl(sourceOf("./lib/local-restore-contract.mjs"), new URL("./lib/local-restore-contract.mjs", import.meta.url), { "./markdown-surfaces.mjs": parserUrl });
  const frontUrl = moduleUrl(sourceOf("./check-front-door-docs.mjs"), new URL("./check-front-door-docs.mjs", import.meta.url), { "./lib/markdown-surfaces.mjs": parserUrl, "./lib/local-restore-contract.mjs": contractUrl });
  return { parser: await import(parserUrl), checker: await import(contractUrl), front: await import(frontUrl) };
}

test("scanner escape-parity mutation is killed by semantic and documentation entry points", async () => {
  const parser = mutate(sourceOf("./lib/markdown-surfaces.mjs"), "if (!states[line]?.htmlAttributes && markdownEscaped(text, start)) continue;", "// Mutation: collect escaped paragraph openers.");
  const mutant = await mutatedEntries(parser);
  const surface = 'See \\<pre>example\\</pre> now.';
  checkSurface(surface, false);
  checkSurface(surface, true, mutant.checker, mutant.front);
});

test("scanner malformed-consumption mutation is killed by semantic and documentation entry points", async () => {
  const parser = mutate(sourceOf("./lib/markdown-surfaces.mjs"), "const end = tags.get(start);", "const end = tags.get(start) ?? text.indexOf('>', start) + 1;");
  const mutant = await mutatedEntries(parser);
  const surface = 'See <broken <pre>dropdb conference_os_local</pre>';
  checkSurface(surface, true);
  checkSurface(surface, false, mutant.checker, mutant.front);
});

test("scanner suffix-rescanning mutation is killed by the bounded-work regression", async () => {
  const parser = mutate(sourceOf("./lib/markdown-surfaces.mjs"), "const end = tags.get(start);", "const end = inlineHtmlTagEnds(text.slice(start), diagnostics).get(0) + start;");
  const mutant = await mutatedEntries(parser);
  const source = `See ${'<a '.repeat(200)}<pre\n title="valid">example</pre>`;
  const verify = (parse) => {
    const diagnostics = {};
    assert.equal(parse(source, diagnostics).blocks.length, 1);
    assert.ok(diagnostics.htmlScannerSteps <= 48 * source.length, "suffixes must not be rescanned");
  };
  verify(parseMarkdown);
  assert.throws(() => verify(mutant.parser.parseMarkdown), { message: "suffixes must not be rescanned" });
});

test("scanner attribute-precedence mutation is killed by semantic and documentation entry points", async () => {
  const anchors = mutate(sourceOf("./markdown-anchor-contracts.mjs"), "if (tagEnd &&", "if (false && tagEnd &&");
  const mutant = await mutatedEntries(sourceOf("./lib/markdown-surfaces.mjs"), anchors);
  const surface = 'See <pre title="`">dropdb conference_os_local</pre> `';
  checkSurface(surface, true);
  checkSurface(surface, false, mutant.checker, mutant.front);
  checkSurface('See ``<pre title="`">example</pre>`` now.', false, mutant.checker, mutant.front);
});

test("scanner paragraph-comment EOF mutation is killed by semantic and documentation entry points", async () => {
  const branch = "if (states[line]?.htmlAttributes && text.startsWith('<!--', start)) {";
  const parser = mutate(sourceOf("./lib/markdown-surfaces.mjs"), branch, "if (text.startsWith('<!--', start) && comments.get(start) === undefined) break;\n    " + branch);
  const mutant = await mutatedEntries(parser);
  const surface = 'See <!-- interrupted\n\n<pre>dropdb conference_os_local</pre>';
  checkSurface(surface, true);
  // The type-1 block is already inventoried. Use a paragraph continuation too
  // to prove that the EOF skip itself suppresses a later live opener.
  assert.equal(parseMarkdown(surface).html.includes('<pre>'), true);
  assert.equal(mutant.parser.parseMarkdown(surface).html.includes('<pre>'), false);
  const paragraph = 'See <!-- interrupted\n\nSee <pre>dropdb conference_os_local</pre>';
  checkSurface(paragraph, true);
  checkSurface(paragraph, false, mutant.checker, mutant.front);
  checkSurface('See <!-- <pre>inert</pre> --> now.', false, mutant.checker, mutant.front);
});
