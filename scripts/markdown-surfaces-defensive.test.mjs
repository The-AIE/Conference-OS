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
import * as contract from "./lib/local-restore-contract.mjs";
import * as entries from "./check-front-door-docs.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const guide = readFileSync(new URL(`../${contract.LOCAL_RESTORE_GUIDE}`, import.meta.url));
const heading = "## Upgrade and restore a local install";
function checkSurface(surface, executable, checker = contract, front = entries) {
  const input = Buffer.from(guide.toString().replace(heading, `${heading}\n\n${surface}`));
  for (const name of ["checkLocalRestoreSemantics", "checkLocalRestoreContract"]) {
    assert.equal(checker[name](input, input) !== null, executable, `${name}: ${surface}`);
    assert.equal(checker[name](guide, guide), null);
  }
  const readFile = (path, encoding) => {
    const file = relative(root, String(path));
    return [contract.LOCAL_RESTORE_GUIDE, contract.LOCAL_RESTORE_REVIEWED_COPY].includes(file)
      ? encoding ? input.toString(encoding) : input : readFileSync(path, encoding);
  };
  for (const name of ["checkDocumentation", "checkOperationalDocContracts"]) {
    assert.equal(front[name](root, { readFile }).violations.filter(({ code }) => code === "local-restore-command-contract").length, executable ? 1 : 0, `${name}: ${surface}`);
  }
}

test("defensive paragraph HTML respects escape parity without changing raw HTML blocks", () => {
  for (const count of [0, 1, 2, 3, 4]) {
    const surface = `See ${"\\".repeat(count)}<pre>example\\</pre> now.`;
    checkSurface(surface, count % 2 === 0);
    assert.equal(parseMarkdown(surface).blocks.length, count % 2 === 0 ? 1 : 0);
  }
  checkSurface('<div>\\<pre>example\\</pre></div>', true);
});

test("defensive malformed candidates retain later paragraph and rendered-block openers", () => {
  for (const surface of [
    'See <broken <pre>dropdb conference_os_local</pre>',
    'See <broken\n\n<div><pre>dropdb conference_os_local</pre></div>',
    'See <broken title="unterminated\n\n<div><pre>dropdb conference_os_local</pre></div>',
    'See <broken =bad <pre\n title="valid">dropdb conference_os_local</pre>',
  ]) {
    assert.equal(parseMarkdown(surface).blocks.filter(({ kind }) => kind === "html").length, 1);
    checkSurface(surface, true);
  }
});

test("defensive scanner preserves permissive attribute contents inside raw HTML blocks", () => {
  for (const attribute of ['title=foo=bar', 'title=`', '/bogus']) {
    const tag = `<pre ${attribute}>example</pre>`;
    assert.equal(parseMarkdown(`See ${tag} now.`).blocks.length, 0);
    checkSurface(`<div>${tag}</div>`, true);
  }
});

test("defensive inline HTML attributes precede backtick masking but genuine code spans stay inert", () => {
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

test("defensive unterminated candidates have bounded work and preserve a later multiline tag", () => {
  for (const count of [2000, 20000]) for (const candidate of ['<a ', '<a title="', "<a title='"]) {
    const surface = `See ${candidate.repeat(count)}<pre\n title="valid">dropdb conference_os_local</pre>`;
    const diagnostics = {};
    assert.equal(parseMarkdown(surface, diagnostics).blocks.filter(({ kind }) => kind === "html").length, 1);
    assert.ok(diagnostics.htmlScannerSteps > 0, "count actual scanner transitions");
    assert.ok(diagnostics.htmlScannerSteps <= 48 * surface.length, JSON.stringify(diagnostics));
  }
});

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

test("defensive attribute precedence is independently mutation-proven through documentation entries", async () => {
  const anchors = mutate(sourceOf("./markdown-anchor-contracts.mjs"), "if (tagEnd &&", "if (false && tagEnd &&");
  const mutant = await mutatedEntries(sourceOf("./lib/markdown-surfaces.mjs"), anchors);
  const surface = 'See <pre title="`">dropdb conference_os_local</pre> `';
  checkSurface(surface, true);
  assert.throws(() => checkSurface(surface, true, mutant.checker, mutant.front), assert.AssertionError);
  checkSurface(surface, false, mutant.checker, mutant.front);
  checkSurface('See ``<pre title="`">example</pre>`` now.', false, mutant.checker, mutant.front);
});

test("defensive suffix-rescanning mutation fails the bounded-work assertion", async () => {
  const parser = mutate(sourceOf("./lib/markdown-surfaces.mjs"), "const end = tags.get(start);", "const end = inlineHtmlTagEnds(text.slice(start), diagnostics).get(0) + start;");
  const mutant = await mutatedEntries(parser);
  const surface = `See ${'<a '.repeat(200)}<pre\n title="valid">example</pre>`;
  const verify = (parse) => {
    const diagnostics = {};
    assert.equal(parse(surface, diagnostics).blocks.length, 1);
    assert.ok(diagnostics.htmlScannerSteps <= 48 * surface.length, "suffixes must not be rescanned");
  };
  verify(parseMarkdown);
  assert.throws(() => verify(mutant.parser.parseMarkdown), { message: "suffixes must not be rescanned" });
});

test("defensive escape parity mutation fails semantic and documentation regressions", async () => {
  const parser = mutate(sourceOf("./lib/markdown-surfaces.mjs"), "if (!states[line]?.htmlAttributes && markdownEscaped(text, start)) continue;", "// Mutation: collect escaped paragraph tags.");
  const mutant = await mutatedEntries(parser);
  const surface = 'See \\<pre>example\\</pre> now.';
  checkSurface(surface, false);
  checkSurface(surface, true, mutant.checker, mutant.front);
});

test("defensive malformed-candidate consumption is independently mutation-proven", async () => {
  const parser = mutate(sourceOf("./lib/markdown-surfaces.mjs"), "const end = tags.get(start);", "const end = tags.get(start) ?? text.indexOf('>', start) + 1;");
  const mutant = await mutatedEntries(parser);
  const surface = 'See <broken <pre>dropdb conference_os_local</pre>';
  checkSurface(surface, true);
  checkSurface(surface, false, mutant.checker, mutant.front);
});
