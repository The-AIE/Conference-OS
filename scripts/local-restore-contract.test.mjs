/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { checkDocumentation, checkOperationalDocContracts, checkRepositoryMarkdownLinks } from "./check-front-door-docs.mjs";
import * as contract from "./lib/local-restore-contract.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const file = "docs/user/self-hosting.md";
const guide = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const start = "## Upgrade and restore a local install";
const end = "## 3. Upgrade a self-hosted install";
const procedure = guide.slice(guide.indexOf(start), guide.indexOf(end));
const edit = (before, after) => guide.replace(procedure, procedure.replace(before, after));
const insert = (material) => guide.replace(end, `${material}\n\n${end}`);
const check = (text) => checkOperationalDocContracts(root, {
  readText: (name) => name === file ? text : null,
}).violations.filter((item) => item.file === file);

function rejected(text) {
  assert.notEqual(text, guide, "mutation must change the published source");
  const failures = check(text);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].code, "local-restore-command-contract");
  assert.equal(failures[0].file, file);
  assert.match(failures[0].detail, /local restore section contract: /);
  assert.ok(failures[0].line > 0);
  return failures[0];
}

test("the exact restore section accepts the unchanged published procedure without parsing Markdown", () => {
  assert.deepEqual(check(guide), []);
  assert.deepEqual(checkOperationalDocContracts(root, {
    readText: (name) => name === file ? guide : null,
    readMarkdown: () => { throw new Error("restore contract used Markdown state"); },
  }).violations.filter((item) => item.file === file), []);
});

test("the exact restore section permits only the two listed cosmetic prose substitutions", () => {
  assert.deepEqual(contract.LOCAL_RESTORE_PROSE_SUBSTITUTIONS.map((pair) => [...pair]), [
    ["Ctrl+C", "Ctrl-C"],
    ["Next.js’s", "Next.js's"],
  ]);
  const fences = procedure.split("```").filter((_, index) => index % 2 === 1).join("\n");
  for (const [variant, canonical] of contract.LOCAL_RESTORE_PROSE_SUBSTITUTIONS) {
    assert.equal(fences.includes(variant), false);
    assert.equal(fences.includes(canonical), false);
  }
  for (const [before, after] of [["Ctrl-C", "Ctrl+C"], ["Next.js's", "Next.js’s"]]) {
    assert.ok(guide.includes(before));
    assert.deepEqual(check(guide.replaceAll(before, after)), []);
  }
  assert.deepEqual(check(guide.replaceAll("Ctrl-C", "Ctrl+C").replaceAll("Next.js's", "Next.js’s")), []);
});

test("restore whitespace normalization accepts CRLF and trailing ASCII spaces or tabs only", () => {
  assert.deepEqual(check(guide.replaceAll("\n", "\r\n")), []);
  assert.deepEqual(check(guide.replaceAll("\n", " \t\n")), []);
  assert.deepEqual(check(guide.replaceAll("\n", " \t\r\n")), []);
  for (const changed of [
    guide.replaceAll("\n", "\r"),
    edit("   unset DATABASE_URL", "\tunset DATABASE_URL"),
    edit("Stop the development", "Stop  the development"),
    edit("Stop the development", "Stop\nthe development"),
    guide.replace(`${start}\n\n`, `${start}\n\n\n`),
    edit("   unset DATABASE_URL", "    unset DATABASE_URL"),
    guide.replace(start, `${start}\u00a0`),
    edit("Ctrl-C", "Ctrl- C"),
  ]) rejected(changed);
});

test("the exact restore section rejects prose, headings, ordering and command edits", () => {
  for (const changed of [
    edit("before changing the checkout", "after changing the checkout"),
    guide.replace(start, `${start} ##`),
    guide.replace(end, `${end} ##`),
    edit("2. Load the local settings", "3. Load the local settings"),
    edit("   set -a\n   . ./.env", "   . ./.env\n   set -a"),
    edit("pg_restore --exit-on-error", "pg_restore"),
    edit("pg_restore --exit-on-error", "pg_resto're' --exit-on-error"),
    edit("pg_restore --exit-on-error", "pg_resto\\re --exit-on-error"),
    edit("pg_restore --exit-on-error", "pg_resto\\\nre --exit-on-error"),
    edit("dropdb --maintenance-db=\"$LOCAL_LIBPQ_URL\" conference_os_restore_test", "dropdb --maintenance-db=\"$LOCAL_LIBPQ_URL\" conference_os_local"),
    edit("dropdb --maintenance-db", "dropdb --if-exists --maintenance-db"),
    edit("--hostname 127.0.0.1", "--hostname 0.0.0.0"),
    edit("TARGET_COMMIT", "main"),
    edit("Next.js's", "NextJS's"),
    edit("Ctrl-C", "Control-C"),
    edit("   ```bash", "   ~~~bash"),
    edit("   unset DATABASE_URL\n", ""),
  ]) rejected(changed);
});

// These are inert source mutations, never shell commands to execute.
test("all former Markdown and HTML blind spots fail the raw section contract", async (t) => {
  const command = "dropdb conference_os_local";
  const cases = {
    "stale paragraph quote depth": `> note\n\nSome text\n>     ${command}`,
    "blockquote depth drop": `> > note\n>     ${command}`,
    "nested list dedent": `- outer\n  - inner\n    \`\`\`bash\n    echo example\n    \`\`\`\nThen:\n\n    ${command}`,
    "indented code after local list": `Then:\n\n    ${command}`,
    "nested same-line list": `- -     ${command}`,
    "quoted fence": `> \`\`\`bash\n> ${command}\n> \`\`\``,
    "nested list fence": `- parent\n  - child\n    \`\`\`bash\n    ${command}\n    \`\`\``,
    "style terminator suffix": `<style></style><pre>${command}</pre>`,
    "script terminator suffix": `<script></script><code>${command}</code>`,
    "processing instruction suffix": `<?x?><pre>${command}</pre>`,
    "declaration suffix": `<!X><pre>${command}</pre>`,
    "CDATA suffix": `<![CDATA[]]><pre>${command}</pre>`,
    "nested less-than candidate": `if x<y <pre>${command}</pre>`,
    "unclosed attribute quote": `<a 'x> <code>${command}</code>`,
    "cross-line backtick span": `Run \`\`\`\`\`${command}\n\`\`\` x\`\`\`\`\``,
    "comment suffix": "<!-- note --> [Guide](./missing.md) `example`",
    "hidden comment": `<!-- ${command} -->`,
    "inline code": `Run \`${command}\``,
    "thematic break": `* * *\n\n    ${command}`,
    "unlisted HTML whitespace": `<pre\f>${command}</pre>`,
    "legacy raw element": `<plaintext>${command}`,
    "ordinary new prose": "Extra guidance.",
  };
  for (const [name, material] of Object.entries(cases)) {
    await t.test(name, () => rejected(insert(material)));
  }
  // Exact review reproduction: the under-indented line directly follows a
  // step's closing fence, before a blank and top-level indented command.
  rejected(edit("   ```\n\n6. The following", `   \`\`\`\nThen:\n\n    ${command}\n\n6. The following`));
});

test("the raw restore section requires unique ordered literal boundaries", () => {
  for (const changed of [
    guide.replace(start, ""), guide.replace(end, ""),
    guide.replace(start, `${start}\n${start}`),
    guide.replace(end, `${end}\n${end}`),
    `${end}\n${start}`,
    guide.replace(start, `<!-- ${start} -->`),
    guide.replace(start, `> ${start}`),
  ]) assert.match(rejected(changed).detail, /expected exactly one ordered pair of literal boundary lines/);
});

test("digest failures identify the section and a deliberate reviewed digest update is mechanically testable", async () => {
  const changed = edit("before changing the checkout", "before updating the checkout");
  const failure = rejected(changed);
  assert.equal(failure.line, guide.slice(0, guide.indexOf(start)).split("\n").length);
  assert.match(failure.detail, /SHA-256 mismatch; expected [a-f0-9]{64}, actual [a-f0-9]{64}; review the entire section and update LOCAL_RESTORE_SHA256 in the same PR/);
  const actual = /actual ([a-f0-9]{64})/.exec(failure.detail)[1];
  // Load a copy with only the pinned digest changed. This exercises the real
  // canonicalizer and checker, with no duplicate normalization in the test.
  const source = readFileSync(new URL("./lib/local-restore-contract.mjs", import.meta.url), "utf8");
  assert.equal(source.split(contract.LOCAL_RESTORE_SHA256).length, 2);
  const updated = source.replace(contract.LOCAL_RESTORE_SHA256, actual);
  const reviewed = await import(`data:text/javascript;base64,${Buffer.from(updated).toString("base64")}`);
  assert.equal(reviewed.checkLocalRestoreContract(changed), null);
  assert.notEqual(reviewed.checkLocalRestoreContract(guide), null);
  assert.notEqual(reviewed.checkLocalRestoreContract(changed.replace("pg_restore", "pg_restore_changed")), null);
});

test("outside-section edits are a negative control and ordinary broken-relative-link checks survive", () => {
  const outside = `${guide}\nOutside guidance with \`unreviewed\` code.\n[Missing](./missing-restore-control.md)\n`;
  assert.deepEqual(check(outside), []);
  const result = checkRepositoryMarkdownLinks(root, {
    readFile: (path, encoding) => path.endsWith(file) ? outside : readFileSync(path, encoding),
  });
  assert.ok(result.violations.some((item) => item.file === file && item.code === "broken-relative-link" && item.detail.includes("missing-restore-control.md")));
});

test("absent and unreadable restore guides produce one diagnostic through both production entry points", () => {
  for (const run of [checkDocumentation, checkOperationalDocContracts]) {
    for (const code of ["ENOENT", "EACCES"]) {
      const result = run(root, { readFile: (path, encoding) => {
        if (path.endsWith(file)) throw Object.assign(new Error("fixture read failure"), { code });
        return readFileSync(path, encoding);
      } });
      assert.deepEqual(result.violations.filter((item) => item.file === file).map((item) => item.code), ["missing-doc"]);
    }
  }
  assert.deepEqual(check(null).map((item) => item.code), ["local-restore-command-contract"]);
});
