/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict"; import test from "node:test";
import { githubSlug, markdownLinkTargets, sameFileAnchorErrors } from "./markdown-anchor-contracts.mjs";
const errors = (markdown) => sameFileAnchorErrors(markdown).map(({ anchor }) => anchor);
const throwsMissing = (markdown, anchor = "missing") => assert.deepEqual(errors(markdown), [anchor]);
const passes = (markdown) => assert.deepEqual(errors(markdown), []);
test("GitHub heading anchors preserve spaces and literal hyphens", () => {
  passes("## Setup\r\n[Setup](#setup)\r\n"); throwsMissing("## Setup\r\n[Broken](#missing)\r\n");
  for (const [heading, anchor] of [["Adjacent  spaces", "adjacent--spaces"], ["Repeated   spaces", "repeated---spaces"], ["Literal-hyphen heading", "literal-hyphen-heading"], ["Audio & Video", "audio--video"], ["Audio- Video", "audio--video"], ["SECRETS_ENCRYPTION_KEY", "secrets_encryption_key"], ["ERR_AUTH_*", "err_auth_"], ["_Emphasis_ and __strong__", "emphasis-and-strong"]]) assert.equal(githubSlug(heading), anchor);
  assert.notEqual(githubSlug("Audio & Video"), "audio-video"); assert.notEqual(githubSlug("Audio- Video"), "audio-video"); assert.notEqual(githubSlug("SECRETS_ENCRYPTION_KEY"), "secretsencryptionkey");
  for (const [heading, anchor] of [["`parseBody()`", "parsebody"], ["`__init__`", "__init__"], ["`_id_`", "_id_"], ["__init__", "init"], ["_id_", "id"]]) { assert.equal(githubSlug(heading), anchor); passes(`## ${heading}\n[Valid](#${anchor})`); throwsMissing(`## ${heading}\n[Invalid](#${anchor}-wrong)`, `${anchor}-wrong`); }
  for (const [heading, anchor, wrong] of [["`parseBody()` usage", "parsebody-usage", "parsebody---usage"], ["`foo()bar` method", "foobar-method", "foo--bar-method"], ["`foo#bar` method", "foobar-method", "foo-bar-method"], ["`foo<bar` method", "foobar-method", "foo-bar-method"]]) { passes(`## ${heading}\n[Valid](#${anchor})`); throwsMissing(`## ${heading}\n[Invalid](#${wrong})`, wrong); }
});
test("GitHub heading extraction follows ATX and Setext structure", () => {
  passes("   ## Setup ##\n[ATX](#setup)\n###\tTabbed heading ###\n[Tabbed](#tabbed-heading)\nSetext title\n============\n[Setext](#tabbed-setext-title)\n## See [docs](./guide.md)\n[Link](#see-docs)\n## `SECRETS_ENCRYPTION_KEY` and ERR_AUTH_*\n[Under](#secrets_encryption_key-and-err_auth_)");
  throwsMissing("#\nMissing\n[Bare](#missing)"); throwsMissing("## SECRETS_ENCRYPTION_KEY\n[Wrong](#secretsencryptionkey)", "secretsencryptionkey");
  passes("> ## Quoted heading\n> [Valid](#quoted-heading)\n- ### Listed heading\n  [Valid](#listed-heading)\n\nParagraph heading\n---\n[Valid](#paragraph-heading)"); for (const markdown of ["- item\n    ## Nested\n[Valid](#nested)\n- outer\n  - inner\n    ## Deep\n[Valid](#deep)", "- outer\n    - inner\n      ## Deep\n[Valid](#deep)", "> - item\n>     ## Nested\n> [Valid](#nested)"]) passes(markdown);
  throwsMissing("    ## Code heading\n[Missing](#code-heading)", "code-heading"); throwsMissing("- item\n        ## Code heading\n[Missing](#code-heading)", "code-heading");
  for (const markdown of ["---\ntitle: nope\n---\n[Missing](#title-nope)", "- List item\n---\n[Missing](#list-item)", "***\n---\n[Missing](#missing)", "## ATX\n---\n[Missing](#atx-setext)"]) throwsMissing(markdown, markdown.match(/#([\w-]+)\)$/)[1]);
});
test("same-file anchor validation handles duplicate headings per Markdown file", () => {
  passes("# Setup\n[First](#setup)\n## Setup\n[Second](#setup-1)\n## Setup\n[Third](#setup-2)\n## Setup-1\n[Collision](#setup-1-1)\n## Ordinary unique heading\n[Unique](#ordinary-unique-heading)"); passes("# Setup\n[Fresh first](#setup)\n## Setup\n[Fresh second](#setup-1)"); throwsMissing("# Present\n[Missing](#missing)");
});
test("same-file anchor validation ignores Markdown code and HTML comments", () => {
  passes("# Present\n`[Inline](#placeholder)`\n<!-- [Comment](#comment-placeholder) -->\n[Present](#present)");
  for (const [code, anchor] of [["```md\n# Fenced example\n```", "fenced-example"], ["    # Indented example", "indented-example"], ["<!--\n# Commented example\n-->", "commented-example"]]) throwsMissing(`${code}\n[Broken](#${anchor})`, anchor);
  for (const markdown of ["`<!--`\n[Missing](#missing)", "```md\n<!--\n```\n[Missing](#missing)", "Open with `<!--` then [Missing](#missing) before `-->`.", "\\<!-- literal\n[Missing](#missing)", "foo <!--\n[Missing](#missing)", "<!-- closed -->\n[Missing](#missing)", "`<!-- hidden`\n[Missing](#missing)"]) throwsMissing(markdown);
  for (const closer of ["``` -->", "    -->", "`-->`"]) throwsMissing(`<!-- comment\n${closer}\n[Missing](#missing)`);
  for (const markdown of ["<!-- closed -->\n# Present\n[Present](#present)", "# Present\n[Present](#present)\n<!-- unclosed", "```md\n<!-- marker -->\n```\n# Present\n[Present](#present)", "`<!-- marker -->`\n# Present\n[Present](#present)", "A `multi-line\n<!-- marker -->\ncode span` here.\n# Present\n[Present](#present)", "<!-- hidden\n[Missing](#missing)", "```md\n<!-- hidden\n[Missing](#missing)\n```", "[Setup](#setup)\n```md\n<!--\n```\n## Setup", "[Setup](#setup)\n<!-- comment\n``` -->\n## Setup", "foo <!--\n[Hidden](#missing)\n--> bar"]) passes(markdown);
  throwsMissing("<!-- don't use ` here --> [Missing](#missing) and `code`");
});
test("same-file links handle titles, decoding, references, and autolinks", () => {
  passes("## Hello world\n[inline](#hello%2Dworld \"title\")\n[reference][id]\n[id]: #hello%2Dworld 'title'\n<#hello%2Dworld>"); passes("[text][id]\n\n    [id]: #missing");
  for (const markdown of ["[inline](#missing \"title\")", "[reference][id]\n[id]: #missing", "<#missing>", "[text][id]\n\n  [id]: #missing", "> [id]: #missing\n\n[text][id]", "- [text][id]\n\n  [id]: #missing", "- outer\n  - [text][id]\n\n    [id]: #missing", "10. [text][id]\n\n    [id]: #missing"]) throwsMissing(markdown);
});
test("indented code masking respects paragraph and list continuation context", () => {
  for (const markdown of ["Paragraph text\n    [Missing](#missing)", "1. Step\n    see [Missing](#missing)", ...["## Setup\n    ", "## Setup\n\t", "```md\ncode\n```\n    ", "---\n    ", "> quote\n    ", "Title\n---\n    ", "- item\n        "].map((prefix) => `${prefix}<!-- hidden\n[Missing](#missing)\n## Later`)]) throwsMissing(markdown); throwsMissing("- item\n\n## Setup\n\n    ```\n[Missing](#missing)\n## Later\n[Later](#later)");
  for (const markdown of ["    [Code](#missing)", "Intro\n\n    [Code](#missing)", "\t[Code](#missing)", "[Later](#later)\n## Setup\n    <!-- hidden\n## Later", "## Setup\n   <!-- hidden\n[Missing](#missing)", "- item\n  ```md\n  [Hidden](#missing)\n  ```", "```md\n[Hidden](#missing)\n```"]) passes(markdown);
  for (const markdown of ["<!-- c -->\n    <!-- hidden\n[Missing](#missing)", "<script>\n</script>\n    <!-- hidden\n[Missing](#missing)", "<!DOCTYPE html>\n    <!-- hidden\n[Missing](#missing)", "<?xml version=\"1\"?>\n    <!-- hidden\n[Missing](#missing)", ">     <!-- hidden\n[Missing](#missing)", "> ```\n> <!-- hidden\n> ```\n> [Missing](#missing)"]) throwsMissing(markdown);
  passes("[Later](#later)\n## Setup\n    <!-- hidden\n## Later"); passes("## Setup\n   <!-- hidden\n[Missing](#missing)");
});
test("code spans stop at CommonMark block boundaries", () => {
  for (const html of ["<!-- comment -->", "<script>\n</script>", "<!DOCTYPE html>", "<?xml?>", "<![CDATA[x]]>"]) throwsMissing(`see \`start\n${html}\n[Missing](#missing) \``); for (const boundary of ["***", "___", "_ _ _", "--", "---"]) throwsMissing(`see \`start\n${boundary}\n[Missing](#missing) \``);
  for (const markdown of ["Press the ` key.\n\n[Missing](#missing)", "Press the ` key.\n## Later\n`sample` and [Missing](#missing)", "see `start\n| a | b |\n| --- | --- |\n[Missing](#missing) `", ...["| --- |", "|---|", "| :--- |"].map((delimiter) => `see \`start\n| a |\n${delimiter}\n[Missing](#missing) \``), "see `start\n- [Missing](#missing) `", "see `start\n1. [Missing](#missing) `", "see `start\n> [Missing](#missing) `", "see `start\n> quote\n[Missing](#missing) `", "- outer\n    - inner\n      [Missing](#missing)"]) throwsMissing(markdown); for (const markdown of ["unmatched ` tick\n## Setup\n[Valid](#setup)", "Press the ` key.\n## `Setup`\n[Setup](#setup)", "see `start\n| a |\n| -- |\n[Missing](#missing) `", "see `start\n2. item\n[Missing](#missing) `", "see `start\n<div>\n[Missing](#missing) `"]) passes(markdown);
});
test("code spans honor active list margins", () => {
  for (const markdown of ["- outer\n  - see `start\n    - [Missing](#missing) `", "- see `start\n    - [Missing](#missing) `", "- outer\n  - see `start\n    > [Missing](#missing) `", "- outer\n  - see `start\n    ---\n    [Missing](#missing) `", "- outer\n  - see `start\n    ## Later\n    [Missing](#missing) `", "- outer\n  - see `start\n    1. [Missing](#missing) `", "- outer\n  - see `start\n    | a |\n    | --- |\n    [Missing](#missing) `", "- outer\n  - see `start\n    ```\n    ```\n    [Missing](#missing) `", "- outer\n  - see `start\n    <script>\n    </script>\n    [Missing](#missing) `", "> - see `start\n>   ## Later\n>   [Missing](#missing) `"]) throwsMissing(markdown);
  throwsMissing("- outer\n  - see `start\n        ## Code heading\n    [Missing](#missing) `");
  passes("- outer\n  - see `start\n    2. item\n    [Missing](#missing) `");
  passes("- outer\n  - see `start\n    <div>\n    [Missing](#missing) `");
});
test("code spans preserve quote continuations and escaped openers", () => {
  for (const markdown of ["> see `start\n> [Missing](#missing) `", "> see `start\n> still [Missing](#missing) `", "> see `start\n[Missing](#missing) `"]) passes(markdown);
  for (const markdown of ["see `start\n> [Missing](#missing) `", "> quote\n[Missing](#missing)", "see `start\n\n[Missing](#missing) `", "see `start\n***\n[Missing](#missing) `", "see `start\n---\n[Missing](#missing) `"]) throwsMissing(markdown);
  throwsMissing("Use \\` before [Missing](#missing) and `after`.");
  throwsMissing("\\`[Missing](#missing)`");
  assert.deepEqual(markdownLinkTargets("`[Hidden](#hidden) \\` still code` then [Real](#real)").map(({ target }) => target), ["#real"]);
  assert.deepEqual(markdownLinkTargets("unmatched ` then [Real](#real)").map(({ target }) => target), ["#real"]);
});
test("inline code masks every link-shaped construct without hiding adjacent links", () => {
  assert.deepEqual(markdownLinkTargets("`![sample](image.svg)` then [Real](#real)").map(({ target }) => target), ["#real"]);
  assert.deepEqual(markdownLinkTargets("`<a href=\"guide.md\">sample</a>` then [Real](#real)").map(({ target }) => target), ["#real"]);
  passes("## Real\n`![sample](image.svg)` and `<a href=\"guide.md\">sample</a>` then [Real](#real)");
});
test("Setext headings join paragraph lines and do not grow from table delimiters", () => {
  passes("Line one\nline two\n---\n[Valid](#line-one-line-two)");
  throwsMissing("Line one\nline two\n---\n[Wrong](#line-two)", "line-two");
  throwsMissing("| Column |\n| --- |\n---\n[Invented](#---)", "---");
  assert.deepEqual(errors("[Missing](#gone)\nmore\n---\n[Valid](#missing-more)"), ["gone"]);
  assert.deepEqual(errors("[Missing](#gone)\nmore\n---\n[Wrong](#more)"), ["gone", "more"]);
  passes("[Text](./file.md)\n---\n[Valid](#text)");
  passes("![Image](./image.png)\nmore\n---\n[Valid](#image-more)");
  for (const reset of ["", "- item", "> quote", "***", "___", "| --- |"]) { passes(`first\n${reset}\nlast\n---\n[Valid](#last)`); throwsMissing(`first\n${reset}\nlast\n---\n[Missing](#first-last)`, "first-last"); }
});
test("heading HTML is stripped while explicit id and name anchors are registered", () => {
  passes("## Use <kbd>Ctrl</kbd>\n[Keys](#use-ctrl)\n## <a id=\"x\"></a>Title\n[Title](#title)\n[Explicit](#x)\n<a name='legacy'></a>\n[Legacy](#legacy)");
  throwsMissing("## <a id=\"x\"></a>Title\n[Missing](#absent)", "absent");
  for (const markdown of ["`<a id=\"fake\"></a>`\n[Missing](#fake)", "<!-- <a id=\"fake\"></a> -->\n[Missing](#fake)", "```html\n<div id=\"fake\"></div>\n```\n[Missing](#fake)", "<!--\n<a id=\"fake\"></a>\n-->\n[Missing](#fake)"]) throwsMissing(markdown, "fake");
  for (const markdown of ["<a name=\"legacy\" id=\"modern\"></a>\n[L](#legacy)\n[M](#modern)", "<a id=\"modern\" name=\"legacy\"></a>\n[M](#modern)\n[L](#legacy)", "<h2 id=\"custom\">Title</h2>\n[Custom](#custom)", "<div id=\"custom\"></div>\n[Custom](#custom)"]) passes(markdown);
});
test("HTML link attributes include rendered unquoted targets", () => {
  for (const markdown of ["<a href=#missing>text</a>", "<a href='#missing'>text</a>", "<a href=\"#missing\">text</a>"]) throwsMissing(markdown);
  assert.deepEqual(markdownLinkTargets("`<a href=#hidden>sample</a>` then [Real](#real)").map(({ target }) => target), ["#real"]);
});
test("nested-image links and list-context definitions are scanned", () => {
  throwsMissing("[![badge](img.svg)](#gone)", "gone");
  passes("## Here\n[![badge](img.svg)](#here)");
  throwsMissing("- [id]: #missing", "missing");
  passes("## Here\n- [id]: #here");
});
test("front matter requires metadata rather than two arbitrary thematic breaks", () => {
  throwsMissing("---\n[Missing](#gone)\n---\n## Later", "gone");
  passes("---\ntitle: Sample\nexample: '[Hidden](#missing)'\n---\n## Present\n[Present](#present)");
});
test("link line lookup is linear and preserves CRLF diagnostics", () => {
  const diagnostics = {}, markdown = Array.from({ length: 600 }, (_, index) => `[${index}](#missing-${index})\r\n`).join("");
  const targets = markdownLinkTargets(markdown, diagnostics);
  assert.equal(targets.length, 600); assert.equal(targets[599].line, 600);
  assert.equal(diagnostics.lineStartBuildSteps, markdown.length);
  assert.ok(diagnostics.lineLookupSteps <= markdown.length + targets.length, JSON.stringify(diagnostics));
});
test("HTML block closing tags do not depend on mutable legacy RegExp captures", () => {
  const descriptor = Object.getOwnPropertyDescriptor(RegExp, "$1");
  Object.defineProperty(RegExp, "$1", { configurable: true, get() { /<(pre)>/.exec("<pre>"); return descriptor.get.call(RegExp); } });
  try { throwsMissing("<script>\n</pre>\n## Injected\n</script>\n[Missing](#injected)", "injected"); }
  finally { Object.defineProperty(RegExp, "$1", descriptor); }
});
