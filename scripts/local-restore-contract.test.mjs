/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { checkDocumentation, checkOperationalDocContracts } from "./check-front-door-docs.mjs";
import * as localRestoreContract from "./lib/local-restore-contract.mjs";
import {
  LOCAL_RESTORE_GUIDE,
  LOCAL_RESTORE_REVIEWED_COPY,
  checkLocalRestoreContract,
  checkLocalRestoreSemantics,
  compareLocalRestoreBytes,
} from "./lib/local-restore-contract.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

const fixture = Buffer.from([
  "Before the former section.",
  "## Upgrade and restore a local install",
  "Run literal $$, $&, $`, $', and $(echo inert) text.",
  "## 3. Upgrade a self-hosted install",
  "After the former section.",
  "",
].join("\n"));

function changedByte(bytes, index, replacement = 0x58) {
  const changed = Buffer.from(bytes);
  changed[index] = replacement;
  assert.notDeepEqual(changed, bytes, "mutation must change the raw bytes");
  return changed;
}

function rejected(live, reviewed = fixture) {
  assert.notDeepEqual(live, reviewed, "mutation must change the reviewed bytes");
  const failure = compareLocalRestoreBytes(live, reviewed);
  assert.notEqual(failure, null);
  assert.match(failure.detail, /any edit to the guide requires reviewing and updating the committed copy in the same PR/);
  assert.doesNotMatch(failure.detail, /SHA-256|digest/i);
  return failure;
}

function contractViolations(result) {
  return result.violations.filter(({ code }) => code === "local-restore-command-contract");
}

function injectedReadFile(overrides = new Map()) {
  return (path, encoding) => {
    const file = relative(root, String(path));
    if (overrides.has(file)) {
      const value = overrides.get(file);
      if (value instanceof Error) throw value;
      return encoding ? Buffer.from(value).toString(encoding) : Buffer.from(value);
    }
    return readFileSync(path, encoding);
  };
}

test("raw-byte comparator accepts exact bytes and rejects changes before, inside, and after the former section", () => {
  assert.equal(compareLocalRestoreBytes(fixture, Buffer.from(fixture)), null);
  for (const index of [fixture.indexOf("Before"), fixture.indexOf("literal"), fixture.indexOf("After")]) {
    rejected(changedByte(fixture, index));
  }
});

test("raw-byte comparator rejects line endings, whitespace, Unicode, dollar sequences, comments, and fences", () => {
  const text = fixture.toString("utf8");
  const mutations = [
    Buffer.from(text.replaceAll("\n", "\r\n")),
    Buffer.from(text.replace("Before the former section.\n", "Before the former section. \n")),
    Buffer.from(text.replace("former", "fοrmer")),
    changedByte(fixture, fixture.indexOf("$$") + 1),
    changedByte(fixture, fixture.indexOf("$&") + 1),
    changedByte(fixture, fixture.indexOf("$`") + 1),
    changedByte(fixture, fixture.indexOf("$'") + 1),
    changedByte(fixture, fixture.indexOf("$(echo inert)") + 1),
    Buffer.from(`<!-- hidden -->\n${text}`),
    Buffer.from(`\`\`\`md\n${text}\`\`\`\n`),
  ];
  for (const mutation of mutations) rejected(mutation);
});

test("raw-byte comparator reports the first differing line and handles added or removed EOF bytes", () => {
  assert.equal(rejected(changedByte(fixture, fixture.indexOf("literal"))).line, 3);

  const addedLine = Buffer.from(textWith("## Upgrade and restore a local install\n", "## Upgrade and restore a local install\ninserted line\n"));
  assert.equal(rejected(addedLine).line, 3);

  const removedLine = Buffer.from(textWith("Before the former section.\n", ""));
  assert.equal(rejected(removedLine).line, 1);

  const addedEof = Buffer.concat([fixture, Buffer.from("added at EOF\n")]);
  const addedFailure = rejected(addedEof);
  assert.equal(addedFailure.line, 6);
  assert.match(addedFailure.detail, /live guide has added bytes beginning at line 6/);

  const removedEof = fixture.subarray(0, fixture.length - 1);
  const removedFailure = rejected(removedEof);
  assert.equal(removedFailure.line, 5);
  assert.match(removedFailure.detail, /live guide ends before the reviewed copy at line 5/);
});

function textWith(before, after) {
  const text = fixture.toString("utf8");
  assert.equal(text.includes(before), true, "fixture mutation anchor must exist");
  return text.replace(before, after);
}

function mutatedGuide(before, after, occurrence = 1) {
  const guide = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url));
  const original = guide.toString("utf8");
  assert.equal(original.includes(before), true, `guide mutation anchor must exist: ${before}`);
  let index = -1;
  for (let count = 0; count < occurrence; count += 1) {
    index = original.indexOf(before, index + 1);
    assert.notEqual(index, -1, `guide mutation occurrence ${occurrence} must exist: ${before}`);
  }
  const mutated = Buffer.from(
    `${original.slice(0, index)}${after}${original.slice(index + before.length)}`,
  );
  assert.notDeepEqual(mutated, guide, "semantic mutation must change the guide");
  return mutated;
}

function rejectsSemanticMutation(before, after, occurrence) {
  const failure = checkLocalRestoreSemantics(mutatedGuide(before, after, occurrence));
  assert.notEqual(failure, null, `semantic mutation must fail closed: ${after}`);
  assert.match(failure.detail, /^local restore command contract:/);
}

const cleanupFence = `   \`\`\`bash
   node --input-type=module -e 'import { connect } from "node:net";`;

const restoreUrlAssignment = localRestoreContract.DRIVER_URL_ASSIGNMENT;
const clearedLibpqSelectors = localRestoreContract.CLEAR_LIBPQ_SELECTORS;
const importMutant = async (source, name = "local-restore-contract") => {
  const absolute = source.replace('from "dotenv"', `from "${import.meta.resolve("dotenv")}"`).replace(/^import (.*?) from (["'])(\.\.?\/[^"']+)\2/gm, (_, specifier, quote, path) => `import ${specifier} from ${quote}${new URL(path, new URL(`./lib/${name}.mjs`, import.meta.url)).href}${quote}`);
  return import(`data:text/javascript;base64,${Buffer.from(absolute).toString("base64")}`);
};
const moduleUrl = (source, base, overrides = {}) => `data:text/javascript;base64,${Buffer.from(source.replace(/^import ([\s\S]*?) from (['"])([^'"\n]+)\2/gm, (match, names, quote, specifier) => specifier.startsWith(".") ? `import ${names} from ${quote}${overrides[specifier] ?? new URL(specifier, base).href}${quote}` : match)).toString("base64")}`;

async function checkerWithParser(parser) {
  const contract = readFileSync(new URL("./lib/local-restore-contract.mjs", import.meta.url), "utf8");
  const parserUrl = moduleUrl(parser, new URL("./lib/markdown-surfaces.mjs", import.meta.url));
  return import(moduleUrl(contract.replace('from "dotenv"', `from "${import.meta.resolve("dotenv")}"`), new URL("./lib/local-restore-contract.mjs", import.meta.url), { "./markdown-surfaces.mjs": parserUrl }));
}

function guideWithSiblingCommandSurface(surface) {
  const heading = "## Upgrade and restore a local install";
  return mutatedGuide(heading, `${heading}\n\n${surface}`);
}

function rejectsSiblingCommandSurface(surface) {
  const failure = checkLocalRestoreSemantics(guideWithSiblingCommandSurface(surface));
  assert.notEqual(failure, null, `command surface must fail closed: ${surface}`);
  assert.match(failure.detail, /^local restore command contract:/);
}

function siblingCommandSurfaceFailure(surface) {
  const guide = guideWithSiblingCommandSurface(surface);
  const failure = checkLocalRestoreSemantics(guide);
  assert.notEqual(failure, null, `command surface must fail closed: ${surface}`);
  return { failure, guide: guide.toString("utf8") };
}

function injectedBeforeNextSection(injection) {
  return mutatedGuide("## 3. Upgrade a self-hosted install", `${injection}\n\n## 3. Upgrade a self-hosted install`);
}

test("both production checker entry points invoke the raw-byte contract", () => {
  const changed = changedByte(fixture, 0);
  const overrides = new Map([
    [LOCAL_RESTORE_GUIDE, changed],
    [LOCAL_RESTORE_REVIEWED_COPY, fixture],
  ]);
  for (const run of [checkOperationalDocContracts, checkDocumentation]) {
    const failures = contractViolations(run(root, { readFile: injectedReadFile(overrides) }));
    assert.equal(failures.length, 1);
    assert.equal(failures[0].file, LOCAL_RESTORE_GUIDE);
    assert.equal(failures[0].line, 1);
  }
});

test("both production checker entry points invoke semantics after a coordinated byte-copy update", () => {
  const changed = mutatedGuide(
    'LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test"',
    'LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"',
    2,
  );
  const overrides = new Map([
    [LOCAL_RESTORE_GUIDE, changed],
    [LOCAL_RESTORE_REVIEWED_COPY, changed],
  ]);
  for (const run of [checkOperationalDocContracts, checkDocumentation]) {
    const failures = contractViolations(run(root, { readFile: injectedReadFile(overrides) }));
    assert.equal(failures.length, 1);
    assert.equal(failures[0].file, LOCAL_RESTORE_GUIDE);
    assert.match(failures[0].detail, /local restore command contract:/);
    assert.doesNotMatch(failures[0].detail, /whole-guide raw-byte contract/);
  }
});

test("missing live guide and reviewed copy each fail once at both public checker entry points", () => {
  for (const missing of [LOCAL_RESTORE_GUIDE, LOCAL_RESTORE_REVIEWED_COPY]) {
    for (const code of ["ENOENT", "EACCES"]) {
      const error = Object.assign(new Error("fixture read failure"), { code });
      const overrides = new Map([[missing, error]]);
      for (const run of [checkOperationalDocContracts, checkDocumentation]) {
        const result = run(root, { readFile: injectedReadFile(overrides) });
        const failures = result.violations.filter(({ file }) => file === missing);
        assert.equal(failures.length, 1, JSON.stringify(failures));
        assert.equal(failures[0].code, "missing-doc");
        assert.equal(failures[0].detail, `cannot read ${missing}: ${code}`);
      }
    }
  }
});

test("the committed reviewed copy is byte-identical to the live guide", () => {
  const live = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url));
  const reviewed = readFileSync(new URL(`../${LOCAL_RESTORE_REVIEWED_COPY}`, import.meta.url));
  assert.deepEqual(live, reviewed);
  assert.equal(checkLocalRestoreContract(live, reviewed), null);
  assert.equal(checkLocalRestoreSemantics(live), null);
});

test("semantic line parsing accepts a whole-guide CRLF checkout but rejects mixed or bare CR", () => {
  const guide = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url), "utf8");
  const lfResult = checkLocalRestoreSemantics(Buffer.from(guide));
  const crlfResult = checkLocalRestoreSemantics(Buffer.from(guide.replaceAll("\n", "\r\n")));
  assert.deepEqual(crlfResult, lfResult);

  for (const mutation of [guide.replace("\n", "\r\n"), guide.replace("\n", "\r")]) {
    const failure = checkLocalRestoreSemantics(Buffer.from(mutation));
    assert.notEqual(failure, null);
    assert.match(failure.detail, /^local restore command contract:/);
  }
});

test("command lines strip only ASCII indentation and reject non-ASCII edge whitespace", () => {
  const restore =
    'pg_restore --exit-on-error --no-owner --no-privileges --dbname="$LOCAL_RESTORE_LIBPQ_URL" ../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1';
  const asciiIndented = mutatedGuide(`   ${restore}`, `  ${restore}`);
  assert.notEqual(checkLocalRestoreSemantics(asciiIndented), null, "dedenting out of a list ends its fence");
  assert.equal(checkLocalRestoreSemantics(mutatedGuide(`   ${restore}`, `    ${restore}`)), null);

  for (const edge of [`\u00a0${restore}`, `${restore}\u00a0`]) {
    rejectsSemanticMutation(`   ${restore}`, `   ${edge}`);
  }
});

test("quote removal, escapes, continuations, and substitutions cannot hide restore commands", async (t) => {
  for (const [label, command] of [
    ["adjacent quotes", "pg_''restore --version"],
    ["path-qualified", "/usr/bin/pg_restore --version"],
    ["backslash escape", "pg_\\restore --version"],
    ["line continuation", "pg_\\\n   restore --version"],
    ["command substitution", "$(echo pg_rest)ore --version"],
    ["backtick substitution", '"pg_`echo rest`ore" --version'],
    ["wrapped adjacent quotes", "bash -c \"pg_''restore --version\""],
  ]) {
    await t.test(label, () =>
      rejectsSiblingCommandSurface(`   \`\`\`bash\n   ${command}\n   \`\`\``),
    );
  }
});

test("shell expansion and additional execution wrappers fail closed", async (t) => {
  for (const [label, command] of [
    ["glob", "pg_*restore --version"],
    ["braces", "pg_{,}restore --version"],
    ["extglob", "pg_@(restore) --version"],
    ["bracket expression", "pg_[r]estore --version"],
    ["busybox shell", "busybox sh -c 'pg_restore --version'"],
    ["eval", "eval 'pg_restore --version'"],
    ["python", "python -c 'print(1)' pg_restore"],
  ]) {
    await t.test(label, () =>
      rejectsSiblingCommandSurface(`   \`\`\`bash\n   ${command}\n   \`\`\``),
    );
  }
});

test("all CommonMark command-code surfaces are governed", async (t) => {
  for (const [label, surface] of [
    ["tilde shell fence", "   ~~~bash\n   pg_restore --version\n   ~~~"],
    ["long backtick fence", "   ````bash\n   pg_restore --version\n   ````"],
    ["sh info string", "   ```sh\n   pg_restore --version\n   ```"],
    ["shell info string", "   ```shell\n   pg_restore --version\n   ```"],
    ["console info string", "   ```console\n   pg_restore --version\n   ```"],
    ["short closer does not close a longer fence", "   ````bash\n   harmless\n   ```\n   pg_restore --version\n   ````",],
    ["mismatched marker does not close a fence", "   ~~~bash\n   harmless\n   ```\n   pg_restore --version\n   ~~~",],
    ["four-space indented command", "    pg_restore --version"],
    ["tab-indented command", "\tpg_restore --version"],
    ["mixed space-tab indented command", " \tpg_restore --version"],
    ["unclosed fence", "   ````shell\n   pg_restore --version"],
  ]) {
    await t.test(label, () => rejectsSiblingCommandSurface(surface));
  }
});

test("section boundaries use rendered headings outside inert Markdown and HTML surfaces", async (t) => {
  for (const [label, injection, commandSurface] of [
    ["comment-hidden heading", "<!--\n## 3. Upgrade a self-hosted install\n-->\n```bash\npg_restore --version\n```", "```bash",],
    ["raw HTML code-contained heading", "<pre>\n## 3. Upgrade a self-hosted install\n</pre>\n```bash\npg_restore --version\n```", "<pre>",],
    ["fenced-code-contained heading", "```text\n## 3. Upgrade a self-hosted install\npg_restore --version\n```", "```text",],
    ["textarea-contained heading", "<textarea>\n## 3. Upgrade a self-hosted install\npg_restore --version\n</textarea>", "<textarea>",],
  ]) {
    await t.test(label, () => {
      const guide = injectedBeforeNextSection(injection);
      const text = guide.toString("utf8");
      const injectionIndex = text.lastIndexOf(injection);
      const failure = checkLocalRestoreSemantics(guide);
      assert.notEqual(failure, null);
      assert.equal(
        failure.line,
        text.slice(0, injectionIndex + injection.indexOf(commandSurface)).split("\n").length,
      );
      assert.doesNotMatch(failure.detail, /section boundaries must be unique and ordered/);
    });
  }
});

test("container prefixes and raw HTML cannot hide executable code surfaces", async (t) => {
  for (const [label, surface] of [
    ["quoted backtick fence", "> ```bash\n> pg_restore --version\n> ```"],
    ["nested quoted tilde fence", "> > ~~~bash\n> > pg_restore --version\n> > ~~~"],
    ["lazy quoted fence continuation", "> ```bash\n> harmless\npg_restore --version\n> ```"],
    ["quoted indentation", ">     pg_restore --version"],
    ["list-contained fence", "- ```bash\n  pg_restore --version\n  ```"],
    ["nested list and quote fence", "1. > ~~~bash\n   > pg_restore --version\n   > ~~~"],
    ["list-contained indentation", "- item\n\n      pg_restore --version"],
    ["list-marker indented code", "-     pg_restore --version"],
    ["raw pre body", "<pre>\npg_restore --version\n</pre>"],
    ["raw textarea body", "<textarea>pg_restore --version</textarea>"],
  ]) {
    await t.test(label, () => rejectsSiblingCommandSurface(surface));
  }
});

test("container-prefix recognition is independently mutation-pinned", () => {
  const { failure } = siblingCommandSurfaceFailure("> ```bash\n> harmless\n> ```");
  assert.match(failure.detail, /documented code surfaces|unsupported executable code surface/);
});

test("comment-looking fence info is still parsed as an executable surface", () => {
  const surface = "```bash <!--\ndropdb conference_os_local\n```";
  const { failure, guide } = siblingCommandSurfaceFailure(surface);
  const openerLine = guide.slice(0, guide.indexOf(surface)).split("\n").length;
  assert.equal(failure.line, openerLine);
  assert.match(failure.detail, /documented code surfaces|unsupported executable code surface/);
  assert.doesNotMatch(failure.detail, /section boundaries|unclosed code fence/);
});

test("type-6 HTML blocks end at a blank line before a following command fence", () => {
  const surface = "<div>\ninert prose\n\n```bash\ndropdb conference_os_local\n```";
  const { failure, guide } = siblingCommandSurfaceFailure(surface);
  const fenceLine = guide.slice(0, guide.indexOf("```bash", guide.indexOf(surface))).split("\n").length;
  assert.equal(failure.line, fenceLine);
  assert.match(failure.detail, /documented code surfaces|unsupported executable code surface/);
  assert.doesNotMatch(failure.detail, /section boundaries/);
});

test("sibling database create and drop semantics fail closed directly and through wrappers", async (t) => {
  for (const [label, command] of [
    ["psql drop", 'psql --command="DROP DATABASE conference_os_local"'],
    ["quote-removed psql drop", 'p\'\'sql --command="DROP DATABASE conference_os_local"'],
    ["psql create", 'psql --command="CREATE DATABASE conference_os_restore_test"'],
    ["psql multiple commands", 'psql --command="DROP DATABASE conference_os_local" --command="SELECT current_database();"',],
    ["psql file alongside select", 'psql --dbname="$LOCAL_LIBPQ_URL" --tuples-only --no-align --command="SELECT 1;" --file=commands.sql',],
    ["psql redirected input alongside select", 'psql --dbname="$LOCAL_LIBPQ_URL" --tuples-only --no-align --command="SELECT 1;" < commands.sql',],
    ["createdb direct", "createdb conference_os_restore_test"],
    ["quote-removed createdb", "create''db conference_os_restore_test"],
    ["createdb wrapped", "bash -c 'createdb conference_os_restore_test'"],
    ["dropdb wrapped", "bash -c 'dropdb conference_os_local'"],
    ["quote-removed dropdb in a later block", "drop''db conference_os_local"],
    ["uppercase dropdb", "DROPDB conference_os_local"],
    ["uppercase path-qualified dropdb", "/usr/bin/DROPDB conference_os_local"],
    ["mixed-case restore", "Pg_ReStOrE --version"],
    ["uppercase psql write", 'PSQL --command="DROP DATABASE conference_os_local"'],
    ["path-qualified psql write", '/usr/bin/psql --command="DROP DATABASE conference_os_local"'],
  ]) {
    await t.test(label, () =>
      rejectsSiblingCommandSurface(`   \`\`\`bash\n   ${command}\n   \`\`\``),
    );
  }
});

test("the restore server URL resolves only the exact approved driver target", () => {
  const previous = 'LOCAL_RESTORE_URL="${DATABASE_URL%conference_os_local}conference_os_restore_test"';
  const pathnameOnly =
    'LOCAL_RESTORE_URL="$(node --input-type=module -e \'const url = new URL(process.env.DATABASE_URL); url.pathname = "/conference_os_restore_test"; process.stdout.write(url.href);\')" || exit 1';
  const guide = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url), "utf8");
  assert.equal(typeof localRestoreContract.resolveLocalRestoreUrl, "function");
  assert.equal(guide.includes(pathnameOnly), false);
  assert.equal(checkLocalRestoreSemantics(Buffer.from(guide)), null);
  const suffixMutation = Buffer.from(guide.replace(restoreUrlAssignment, previous));
  assert.notDeepEqual(suffixMutation, Buffer.from(guide));
  assert.notEqual(checkLocalRestoreSemantics(suffixMutation), null);

  for (const query of ["", "?schema=public"]) {
    assert.equal(
      localRestoreContract.resolveLocalRestoreUrl(
        `postgresql://conference_os:local@127.0.0.1:55432/conference_os_local${query}`,
      ),
      `postgresql://conference_os:local@127.0.0.1:55432/conference_os_restore_test${query}`,
    );
  }

  for (const [label, value] of [
    ["query host", "postgresql://conference_os:local@127.0.0.1:55432/conference_os_local?schema=public&host=203.0.113.10"],
    ["query port", "postgresql://conference_os:local@127.0.0.1:55432/conference_os_local?schema=public&port=5432"],
    ["hostaddr", "postgresql://conference_os:local@127.0.0.1:55432/conference_os_local?hostaddr=203.0.113.10"],
    ["service", "postgresql://conference_os:local@127.0.0.1:55432/conference_os_local?service=other"],
    ["fragment", "postgresql://conference_os:local@127.0.0.1:55432/conference_os_local#other"],
    ["encoded user", "postgresql://conference%5fos:local@127.0.0.1:55432/conference_os_local"],
    ["encoded host", "postgresql://conference_os:local@%31%32%37.0.0.1:55432/conference_os_local"],
    ["encoded database", "postgresql://conference_os:local@127.0.0.1:55432/conference_os_%6cocal"],
    ["authority host", "postgresql://conference_os:local@203.0.113.10:55432/conference_os_local"],
    ["authority port", "postgresql://conference_os:local@127.0.0.1:5432/conference_os_local"],
    ["mixed authority/query", "postgresql://conference_os:local@203.0.113.10:55432/conference_os_local?host=127.0.0.1"],
  ]) {
    assert.throws(() => localRestoreContract.resolveLocalRestoreUrl(value), undefined, label);
  }
});

test("restore, verification, create, and cleanup consumers clear ambient libpq selectors", () => {
  const guide = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url), "utf8");
  const section = guide.slice(
    guide.indexOf("## Upgrade and restore a local install"),
    guide.indexOf("## 3. Upgrade a self-hosted install"),
  );
  assert.equal(section.split(clearedLibpqSelectors).length - 1, 8);

  for (const selector of [
    "PGHOST",
    "PGHOSTADDR",
    "PGPORT",
    "PGDATABASE",
    "PGUSER",
    "PGPASSWORD",
    "PGSERVICE",
    "PGSERVICEFILE",
    "PGOPTIONS",
    "PGSSLMODE",
    "PGTARGETSESSIONATTRS",
    "PGSSLROOTCERT",
  ]) {
    const mutation = section.replaceAll(clearedLibpqSelectors, clearedLibpqSelectors.replace(` ${selector}`, ""));
    assert.notEqual(mutation, section);
    const wholeGuide = Buffer.from(guide.replace(section, mutation));
    const failure = checkLocalRestoreSemantics(wholeGuide);
    assert.notEqual(failure, null, `${selector} removal must fail closed`);
  }
});

test("local pg_restore cannot target the source database", () => {
  const guide = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url));
  const original = guide.toString("utf8");
  const mutated = Buffer.from(
    original.replaceAll(
      'LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test"',
      'LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"',
    ),
  );
  assert.notDeepEqual(mutated, guide, "restore-target mutation must change the guide");
  const partialFailure = checkLocalRestoreContract(mutated, guide);
  const firstChangedLine = original.slice(0, original.indexOf("conference_os_restore_test")).split("\n").length;
  assert.equal(partialFailure?.line, firstChangedLine);
  assert.match(
    partialFailure?.detail ?? "",
    /any edit to the guide requires reviewing and updating the committed copy in the same PR/,
  );
  const failure = checkLocalRestoreContract(mutated, mutated);
  assert.match(failure?.detail ?? "", /^local restore command contract:/);
});

test("local cleanup cannot drop the source database", () => {
  const guide = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url));
  const original = guide.toString("utf8");
  const mutated = Buffer.from(
    original.replace(
      'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1',
      'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_local || exit 1',
    ),
  );
  assert.notDeepEqual(mutated, guide, "cleanup-target mutation must change the guide");
  const partialFailure = checkLocalRestoreContract(mutated, guide);
  const changedLine = original.slice(0, original.indexOf('dropdb --maintenance-db=')).split("\n").length;
  assert.equal(partialFailure?.line, changedLine);
  assert.match(
    partialFailure?.detail ?? "",
    /any edit to the guide requires reviewing and updating the committed copy in the same PR/,
  );
  const failure = checkLocalRestoreContract(mutated, mutated);
  assert.match(failure?.detail ?? "", /^local restore command contract:/);
});

test("source, restore, and cleanup database invariants are pinned directly", () => {
  for (const [before, after, occurrence] of [
    ['LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"', 'LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/not_the_source"', 3,],
    ['LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test"', 'LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/not_the_restore"', 2,],
    ['dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1', 'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" not_the_restore || exit 1',],
  ]) {
    rejectsSemanticMutation(before, after, occurrence);
  }
});

test("all local database URL consumers reject query options that can change effective database selection", async (t) => {
  const restoreUrl =
    'LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test"';
  const sourceUrl =
    'LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"';
  for (const [label, before, after, occurrence] of [
    ["restore dbname override", restoreUrl, `${restoreUrl.slice(0, -1)}?dbname=conference_os_local"`, 2],
    ["restore unmodeled query", restoreUrl, `${restoreUrl.slice(0, -1)}?connect_timeout=1"`, 2],
    ["restore fragment", restoreUrl, `${restoreUrl.slice(0, -1)}#conference_os_local"`, 2],
    ["restore source dbname override", sourceUrl, `${sourceUrl.slice(0, -1)}?dbname=conference_os_restore_test"`, 3,],
    ["cleanup source dbname override", `   ${sourceUrl}\n   test -r "$PGPASSFILE" || exit 1\n   test "$(psql`, `   ${sourceUrl.slice(0, -1)}?dbname=conference_os_restore_test"\n   test -r "$PGPASSFILE" || exit 1\n   test "$(psql`,],
  ]) {
    await t.test(label, () => rejectsSemanticMutation(before, after, occurrence));
  }
});

test("pg_restore accepts only the exact documented argv", async (t) => {
  const command =
    'pg_restore --exit-on-error --no-owner --no-privileges --dbname="$LOCAL_RESTORE_LIBPQ_URL" ../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1';
  for (const [label, replacement] of [
    ["create long option", command.replace(" --no-owner", " --create --no-owner")],
    ["create short option", command.replace(" --no-owner", " -C --no-owner")],
    ["combined short flags", command.replace(" --no-owner", " -On --no-owner")],
    ["long option prefix", command.replace(" --no-owner", " --cre --no-owner")],
    ["unknown option", command.replace(" --no-owner", " --verbose --no-owner")],
    ["duplicate required option", command.replace(" --no-owner", " --exit-on-error --no-owner")],
    ["duplicate database option", command.replace( " ../conference-os-local-backup", ' --dbname="$LOCAL_RESTORE_LIBPQ_URL" ../conference-os-local-backup', ),],
    ["extra archive operand", command.replace(" || exit 1", " second.dump || exit 1")],
    ["missing archive operand", command.replace(" ../conference-os-local-backup/conference-os-before-upgrade.dump", "")],
  ]) {
    await t.test(label, () => rejectsSemanticMutation(command, replacement));
  }
});

test("the governed restore and cleanup blocks reject every additional command or shell construct", async (t) => {
  const restore =
    'pg_restore --exit-on-error --no-owner --no-privileges --dbname="$LOCAL_RESTORE_LIBPQ_URL" ../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1';
  const cleanup =
    'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1';
  for (const [label, before, after] of [
    ["second direct restore", restore, `${restore}\n   ${restore}`],
    ["shell-wrapped restore", restore, `${restore}\n   bash -c 'pg_restore --dbname=conference_os_local archive.dump' || exit 1`,],
    ["second cleanup", cleanup, `${cleanup}\n   ${cleanup}`],
    ["unknown command", restore, `${restore}\n   printf 'restore complete\\n'`],
    ["command substitution", restore, `${restore}\n   RESULT="$(pg_restore --version)"`],
    ["line continuation", restore, `${restore}\n   printf '%s' \\\n     restore`],
    ["redirection", restore, `${restore}\n   printf restore >restore.log`],
    ["shell operator", restore, `${restore}\n   true && false`],
  ]) {
    await t.test(label, () => rejectsSemanticMutation(before, after));
  }
});

test("governed-command mutations fail closed without shell classification", async (t) => {
  const restore =
    'pg_restore --exit-on-error --no-owner --no-privileges --dbname="$LOCAL_RESTORE_LIBPQ_URL" ../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1';
  const next =
    'SOURCE_COMMIT="$EXPECTED_COMMIT" DATABASE_URL="$LOCAL_RESTORE_URL" npx next dev -p 3112 --hostname 127.0.0.1';
  for (const [label, before, after] of [
    ["command substitution", restore, restore.replace("pg_restore", "$(printf pg_restore)")],
    ["redirection", restore, restore.replace(" --exit-on-error", " >restore.log --exit-on-error")],
    ["shell operator", restore, restore.replace(" --exit-on-error", " && true --exit-on-error")],
    ["unknown command", restore, restore.replace("pg_restore", "unknown_restore")],
    ["ANSI-C quoting", restore, restore.replace("pg_restore", () => "$'pg_restore'")],
    ["positional expansion", restore, restore.replace("pg_restore", '"$1"')],
    ["globbing", restore, restore.replace("pg_restore", "pg_*restore")],
    ["tilde expansion", restore, restore.replace("pg_restore", "~/bin/pg_restore")],
    ["wrapper", restore, restore.replace("pg_restore", "env pg_restore")],
    ["interpreter", restore, restore.replace("pg_restore", "python -c pass")],
    ["line continuation", `${restore}\n   ${next}`, `${restore.slice(0, -10)} \\\n   ${next}`, /line continuation/,],
  ]) {
    await t.test(label, () => {
      const failure = checkLocalRestoreSemantics(mutatedGuide(before, after));
      assert.notEqual(failure, null);

    });
  }
});

test("cleanup accepts only the exact documented argv and resolved disposable target", async (t) => {
  const command =
    'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1';
  for (const [label, replacement] of [
    ["unknown cleanup flag", command.replace(" conference_os_restore_test", " --if-exists conference_os_restore_test")],
    ["short cleanup flag", command.replace(" conference_os_restore_test", " -f conference_os_restore_test")],
    ["duplicate maintenance database", command.replace( " conference_os_restore_test", ' --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test', ),],
    ["duplicate cleanup target", command.replace(" || exit 1", " conference_os_restore_test || exit 1")],
    ["extra cleanup target", command.replace(" || exit 1", " conference_os_local || exit 1")],
  ]) {
    await t.test(label, () => rejectsSemanticMutation(command, replacement));
  }
});

test("a large adversarial restore block stays bounded and fails closed", () => {
  const command =
    'pg_restore --exit-on-error --no-owner --no-privileges --dbname="$LOCAL_RESTORE_LIBPQ_URL" ../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1';
  const inertLines = Array.from(
    { length: 40_000 },
    (_, index) => `bash -c 'pg_restore --dbname=conference_os_local archive-${index}.dump' || exit 1`,
  );
  const failure = checkLocalRestoreSemantics(
    mutatedGuide(command, `${command}\n   ${inertLines.join("\n   ")}`),
  );
  assert.equal(
    failure?.detail,
    "local restore command contract: guide exceeds the 2 MiB semantic-input limit",
  );
});

test("documented database identities are derived from the rendered guide", async (t) => {
  assert.equal(
    checkLocalRestoreSemantics(
      readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url)),
    ),
    null,
  );
  for (const [label, before, after] of [
    ["driver user", "conference_os(?::[^@/?#]*)?@", "other_user(?::[^@/?#]*)?@"],
    ["driver host", "@127\\.0\\.0\\.1:55432", "@localhost:55432"],
    ["driver port", "@127\\.0\\.0\\.1:55432", "@127\\.0\\.0\\.1:5432"],
    ["driver source database", "55432\\/conference_os_local", "55432\\/other_source"],
    ["driver restore database", 'url.pathname = `/${RESTORE_DATABASE}`', 'url.pathname = "/other_restore"'],
    ["driver allowed query", "(?:\\?schema=public)?$", "(?:\\?schema=other)?$"],
  ]) {
    await t.test(label, () => {
      const implementation = readFileSync(new URL("./lib/local-restore-contract.mjs", import.meta.url), "utf8");
      assert.ok(implementation.includes(before));
      const changed = implementation.replace(before, () => after);
      assert.notEqual(changed, implementation);
      // The documented command imports this exact export, so altered target
      // conditions cannot leave a separate checker-side validator green.
      return importMutant(changed).then((mutant) => {
        assert.throws(() => assert.equal(mutant.resolveLocalRestoreUrl("postgresql://conference_os:local@127.0.0.1:55432/conference_os_local?schema=public"), "postgresql://conference_os:local@127.0.0.1:55432/conference_os_restore_test?schema=public"));
      });
    });
  }
});

test("the driver identity query normalizes the server address before comparison", () => {
  const guide = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url), "utf8");
  assert.match(guide, /host\(inet_server_addr\(\)\) AS hostname/);
  rejectsSemanticMutation(
    "host(inet_server_addr()) AS hostname",
    "inet_server_addr()::text AS hostname",
  );
});

test("ordinary governed-command typos fail closed", async (t) => {
  for (const [label, before, after] of [
    ["expected commit typo", 'EXPECTED_COMMIT="$(git rev-parse HEAD)" || exit 1', 'EXPECTED_COMMIT="$(git rev-parse HEAd)" || exit 1', /expected commit assignment must use git rev-parse HEAD/,],
    ["createdb guard typo", "WHERE datname = 'conference_os_restore_test'", "WHERE datnme = 'conference_os_restore_test'", /restore database existence guard must query the exact disposable target/,],
    ["status pipeline typo", ".commitSha == $expected", ".commitSh == $expected", /status check must compare commitSha to the expected commit/,],
  ]) {
    await t.test(label, () => {
      const failure = checkLocalRestoreSemantics(mutatedGuide(before, after));
      assert.notEqual(failure, null);
    });
  }
});

test("the whole-guide byte limit is enforced before rendered-surface collection", () => {
  const guide = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url), "utf8");
  const limit = 2 * 1024 * 1024;
  const padding = "x".repeat(limit - Buffer.byteLength(guide) - 1);
  const boundary = Buffer.from(`${padding}\n${guide}`);
  assert.equal(boundary.length, limit);
  assert.equal(checkLocalRestoreSemantics(boundary), null);

  const over = Buffer.concat([boundary, Buffer.from("x")]);
  assert.equal(over.length, limit + 1);
  assert.equal(
    checkLocalRestoreSemantics(over)?.detail,
    "local restore command contract: guide exceeds the 2 MiB semantic-input limit",
  );
});

test("semantic safety does not depend on a second complete command transcript", () => {
  const implementation = readFileSync(
    new URL("./lib/local-restore-contract.mjs", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(implementation, /EXPECTED_CODE_BLOCKS/);
  rejectsSemanticMutation(
    'createdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1',
    'createdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_local || exit 1',
  );
  rejectsSemanticMutation(
    'LIMIT 1;")" = \'Ada Attendee\' || exit 1',
    'LIMIT 1; DROP DATABASE conference_os_local;")" = \'Ada Attendee\' || exit 1',
  );
});

test("CommonMark list continuation prose stays inert while list code fails closed", async (t) => {
  for (const [label, prose] of [
    ["wrapped list prose", "- This is prose that wraps\n    across an indented continuation."],
    ["blank-separated list paragraph", "- This is prose.\n\n  This remains list prose."],
    ["quoted list continuation", "> - This is prose that wraps\n>   across a quoted continuation."],
  ]) {
    await t.test(label, () => {
      const changed = mutatedGuide(cleanupFence, `${prose}\n\n${cleanupFence}`);
      assert.equal(checkLocalRestoreSemantics(changed), null);
    });
  }

  for (const [label, surface] of [
    ["list indented command", "- This is prose.\n\n      pg_restore --version"],
    ["quoted list indented command", "> - This is prose.\n>\n>       pg_restore --version"],
  ]) {
    await t.test(label, () => rejectsSiblingCommandSurface(surface));
  }
});

test("inline and indented comment openers cannot swallow later rendered code", async (t) => {
  for (const opener of ["Notes <!--", "    <!--", "\t<!--", "> Notes <!--", "- Notes <!--"]) {
    for (const surface of ["```bash\npg_restore --version\n```", "    pg_restore --version"]) {
      await t.test(`${JSON.stringify(opener)} before ${surface.startsWith("`") ? "fence" : "indent"}`, () => {
        const code = opener.startsWith("-") ? surface.replace(/^/gm, "  ") : surface;
        rejectsSiblingCommandSurface(`${opener}\n\n${code}\n\n-->`);
      });
    }
  }
});

test("list paragraph interruptions use display columns and retain code surfaces", async (t) => {
  for (const [label, prefix, continuation] of [
    ["bullet", "- prose", "  "],
    ["ordered", "10. prose", "    "],
    ["tab continuation", "- prose", "\t"],
    ["space tab continuation", "- prose", " \t"],
    ["tab marker padding", "-\tprose", "\t"],
    ["quoted nested list", "> - outer\n>   - inner", ">     "],
    ["quoted nested tab", "> - outer\n>   - inner", ">\t\t"],
  ]) {
    await t.test(`${label} prose`, () => {
      assert.equal(checkLocalRestoreSemantics(guideWithSiblingCommandSurface(`${prefix}\n${continuation}continued prose`)), null);
    });
    for (const [kind, lines] of [
      ["backtick", ["```bash", "pg_restore --version", "```"]],
      ["tilde", ["~~~bash", "pg_restore --version", "~~~"]],
      ["pre", ["<pre>", "pg_restore --version", "</pre>"]],
      ["textarea", ["<textarea>", "pg_restore --version", "</textarea>"]],
    ]) {
      await t.test(`${label} ${kind}`, () => {
        rejectsSiblingCommandSurface(`${prefix}\n${lines.map((line) => continuation + line).join("\n")}`);
      });
    }
  }
  for (const prefix of ["- prose\n\n\t  ", "> - outer\n>   - inner\n>\n>\t\t\t"]) {
    await t.test(`indented code ${JSON.stringify(prefix)}`, () => rejectsSiblingCommandSurface(`${prefix}pg_restore --version`));
  }
});

const hiddenHeadingBlocks = [
  ["script", "<script>", "</script>"],
  ["style", "<style>", "</style>"],
  ["processing instruction", "<?inert", "?>"],
  ["declaration", "<!INERT", ">"],
  ["CDATA", "<![CDATA[", "]]>"],
  ["type-6 closing tag", "</div>", ""],
  ["type-6 same-line close", "<div></div>", ""],
  ["type-7 custom tag", '<inert-element label="example">', ""],
];

test("all raw HTML block types keep hidden headings out of section boundaries", async (t) => {
  for (const [label, open, close] of hiddenHeadingBlocks) {
    await t.test(label, () => {
      const hidden = `${open}\n## 3. Upgrade a self-hosted install\n${close}\n`;
      assert.equal(checkLocalRestoreSemantics(injectedBeforeNextSection(hidden)), null);
      const guide = injectedBeforeNextSection(`${hidden}\n\n\`\`\`bash\npg_restore --version\n\`\`\``);
      const failure = checkLocalRestoreSemantics(guide);
      assert.notEqual(failure, null);
      const text = guide.toString("utf8");
      assert.equal(failure.line, text.slice(0, text.indexOf("```bash", text.indexOf(hidden))).split("\n").length);
      assert.doesNotMatch(failure.detail, /section boundaries/);
    });
  }
});

test("driver validation requires an intact single shell word and the exact regex language", async (t) => {
  const regex = "^postgresql:\\/\\/conference_os(?::[^@/?#]*)?@127\\.0\\.0\\.1:55432\\/conference_os_local(?:\\?schema=public)?$";
  for (const [label, replacement] of [
    ["quoted alternation", `${regex}|'; inert_command; '`],
    ["quote escape", `${regex}|'\\''`],
    ["extra argument", `${regex}|' extra '`],
    ["sample-passing alternation", `${regex}|^inert_unapproved$`],
  ]) {
    await t.test(label, () => rejectsSemanticMutation(restoreUrlAssignment, restoreUrlAssignment.replace("resolveLocalRestoreUrl(process.env.DATABASE_URL)", () => replacement)));
  }
});

test("libpq selectors reject raw path and delimiter ambiguity before URL normalization", async (t) => {
  const source = 'LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"';
  for (const [label, path] of [
    ["dot segment", "/other/../conference_os_local"],
    ["encoded dot segment", "/other/%2e%2e/conference_os_local"],
    ["bare fragment", "/conference_os_local#"],
    ["bare query", "/conference_os_local?"],
    ["encoded database", "/conference_os_%6cocal"],
    ["double encoding", "/conference_os_%256cocal"],
    ["encoded separator", "/other%2f..%2fconference_os_local"],
    ["unexpected query", "/conference_os_local?schema=public"],
  ]) {
    await t.test(label, () => rejectsSemanticMutation(source, source.replace("/conference_os_local", path)));
  }
  for (const authority of ["conference_os@127.0.0.1:055432", "conference_os:@127.0.0.1:55432", "conference_os@127.1:55432", "conference_os@2130706433:55432"]) {
    await t.test(`authority ${authority.split("@")[1]}`, () => rejectsSemanticMutation(source, source.replace("conference_os@127.0.0.1:55432", authority)));
  }
});

test("round-six parser branches are independently mutation-proven with inert strings", async (t) => {
  const implementation = readFileSync(new URL("./lib/local-restore-contract.mjs", import.meta.url), "utf8");
  const input = mutatedGuide('LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"', 'LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/other/../conference_os_local"');
  await t.test("normalized libpq path", async () => {
    const mutant = await importMutant(implementation.replace("const pathname = raw[2];", "const pathname = new URL(urlValue).pathname;"));
    assert.notEqual(checkLocalRestoreSemantics(input), null);
    assert.equal(mutant.checkLocalRestoreSemantics(input), null);
  });
});

test("container nesting is bounded before continuation scanning", () => {
  assert.equal(checkLocalRestoreSemantics(guideWithSiblingCommandSurface(`${"- ".repeat(64)}inert prose`)), null);
  const failure = checkLocalRestoreSemantics(guideWithSiblingCommandSurface(`${"- ".repeat(65)}inert prose\n\n`));
  assert.match(failure?.detail ?? "", /Markdown container nesting exceeds 64 levels/);
});

// Round seven: no documented command is executed; only fixture text and pure validators.
test("round-seven environment reloads fail closed before application and Prisma phases", () => {
  assert.equal(typeof localRestoreContract.assertLocalEnvironmentText, "function");
  for (const selector of ["PGOPTIONS", "PGSSLMODE"]) {
    assert.throws(() => localRestoreContract.assertLocalEnvironmentText(`${selector}=inert`));
  }
  localRestoreContract.assertLocalEnvironmentText("NEXT_PUBLIC_APP_URL=http://localhost:3111");
});
test("round-seven libpq restore identity is independent of the driver identity", () => {
  const guide = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url), "utf8");
  assert.match(guide, /psql --no-psqlrc --dbname="\$LOCAL_RESTORE_LIBPQ_URL"/);
});
test("round-seven documented driver validation calls the authoritative bounded validator", () => {
  const guide = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url), "utf8");
  assert.match(guide, /import \{ resolveLocalRestoreUrl \} from/);
});
test("round-seven selector inventory covers TLS GSS service and timeout controls", () => {
  for (const name of ["PGSSLCERT", "PGSSLKEY", "PGSSLCRL", "PGREQUIRESSL", "PGGSSENCMODE", "PGSSLNEGOTIATION", "PGCHANNELBINDING", "PGREQUIREAUTH", "PGSYSCONFDIR", "PGCONNECT_TIMEOUT"]) {
    assert.ok(localRestoreContract.LIBPQ_SELECTORS?.includes(name), name);
  }
});
test("round-seven both documentation entry points share the governed fence parser", () => {
  const front = readFileSync(new URL("./check-front-door-docs.mjs", import.meta.url), "utf8");
  const local = readFileSync(new URL("./lib/local-restore-contract.mjs", import.meta.url), "utf8");
  assert.match(front, /from ['"]\.\/lib\/markdown-surfaces.mjs['"]/);
  assert.match(local, /from ['"]\.\/markdown-surfaces.mjs['"]/);
});
test("round-seven role rejection does not depend on shell diagnostic classification", () => {
  const implementation = readFileSync(new URL("./lib/local-restore-contract.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(implementation, /unsupportedSyntaxDiagnostic/);
});

test("round-seven reload isolation, inventory, and independent identity have inert removal proofs", async () => {
  const guide = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url), "utf8");
  const { CHECK_ENV_FILES, LIBPQ_SELECTORS, assertLocalEnvironmentText, assertLocalEnvironment } = localRestoreContract;
  for (const selector of LIBPQ_SELECTORS) {
    assert.throws(() => assertLocalEnvironmentText(`export ${selector}="inert"`));
    assert.throws(() => assertLocalEnvironment({ [selector]: "" }));
    if (LIBPQ_SELECTORS.includes(selector)) rejectsSemanticMutation(clearedLibpqSelectors, clearedLibpqSelectors.split(" ").filter((key) => key !== selector).join(" "));
  }
  assertLocalEnvironmentText('PGPASSFILE="/inert/private-file"\nNEXT_PUBLIC_APP_URL=http://localhost:3111');
  for (let occurrence = 1; occurrence <= 6; occurrence++) rejectsSemanticMutation(`   ${CHECK_ENV_FILES}\n`, "", occurrence);
  for (const mode of [".development", ".production", ".test", ".local"]) rejectsSemanticMutation(CHECK_ENV_FILES, CHECK_ENV_FILES.replace(`"${mode}"`, '".unused"'));
  const identity = guide.split("\n").find((line) => line.includes("psql --no-psqlrc --dbname=\"$LOCAL_RESTORE_LIBPQ_URL\""));
  for (const [before, after] of [[identity, "   true"], [identity, identity.replace("$LOCAL_RESTORE_LIBPQ_URL", "$LOCAL_RESTORE_URL")], [identity, identity.replace("host(inet_server_addr())", "inet_server_addr()::text")], [identity, identity.replace("|55432", "|5432")]]) rejectsSemanticMutation(before, after);
  for (const suffix of ["?host=203.0.113.10", "?sslmode=require"]) rejectsSemanticMutation('55432/conference_os_restore_test"', `55432/conference_os_restore_test${suffix}"`, 2);
  rejectsSemanticMutation('LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test"', 'LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@203.0.113.10:55432/conference_os_restore_test"', 2);
  const implementation = readFileSync(new URL("./lib/local-restore-contract.mjs", import.meta.url), "utf8");
  const mutant = await importMutant(implementation.replace("LIBPQ_SELECTOR_SET.has(key)", "false"));
  const removed = await importMutant(implementation.replace("PGSSLCERT PGSSLKEY", "PGSSLKEY"));
  assert.ok(LIBPQ_SELECTORS.includes("PGSSLCERT"));
  assert.equal(removed.LIBPQ_SELECTORS.includes("PGSSLCERT"), false);
  for (const environment of [{ NODE_ENV: "other" }, { DOTENV_CONFIG_PATH: "inert" }, { DOTENV_CONFIG_OVERRIDE: "true" }]) assert.throws(() => assertLocalEnvironment(environment));
  assert.throws(() => assertLocalEnvironmentText("PGOPTIONS=inert"));
  assert.doesNotThrow(() => mutant.assertLocalEnvironmentText("PGOPTIONS=inert"));
  assert.throws(() => localRestoreContract.resolveLocalRestoreUrl("x".repeat(8193)));
  assert.throws(() => assertLocalEnvironmentText("x".repeat(2 * 1024 * 1024 + 1)));
});

test("round-nine inherited environment rejects only explicit libpq selectors with bounded key-only diagnostics", () => {
  const { assertLocalEnvironment } = localRestoreContract;
  for (const selector of [
    "PGHOST",
    "PGSERVICEFILE",
    "PGOPTIONS",
    "PGSSLMODE",
    "PGCONNECT_TIMEOUT",
    "PGCLIENTENCODING",
  ]) {
    const privateValue = `private-value-for-${selector}`;
    assert.throws(
      () => assertLocalEnvironment({ [selector]: privateValue }),
      (error) => {
        assert.equal(error.message, `local environment contains libpq selectors: ${selector}`);
        assert.doesNotMatch(error.message, /private-value/);
        return true;
      },
    );
  }

  for (const unrelated of ["PGDATA", "PG_COLOR", "PGBIN"]) {
    assert.doesNotThrow(() => assertLocalEnvironment({ [unrelated]: "inert" }), unrelated);
  }

  const selectors = { PGUSER: "private-value-for-user", PGHOST: "private-value-for-host", PGSSLMODE: "private-value-for-mode" };
  assert.throws(
    () => assertLocalEnvironment(selectors),
    (error) => {
      assert.equal(error.message, "local environment contains libpq selectors: PGHOST, PGSSLMODE, PGUSER");
      assert.doesNotMatch(error.message, /private-value/);
      return true;
    },
  );
  assert.throws(
    () => assertLocalEnvironment(Object.fromEntries(Object.entries(selectors).reverse())),
    { message: "local environment contains libpq selectors: PGHOST, PGSSLMODE, PGUSER" },
  );
});

test("round-nine every safety-critical psql invocation disables user startup files", () => {
  const guide = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url), "utf8");
  const reviewed = readFileSync(new URL(`../${LOCAL_RESTORE_REVIEWED_COPY}`, import.meta.url), "utf8");
  assert.equal(guide, reviewed, "the authoritative guide and reviewed fixture must remain byte-identical");
  const procedure = guide.match(/## Upgrade and restore a local install([\s\S]*?)## 3\. Upgrade a self-hosted install/)?.[1];
  assert.ok(procedure);
  const safetyCriticalPsql = procedure.split("\n").filter((line) => line.includes("psql "));
  assert.equal(safetyCriticalPsql.length, 5);
  for (const line of safetyCriticalPsql) assert.match(line, /psql --no-psqlrc --dbname=/);
  for (let occurrence = 1; occurrence <= safetyCriticalPsql.length; occurrence += 1) {
    rejectsSemanticMutation("psql --no-psqlrc", "psql", occurrence);
  }
});

test("round-nine one dependency-free exported byte bound governs all semantic consumers", async () => {
  const boundsUrl = new URL("./lib/input-bounds.mjs", import.meta.url);
  const { MAX_SEMANTIC_INPUT_BYTES } = await import(boundsUrl);
  const { parseMarkdown } = await import("./lib/markdown-surfaces.mjs");
  const contractSource = readFileSync(new URL("./lib/local-restore-contract.mjs", import.meta.url), "utf8");
  const markdownSource = readFileSync(new URL("./lib/markdown-surfaces.mjs", import.meta.url), "utf8");
  const boundsSource = readFileSync(boundsUrl, "utf8");

  assert.equal(MAX_SEMANTIC_INPUT_BYTES, 2 * 1024 * 1024);
  assert.doesNotMatch(boundsSource, /^import /m, "the shared bound must remain dependency-free");
  for (const source of [contractSource, markdownSource]) {
    assert.match(source, /from ["']\.\/input-bounds\.mjs["']/);
    assert.doesNotMatch(source, /2\s*\*\s*1024\s*\*\s*1024/);
  }

  const atLimit = "x".repeat(MAX_SEMANTIC_INPUT_BYTES);
  assert.doesNotThrow(() => localRestoreContract.assertLocalEnvironmentText(atLimit));
  assert.throws(
    () => localRestoreContract.assertLocalEnvironmentText(`${atLimit}x`),
    { message: "environment input exceeds 2 MiB" },
  );
  assert.doesNotThrow(() => parseMarkdown(atLimit));
  assert.throws(() => parseMarkdown(`${atLimit}x`), { message: "Markdown exceeds 2 MiB" });
  assert.notEqual(
    checkLocalRestoreSemantics(Buffer.alloc(MAX_SEMANTIC_INPUT_BYTES))?.detail,
    "local restore command contract: guide exceeds the 2 MiB semantic-input limit",
  );
  assert.equal(
    checkLocalRestoreSemantics(Buffer.alloc(MAX_SEMANTIC_INPUT_BYTES + 1))?.detail,
    "local restore command contract: guide exceeds the 2 MiB semantic-input limit",
  );
});

test("shared parser and role enforcement mutations retain every earlier negative boundary", async (t) => {
  const parser = readFileSync(new URL("./lib/markdown-surfaces.mjs", import.meta.url), "utf8");
  const contract = readFileSync(new URL("./lib/local-restore-contract.mjs", import.meta.url), "utf8");
  const front = readFileSync(new URL("./check-front-door-docs.mjs", import.meta.url), "utf8");
  const guide = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url));
  const cases = [
    ["substring comment opening", parser.replace("if (!/^ {0,3}</.test(line)) return null;", "if (!line.includes('<')) return null;").replace("body.startsWith('<!--')", "body.includes('<!--')"), guideWithSiblingCommandSurface("Notes <!--\n\n```bash\npg_restore --version\n```\n\n-->"), false],
    ["list paragraph short circuit", parser.replace("    let surfaceLine =", "    if (paragraphOpen && stack.length && line.trim()) { states.push({}); continue; }\n    let surfaceLine ="), guideWithSiblingCommandSurface("- prose\n  ~~~bash\n  pg_restore --version\n  ~~~"), false],
    ["heading inside raw HTML", parser.replace("    if (htmlEnd) {", '    if (htmlEnd) {\n      if (raw.startsWith("## ")) headings.push({ index: lineIndex, text: raw.slice(3) });'), injectedBeforeNextSection("<script>\n## 3. Upgrade a self-hosted install\n</script>"), true],
    ["separator ends paragraph", parser.replaceAll(" || !paragraphOpen", ""), guideWithSiblingCommandSurface("- paragraph\n  ---\n      pg_restore --version"), false],
    ["setext heading uniqueness", parser.replace("else if (underline && headingParagraph.length", "else if (false && headingParagraph.length"), mutatedGuide("## Upgrade and restore a local install", "Upgrade and restore a local install\n---\n\n```bash\npg_restore --version\n```\n\n## Upgrade and restore a local install"), false],
    ["shared tilde fence", parser.replace("const opening = fenceMarker(surfaceLine, 0);", 'const opening = surfaceLine.trimStart().startsWith("~~~") ? null : fenceMarker(surfaceLine, 0);'), guideWithSiblingCommandSurface("~~~bash\npg_restore --version\n~~~"), false],
  ];
  for (const [label, source, input, valid] of cases) await t.test(label, async () => {
    assert.notEqual(source, parser);
    const parserUrl = moduleUrl(source, new URL("./lib/markdown-surfaces.mjs", import.meta.url));
    const contractUrl = moduleUrl(contract.replace('from "dotenv"', `from "${import.meta.resolve("dotenv")}"`), new URL("./lib/local-restore-contract.mjs", import.meta.url), { "./markdown-surfaces.mjs": parserUrl });
    const mutant = await import(contractUrl);
    assert.equal(checkLocalRestoreSemantics(input) === null, valid);
    assert.equal(mutant.checkLocalRestoreSemantics(input) === null, !valid);
    assert.equal(mutant.checkLocalRestoreSemantics(guide), null);
    if (label === "shared tilde fence") {
      const changedFront = await import(moduleUrl(front, new URL("./check-front-door-docs.mjs", import.meta.url), { "./lib/markdown-surfaces.mjs": parserUrl, "./lib/local-restore-contract.mjs": contractUrl }));
      const overrides = new Map([[LOCAL_RESTORE_GUIDE, input], [LOCAL_RESTORE_REVIEWED_COPY, input]]);
      for (const name of ["checkDocumentation", "checkOperationalDocContracts"]) {
        const real = { checkDocumentation, checkOperationalDocContracts }[name];
        assert.equal(contractViolations(real(root, { readFile: injectedReadFile(overrides) })).length, 1);
        assert.equal(contractViolations(changedFront[name](root, { readFile: injectedReadFile(overrides) })).length, 0);
      }
    }
  });
  await t.test("unmodeled shell word and sample-only regex", async () => {
    const mutant = await importMutant(contract.replace('if (Object.hasOwn(exact, role))', 'if (role === "driver-url") return true;\n  if (Object.hasOwn(exact, role))'));
    for (const script of ["'; inert_command; '", "^inert_unapproved$", "' extra '"]) {
      const input = mutatedGuide(restoreUrlAssignment, restoreUrlAssignment.replace("resolveLocalRestoreUrl(process.env.DATABASE_URL)", () => script));
      assert.notEqual(checkLocalRestoreSemantics(input), null);
      assert.equal(mutant.checkLocalRestoreSemantics(input), null);
    }
  });
});

test("exact-head review: list separators cannot hide subsequent indented code", () => {
  for (const separator of ["---", "***", "___", "==="]) {
    rejectsSiblingCommandSurface(`- paragraph\n  ${separator}\n      pg_restore --version`);
    rejectsSiblingCommandSurface(`> - paragraph\n>   ${separator}\n>       pg_restore --version`);
  }
});

test("round-eight list-marker fences expose governed commands with or without a closer", () => {
  for (const [label, surface] of [
    ["omitted closer", "- ```bash\n  dropdb conference_os_local"],
    ["content-column closer", "- ```bash\n  dropdb conference_os_local\n  ```"],
    ["later marker closer", "- ```bash\n  dropdb conference_os_local\n- ```"],
  ]) {
    const failure = checkLocalRestoreSemantics(guideWithSiblingCommandSurface(surface));
    assert.notEqual(failure, null, label);
    assert.match(failure.detail, /^local restore command contract:/);
  }
  assert.equal(checkLocalRestoreSemantics(guideWithSiblingCommandSurface("- inert prose\n  continued prose")), null);
});

test("round-eight thematic-break precedence retains parent-relative code", () => {
  for (const separator of ["- - -", "* * *", "-\t-\t-"]) {
    rejectsSiblingCommandSurface(`- paragraph\n  ${separator}\n      dropdb conference_os_local`);
  }
  assert.equal(
    checkLocalRestoreSemantics(guideWithSiblingCommandSurface("- paragraph\n  + + +\n      dropdb conference_os_local")),
    null,
  );
});

test("round-eight container-aware classifications are mutation-proven", async () => {
  const parser = readFileSync(new URL("./lib/markdown-surfaces.mjs", import.meta.url), "utf8");
  const rawFence = parser.replace("const opening = fenceMarker(surfaceLine, 0);", "const opening = fenceMarker(line, base);");
  const listFirst = parser.replace("const thematicAtContainer = activeLine != null && isThematicBreak(activeLine);", "const thematicAtContainer = false;");
  const unicodeTrim = parser
    .replace('text: line.replace(/^[ \\t]*/, "").replace(/[ \\t]*$/, "")', "text: line.trim()")
    .replace("/^ {0,3}(?:=+|-+)[ \\t]*$/.test(surfaceLine)", "/^ {0,3}(?:=+|-+)[ \\t]*$/.test(surfaceLine.trimStart())");
  assert.notEqual(rawFence, parser);
  assert.notEqual(listFirst, parser);
  assert.notEqual(unicodeTrim, parser);
  const rawFenceChecker = await checkerWithParser(rawFence);
  const listFirstChecker = await checkerWithParser(listFirst);
  const unicodeTrimChecker = await checkerWithParser(unicodeTrim);
  const fenceInput = guideWithSiblingCommandSurface("- ```bash\n  dropdb conference_os_local");
  const thematicInput = guideWithSiblingCommandSurface("- paragraph\n  - - -\n      dropdb conference_os_local");
  const boundaryInput = mutatedGuide(
    "## 3. Upgrade a self-hosted install",
    "\u00a03. Upgrade a self-hosted install\n    ---\n\n```bash\ndropdb conference_os_local\n```",
  );
  assert.notEqual(checkLocalRestoreSemantics(fenceInput), null);
  assert.equal(rawFenceChecker.checkLocalRestoreSemantics(fenceInput), null);
  assert.notEqual(checkLocalRestoreSemantics(thematicInput), null);
  assert.equal(listFirstChecker.checkLocalRestoreSemantics(thematicInput), null);
  assert.notEqual(checkLocalRestoreSemantics(boundaryInput), null);
  assert.equal(unicodeTrimChecker.checkLocalRestoreSemantics(boundaryInput), null);
});

test("exact-head review: setext section boundaries participate in uniqueness", () => {
  const title = "Upgrade and restore a local install";
  const changed = mutatedGuide(`## ${title}`, `${title}\n---\n\n\`\`\`bash\npg_restore --version\n\`\`\`\n\n## ${title}`);
  assert.notEqual(checkLocalRestoreSemantics(changed), null);
  assert.equal(checkLocalRestoreSemantics(mutatedGuide(`## ${title}`, `${title}\n---`)), null);
});

test("round-ten HTML descendants are rejected through both exported checks", () => {
  for (const tag of ["pre", "textarea", "xmp", "listing"]) {
    for (const surface of [`<div><${tag}>dropdb conference_os_local</${tag}></div>`, `<div>\n<section>\n<${tag}>\ndropdb conference_os_local\n</${tag}>\n</section>\n</div>`]) {
      const input = guideWithSiblingCommandSurface(surface);
      assert.notEqual(checkLocalRestoreSemantics(input), null, surface);
      assert.notEqual(checkLocalRestoreContract(input, input), null, surface);
      const overrides = new Map([[LOCAL_RESTORE_GUIDE, input], [LOCAL_RESTORE_REVIEWED_COPY, input]]);
      for (const run of [checkDocumentation, checkOperationalDocContracts]) {
        assert.equal(contractViolations(run(root, { readFile: injectedReadFile(overrides) })).length, 1, surface);
      }
    }
  }
  const boundary = guideWithSiblingCommandSurface('<div><script>\n\ninert </script>\n\n<div><pre>dropdb conference_os_local</pre></div>');
  assert.notEqual(checkLocalRestoreSemantics(boundary), null);
  assert.notEqual(checkLocalRestoreContract(boundary, boundary), null);
  const closingTag = guideWithSiblingCommandSurface('<div><script>inert</script data-inert><pre>dropdb conference_os_local</pre></div>');
  assert.notEqual(checkLocalRestoreSemantics(closingTag), null);
  assert.notEqual(checkLocalRestoreContract(closingTag, closingTag), null);
});

test("round-ten ledger phase independently requires selector clearing and environment checks", () => {
  const guide = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url), "utf8");
  const ledger = '   DATABASE_URL="$DATABASE_URL" node --input-type=module -e \'import { connectAndApplyLedgerRenames }';
  const guards = `   ${clearedLibpqSelectors}\n   ${localRestoreContract.CHECK_ENV_FILES}\n   unset DATABASE_URL\n   set -a\n   . ./.env || { set +a; exit 1; }\n   set +a\n   ${clearedLibpqSelectors}\n   ${localRestoreContract.CHECK_ENV_FILES}\n   test -n "\${DATABASE_URL:-}" || exit 1\n   ${localRestoreContract.CHECK_LOCAL_SOURCE}\n`;
  const safe = guide.includes(guards + ledger) ? guide : guide.replace(ledger, guards + ledger);
  for (const guard of [`   ${clearedLibpqSelectors}\n`, `   ${localRestoreContract.CHECK_ENV_FILES}\n`]) {
    const input = Buffer.from(safe.replace(guards + ledger, guards.replace(guard, "") + ledger));
    assert.notEqual(checkLocalRestoreSemantics(input), null);
    assert.notEqual(checkLocalRestoreContract(input, input), null);
  }
  const unsafe = Buffer.from(safe.replace(guards + ledger, ledger));
  assert.notEqual(checkLocalRestoreSemantics(unsafe), null);
  assert.equal(checkLocalRestoreSemantics(Buffer.from(safe)), null);
  assert.equal(checkLocalRestoreContract(Buffer.from(safe), Buffer.from(safe)), null);
});

test("round-ten ledger pg configuration blocks ambient options without connecting", async () => {
  const { default: pg } = await import("pg");
  const { connectAndApplyLedgerRenames } = await import("./migration-ledger-renames.mjs");
  const prior = process.env.PGOPTIONS;
  process.env.PGOPTIONS = "-c search_path=inert_schema";
  try {
    for (const suffix of ["", "?options=", "?options=-c%20search_path%3Dpublic", "?options=inert&options=", "?options=&options=-c%20search_path%3Dpublic"]) {
      let parameters;
      class ConfigOnlyClient {
        constructor(config) { parameters = new pg.Client(config).connectionParameters; }
        async connect() { throw new Error("inert config-only stop"); }
        async end() {}
      }
      await assert.rejects(connectAndApplyLedgerRenames(`postgresql://conference_os@127.0.0.1:55432/conference_os_local${suffix}`, { Client: ConfigOnlyClient }));
      if (suffix.includes("public") || suffix.includes("inert")) {
        assert.equal(parameters, undefined, "unsupported URL options must fail before client construction");
        continue;
      }
      assert.equal(parameters.options, " ");
      assert.equal(parameters.host, "127.0.0.1");
      assert.equal(parameters.database, "conference_os_local");
      assert.equal(parameters.ssl, false);
    }
  } finally {
    if (prior === undefined) delete process.env.PGOPTIONS;
    else process.env.PGOPTIONS = prior;
  }
});

test("round-ten HTML extraction preserves comments, quoted attributes and top-level controls", async () => {
  const { parseMarkdown } = await import("./lib/markdown-surfaces.mjs");
  for (const surface of ['<div><!-- <pre>inert</pre> --></div>', '<div>\n<!--\n<textarea>inert</textarea>\n-->\n</div>', '<!-- <div><pre>inert</pre></div> -->', '<div title="<pre>inert</pre>"></div>']) {
    const input = guideWithSiblingCommandSurface(surface);
    assert.equal(checkLocalRestoreSemantics(input), null, surface);
    assert.equal(checkLocalRestoreContract(input, input), null, surface);
  }
  for (const surface of ['<pre>inert</pre>', '<textarea>inert</textarea>', '<div><!-- <pre>hidden</pre> --><PRE>inert</PRE></div>', '<div>\n<pre\n title="inert">inert</pre>\n</div>']) {
    const input = guideWithSiblingCommandSurface(surface);
    assert.notEqual(checkLocalRestoreSemantics(input), null, surface);
    assert.notEqual(checkLocalRestoreContract(input, input), null, surface);
  }
  assert.deepEqual(parseMarkdown('<div><pre>one</pre><textarea>two</textarea>\n<xmp>three</xmp><listing>four</listing></div>').blocks.map(({ start, kind }) => [start, kind]), [[1, 'html'], [1, 'html'], [2, 'html'], [2, 'html']]);
});

test("round-ten descendant extraction and phase-two roles are independently mutation-proven", async () => {
  const parser = readFileSync(new URL("./lib/markdown-surfaces.mjs", import.meta.url), "utf8");
  const removed = parser.replace('if (executable && !topLevel.delete(line + 1))', 'if (false && !topLevel.delete(line + 1))');
  assert.notEqual(removed, parser);
  const mutant = await checkerWithParser(removed);
  const input = guideWithSiblingCommandSurface('<div>\n<pre>dropdb conference_os_local</pre>\n</div>');
  for (const name of ["checkLocalRestoreSemantics", "checkLocalRestoreContract"]) {
    assert.notEqual(localRestoreContract[name](input, input), null);
    assert.equal(mutant[name](input, input), null);
  }
  const source = readFileSync(new URL("./lib/local-restore-contract.mjs", import.meta.url), "utf8");
  const role = '["clear-libpq", "environment-files", "unset-database-url",';
  assert.equal(source.includes(role), true);
  const roleMutant = await importMutant(source.replace(role, '["environment-files", "unset-database-url",'));
  const guide = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url));
  const phase = guide.toString().indexOf('4. Clear ambient');
  const index = guide.toString().indexOf(`   ${clearedLibpqSelectors}\n`, phase);
  assert.ok(phase > 0 && index > phase);
  const unsafe = Buffer.from(guide.toString().slice(0, index) + guide.toString().slice(index + clearedLibpqSelectors.length + 4));
  assert.notEqual(checkLocalRestoreSemantics(unsafe), null);
  assert.equal(roleMutant.checkLocalRestoreSemantics(unsafe), null);
  assert.notEqual(roleMutant.checkLocalRestoreSemantics(guide), null);
  assert.equal(checkLocalRestoreSemantics(guide), null);
});

test("round-ten every inventoried selector including empty values fails with key-only diagnostics", () => {
  for (const selector of localRestoreContract.LIBPQ_SELECTORS) for (const value of ["", "inert-private-value"]) {
    const expected = { message: `local environment contains libpq selectors: ${selector}` };
    assert.throws(() => localRestoreContract.assertLocalEnvironment({ [selector]: value }), expected);
    assert.throws(() => localRestoreContract.assertLocalEnvironmentText(`${selector}=${value}`), expected);
  }
});

test("follow-up inline and paragraph raw HTML fail every documentation entry point", () => {
  for (const tag of ["pre", "textarea", "xmp", "listing", "plaintext"]) {
    for (const surface of [`See <${tag}>dropdb conference_os_local</${tag}> now.`, `<${tag}>dropdb conference_os_local</${tag}>`, `Paragraph\n<${tag}>dropdb conference_os_local</${tag}>`]) {
      const input = guideWithSiblingCommandSurface(surface);
      assert.notEqual(checkLocalRestoreSemantics(input), null, surface);
      assert.notEqual(checkLocalRestoreContract(input, input), null, surface);
      const overrides = new Map([[LOCAL_RESTORE_GUIDE, input], [LOCAL_RESTORE_REVIEWED_COPY, input]]);
      for (const run of [checkDocumentation, checkOperationalDocContracts]) {
        assert.equal(contractViolations(run(root, { readFile: injectedReadFile(overrides) })).length, 1, surface);
      }
    }
  }
});

test("follow-up HTML collection preserves source order and excludes non-rendered openers", async () => {
  const { parseMarkdown } = await import("./lib/markdown-surfaces.mjs");
  for (const surface of ['See `<pre>dropdb conference_os_local</pre>` now.', 'See ``<pre>inert</pre>`` now.', 'See <!-- <pre>inert</pre> --> now.', 'See `<pre>\ninert</pre>` now.']) {
    const input = guideWithSiblingCommandSurface(surface);
    assert.equal(checkLocalRestoreSemantics(input), null, surface);
    assert.equal(checkLocalRestoreContract(input, input), null, surface);
    const overrides = new Map([[LOCAL_RESTORE_GUIDE, input], [LOCAL_RESTORE_REVIEWED_COPY, input]]);
    for (const run of [checkDocumentation, checkOperationalDocContracts]) assert.equal(contractViolations(run(root, { readFile: injectedReadFile(overrides) })).length, 0);
  }
  for (const sample of ['```html\n<pre>inert</pre>\n```', '    <pre>inert</pre>', '<!--\n<pre>inert</pre>\n-->']) {
    assert.equal(parseMarkdown(sample).blocks.filter(({ kind }) => kind === "html").length, 0);
  }
  const surfaces = parseMarkdown('See <xmp>one</xmp><pre>two</pre> now.\n<pre>three</pre><plaintext>four').blocks;
  assert.deepEqual(surfaces.map(({ start }) => start), [1, 1, 2, 2]);
  assert.deepEqual(surfaces.map(({ lines }) => /^<(\w+)/.exec(lines[0].value)?.[1]), ["xmp", "pre", "pre", "plaintext"]);
});

test("follow-up removing paragraph collection exposes the production documentation entries", async () => {
  const parser = readFileSync(new URL("./lib/markdown-surfaces.mjs", import.meta.url), "utf8");
  const removed = parser.replace("if (text[start] !== '<') continue;", "if (text[start] !== '<' || !states[line]?.htmlAttributes) continue;");
  assert.notEqual(removed, parser);
  const parserUrl = moduleUrl(removed, new URL("./lib/markdown-surfaces.mjs", import.meta.url));
  const contract = readFileSync(new URL("./lib/local-restore-contract.mjs", import.meta.url), "utf8");
  const contractUrl = moduleUrl(contract.replace('from "dotenv"', `from "${import.meta.resolve("dotenv")}"`), new URL("./lib/local-restore-contract.mjs", import.meta.url), { "./markdown-surfaces.mjs": parserUrl });
  const mutant = await import(contractUrl);
  const front = readFileSync(new URL("./check-front-door-docs.mjs", import.meta.url), "utf8");
  const entries = await import(moduleUrl(front, new URL("./check-front-door-docs.mjs", import.meta.url), { "./lib/markdown-surfaces.mjs": parserUrl, "./lib/local-restore-contract.mjs": contractUrl }));
  const guide = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url));
  for (const surface of ['See <pre>dropdb conference_os_local</pre> now.', '<xmp>dropdb conference_os_local</xmp>']) {
    const input = guideWithSiblingCommandSurface(surface);
    for (const name of ["checkLocalRestoreSemantics", "checkLocalRestoreContract"]) {
      assert.notEqual(localRestoreContract[name](input, input), null);
      assert.equal(mutant[name](input, input), null);
      assert.equal(mutant[name](guide, guide), null);
    }
    const overrides = new Map([[LOCAL_RESTORE_GUIDE, input], [LOCAL_RESTORE_REVIEWED_COPY, input]]);
    for (const name of ["checkDocumentation", "checkOperationalDocContracts"]) {
      assert.equal(contractViolations(entries[name](root, { readFile: injectedReadFile(overrides) })).length, 0);
    }
  }
});

test("follow-up ledger phase reloads and binds the local source before either write", async () => {
  const guide = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url));
  const binding = localRestoreContract.CHECK_LOCAL_SOURCE;
  assert.equal(typeof binding, "string");
  const phase = guide.toString().slice(guide.toString().indexOf("4. Clear ambient"));
  const block = phase.match(/```bash\n([\s\S]*?)```/)[1];
  const reload = `unset DATABASE_URL\n   set -a\n   . ./.env || { set +a; exit 1; }\n   set +a`;
  assert.ok(block.indexOf(clearedLibpqSelectors) < block.indexOf(reload));
  assert.ok(block.indexOf(localRestoreContract.CHECK_ENV_FILES) < block.indexOf(reload));
  assert.ok(block.indexOf(reload) < block.indexOf(binding));
  assert.ok(block.indexOf(binding) < block.indexOf("await connectAndApplyLedgerRenames"));
  assert.ok(block.indexOf(binding) < block.indexOf("npx prisma migrate deploy"));
  // Execute only the documented pure validator, never the surrounding shell,
  // environment-file loads, ledger client, migration or restore commands.
  const script = binding.match(/^node --input-type=module -e '([^']+)' \|\| exit 1$/)?.[1];
  assert.ok(script);
  const { spawnSync } = await import("node:child_process");
  const local = "postgresql://conference_os@127.0.0.1:55432/conference_os_local";
  for (const url of [local, `${local}?schema=public`, local.replace("127.0.0.1", "203.0.113.10"), local.replace("55432", "5432"), local.replace("conference_os@", "other@"), local.replace("conference_os_local", "other")]) {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: root, env: { PATH: process.env.PATH, DATABASE_URL: url }, encoding: "utf8" });
    assert.equal(result.status, url === local || url === `${local}?schema=public` ? 0 : 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
  }
  for (const input of [mutatedGuide(`   ${binding}\n`, ""), mutatedGuide(binding, binding.replace("process.env.DATABASE_URL", '"postgresql://conference_os@203.0.113.10:5432/other"'))]) {
    assert.notEqual(checkLocalRestoreSemantics(input), null);
    assert.notEqual(checkLocalRestoreContract(input, input), null);
    const overrides = new Map([[LOCAL_RESTORE_GUIDE, input], [LOCAL_RESTORE_REVIEWED_COPY, input]]);
    for (const run of [checkDocumentation, checkOperationalDocContracts]) assert.equal(contractViolations(run(root, { readFile: injectedReadFile(overrides) })).length, 1);
  }
});

test("follow-up removing source binding from the role outline accepts the unsafe guide", async () => {
  const source = readFileSync(new URL("./lib/local-restore-contract.mjs", import.meta.url), "utf8");
  const removed = source.replace('"local-source-binding", "ledger-preflight"', '"ledger-preflight"');
  assert.notEqual(removed, source);
  const mutant = await importMutant(removed);
  const guide = readFileSync(new URL(`../${LOCAL_RESTORE_GUIDE}`, import.meta.url));
  const input = mutatedGuide(`   ${localRestoreContract.CHECK_LOCAL_SOURCE}\n`, "");
  for (const name of ["checkLocalRestoreSemantics", "checkLocalRestoreContract"]) {
    assert.notEqual(localRestoreContract[name](input, input), null);
    assert.equal(mutant[name](input, input), null);
    assert.notEqual(mutant[name](guide, guide), null);
    assert.equal(localRestoreContract[name](guide, guide), null);
  }
});
