/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

export const LOCAL_RESTORE_GUIDE = "docs/user/self-hosting.md";
export const LOCAL_RESTORE_REVIEWED_COPY = "scripts/fixtures/self-hosting.reviewed.md";

const REVIEW_REQUIRED = "any edit to the guide requires reviewing and updating the committed copy in the same PR";
const LOCAL_SECTION = "## Upgrade and restore a local install";
const NEXT_SECTION = "## 3. Upgrade a self-hosted install";
const SOURCE_DATABASE = "conference_os_local";
const RESTORE_DATABASE = "conference_os_restore_test";
const CLEAR_LIBPQ_SELECTORS =
  "unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGSERVICE PGSERVICEFILE PGOPTIONS PGSSLMODE PGTARGETSESSIONATTRS PGSSLROOTCERT";
const MAX_SEMANTIC_INPUT_BYTES = 2 * 1024 * 1024;

// This is an outline of semantic roles, not a second copy of the reviewed commands.
const COMMAND_ROLES = [
  ["unset-database-url", "export-env", "load-env", "stop-export", "clear-libpq", "require-database-url", "source-url", "restore-url", "require-pgpass", "backup-directory", "dump"],
  ["preserve-agents", "fetch", "checkout", "install", "unset-database-url", "export-env", "load-env", "stop-export", "clear-libpq", "require-database-url"],
  ["ledger-preflight", "migrate", "expected-commit", "start-source"],
  ["unset-database-url", "export-env", "load-env", "stop-export", "clear-libpq", "require-database-url", "source-url", "require-pgpass", "expected-commit", "source-status", "status-check", "source-registration"],
  ["unset-database-url", "export-env", "load-env", "stop-export", "clear-libpq", "require-database-url", "source-url", "restore-url", "require-pgpass", "restore-absence", "create-restore", "driver-url", "driver-identity", "restore", "start-restore"],
  ["unset-database-url", "export-env", "load-env", "stop-export", "clear-libpq", "require-database-url", "restore-url", "require-pgpass", "expected-commit", "restore-status", "status-check", "restore-registration"],
  ["closed-port", "unset-database-url", "export-env", "load-env", "stop-export", "clear-libpq", "require-database-url", "source-url", "require-pgpass", "source-identity", "drop-restore"],
];

function semanticFailure(line, detail) {
  return { line, detail: `local restore command contract: ${detail}` };
}

function semanticLines(source) {
  if (source.includes("\r\n")) {
    const withoutCrlf = source.replaceAll("\r\n", "");
    if (withoutCrlf.includes("\r") || withoutCrlf.includes("\n")) {
      throw new Error("mixed or bare carriage-return line endings are unsupported");
    }
    return source.replaceAll("\r\n", "\n").split("\n");
  }
  if (source.includes("\r")) throw new Error("bare carriage return is unsupported");
  return source.split("\n");
}

// Expand only container indentation, at its physical tab stops; command bytes stay intact.
function containerLine(raw, previous = [], allowNew = true) {
  let value = raw;
  let column = 0;
  const containers = [];
  const expand = () => {
    value = value.replace(/^[ \t]*/, (indent) => {
      let end = column;
      for (const character of indent) end += character === "\t" ? 4 - (end % 4) : 1;
      return " ".repeat(end - column);
    });
  };
  const consume = (width) => { value = value.slice(width); column += width; expand(); };
  const consumeQuote = (width) => {
    consume(width);
    if (value.startsWith(" ")) consume(1);
  };
  expand();
  for (const container of previous) {
    if (container.kind === "quote") {
      const quote = /^ {0,3}>/.exec(value);
      if (!quote) break;
      consumeQuote(quote[0].length);
      containers.push(container);
      continue;
    }
    const width = value.startsWith(" ".repeat(container.indent)) ? container.indent : 0;
    if (!width && value.trim() !== "") break;
    consume(width || value.length);
    containers.push(container);
  }
  const continued = containers.length;
  while (allowNew) {
    // Bound per-line continuation work as well as the whole-guide byte count.
    if (containers.length > 64) throw new Error("Markdown container nesting exceeds 64 levels");
    const quote = /^ {0,3}>/.exec(value);
    if (quote) {
      consumeQuote(quote[0].length);
      containers.push({ kind: "quote" });
      continue;
    }
    const list = /^( {0,3})([-+*]|\d{1,9}[.)])(?=[ \t]|$)/.exec(value);
    if (!list) break;
    consume(list[0].length);
    const spaces = /^ */.exec(value)[0].length;
    const padding = spaces > 0 && spaces <= 4 ? spaces : 1;
    consume(Math.min(padding, value.length));
    containers.push({ kind: "list", indent: list[0].length + padding });
  }
  return { value, containers, continued };
}

function htmlBlockStart(value, paragraph) {
  if (/^ {0,3}<!--/.test(value)) return { closer: /-->/ };
  const type1 = /^ {0,3}<(script|pre|style|textarea)(?:[ \t>]|$)/i.exec(value);
  if (type1) return {
    code: /^(pre|textarea)$/i.test(type1[1]),
    tag: type1[1].toLowerCase(),
    closer: /<\/(?:script|pre|style|textarea)>/i,
  };
  if (/^ {0,3}<\?/.test(value)) return { closer: /\?>/ };
  if (/^ {0,3}<![A-Z]/.test(value)) return { closer: />/ };
  if (/^ {0,3}<!\[CDATA\[/.test(value)) return { closer: /\]\]>/ };
  const type6 = /^ {0,3}<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[ \t>]|\/>|$)/i;
  const type7 = /^ {0,3}(?:<[A-Za-z][A-Za-z0-9-]*(?:[ \t]+[A-Za-z_:][A-Za-z0-9_.:-]*(?:[ \t]*=[ \t]*(?:[^ \t"'=<>`]+|'[^']*'|"[^"]*"))?)*[ \t]*\/?>|<\/[A-Za-z][A-Za-z0-9-]*[ \t]*>)[ \t]*$/;
  if (type6.test(value) || (!paragraph && type7.test(value))) return { endsOnBlank: true };
  return null;
}

function atxHeading(value) {
  const match = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/.exec(value);
  if (!match) return null;
  return (match[2] ?? "").replace(/[ \t]+#+[ \t]*$/, "").replace(/[ \t]+$/, "");
}

function renderedMarkdown(lines) {
  const headings = [];
  const blocks = [];
  let fence = null;
  let indented = null;
  let rawHtml = null;
  let containers = [];
  let paragraph = false;
  const finishIndented = () => {
    if (indented) blocks.push(indented);
    indented = null;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    let parsed = containerLine(lines[index], containers, !fence && !rawHtml);
    // Retain dedented fence lines for fail-closed validation of the entire command block.
    if (fence && parsed.continued < containers.length) {
      parsed.containers = containers;
    } else if (parsed.continued < containers.length) {
      if (rawHtml?.code) blocks.push(rawHtml.block);
      fence = rawHtml = null;
      paragraph = false;
      parsed = containerLine(lines[index], parsed.containers);
    }
    if (parsed.containers.length > parsed.continued) paragraph = false;
    containers = parsed.containers;
    const value = parsed.value;

    if (rawHtml) {
      if (rawHtml.endsOnBlank && value.trim() === "") {
        rawHtml = null;
      } else {
        if (rawHtml.code) rawHtml.block.lines.push({ line: lineNumber, value: commandLineValue(value) });
        if (rawHtml.closer?.test(value)) {
          if (rawHtml.code) blocks.push(rawHtml.block);
          rawHtml = null;
        }
      }
      continue;
    }
    if (fence) {
      const closer = /^( {0,3})(`{3,}|~{3,})[ \t]*$/.exec(value);
      if (closer && closer[2][0] === fence.marker[0] && closer[2].length >= fence.marker.length) {
        blocks.push(fence.block);
        fence = null;
      } else {
        const leading = /^ */.exec(value)[0].length;
        const content = value.slice(Math.min(leading, fence.indent));
        fence.block.lines.push({ line: lineNumber, value: commandLineValue(content) });
      }
      continue;
    }

    const opener = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(value);
    if (opener && !(opener[2][0] === "`" && opener[3].includes("`"))) {
      finishIndented();
      paragraph = false;
      fence = {
        marker: opener[2], indent: opener[1].length,
        block: { start: lineNumber, kind: "fenced", marker: opener[2], info: opener[3].trim(), lines: [] },
      };
      continue;
    }
    const html = htmlBlockStart(value, paragraph);
    if (html) {
      finishIndented();
      paragraph = false;
      const block = { start: lineNumber, kind: "html", tag: html.tag, lines: [] };
      if (html.code) block.lines.push({ line: lineNumber, value: commandLineValue(value) });
      if (html.closer?.test(value)) {
        if (html.code) blocks.push(block);
      } else rawHtml = { ...html, block };
      continue;
    }
    const heading = atxHeading(value);
    if (heading !== null) {
      finishIndented();
      paragraph = false;
      if (containers.length === 0) headings.push({ index, text: heading });
      continue;
    }
    if (value.trim() === "") {
      finishIndented();
      paragraph = false;
      continue;
    }
    // Fences and HTML types 1–6 interrupt list paragraphs; indented text cannot.
    if (paragraph && containers.some(({ kind }) => kind === "list")) continue;
    const indentedValue = indentedCodeValue(value);
    if (indentedValue !== null) {
      indented ??= { start: lineNumber, kind: "indented", lines: [] };
      indented.lines.push({ line: lineNumber, value: commandLineValue(indentedValue) });
      continue;
    }
    finishIndented();
    paragraph = true;
  }
  if (fence) {
    throw Object.assign(new Error("local upgrade section has an unclosed code fence"), { line: lines.length });
  }
  finishIndented();
  if (rawHtml?.code) blocks.push(rawHtml.block);
  return { headings, blocks };
}

function localSectionLines(source) {
  const lines = semanticLines(source);
  const rendered = renderedMarkdown(lines);
  const starts = rendered.headings.filter(({ text }) => text === LOCAL_SECTION.slice(3)).map(({ index }) => index);
  const ends = rendered.headings.filter(({ text }) => text === NEXT_SECTION.slice(3)).map(({ index }) => index);
  if (starts.length !== 1 || ends.length !== 1 || ends[0] <= starts[0]) return null;
  return {
    lines,
    start: starts[0] + 1,
    end: ends[0],
    blocks: rendered.blocks.filter(({ start }) => start > starts[0] + 1 && start <= ends[0]),
  };
}

function commandLineValue(value) {
  const trimmed = value.replace(/^[ \t]*/, "").replace(/[ \t]*$/, "");
  if (/^\s|\s$/u.test(trimmed)) {
    throw new Error("non-ASCII leading or trailing command whitespace is unsupported");
  }
  return trimmed;
}

function indentedCodeValue(value) {
  let columns = 0;
  let index = 0;
  while (index < value.length && columns < 4) {
    if (value[index] === " ") columns += 1;
    else if (value[index] === "\t") columns += 4 - (columns % 4);
    else break;
    index += 1;
  }
  return columns >= 4 ? value.slice(index) : null;
}

function unsupportedSyntaxDiagnostic(actual, expectedCommand) {
  if (actual.includes("$'")) return "ANSI-C quoting is unsupported";
  if (/\$[0-9@*#?$!-]/.test(actual)) return "positional expansion is unsupported";
  if (/\$\(/.test(actual) || actual.includes("`")) return "command substitution is unsupported";
  if (/\\$/.test(actual)) return "line continuation is unsupported";
  if (/[<>]/.test(actual)) return "redirection is unsupported";
  if (/&&|(?<!\|)\|(?!\|)/.test(actual)) return "shell operator is unsupported";
  if (/(?:^|\s)~(?:\/|\s|$)/.test(actual)) return "tilde expansion is unsupported";
  if (/[*?[]/.test(actual)) return "globbing is unsupported";
  if (/[{}]/.test(actual)) return "brace expansion is unsupported";

  const first = actual.trimStart().split(/[ \t]/, 1)[0].split("/").at(-1)?.toLowerCase();
  if (["command", "exec", "env", "sudo", "xargs", "parallel", "find", "nohup", "timeout", "setsid", "nice", "busybox", "eval"].includes(first)) {
    return "command wrapper is unsupported";
  }
  if (/^(?:python(?:[0-9]+(?:\.[0-9]+)?)?|perl|ruby|php|lua|deno|bun)$/.test(first ?? "")) {
    return "interpreter is unsupported";
  }
  if (first !== expectedCommand) return "unknown command is unsupported";
  return "unmodeled command or shell syntax is unsupported";
}

function urlAssignment(line, variable, expectedDatabase) {
  const match = new RegExp(`^${variable}="([^"]+)"$`).exec(line);
  if (!match) return false;
  try {
    return databaseName(match[1]) === expectedDatabase;
  } catch {
    return false;
  }
}

function documentedDriverUrlIsSafe(line, sourceLine) {
  // This is a shell-word model, never an execution of the documented JavaScript.
  const assignment = /^LOCAL_RESTORE_URL="\$\(node --input-type=module -e '([^']*)'\)" \|\| exit 1$/.exec(line);
  const source = /^LOCAL_LIBPQ_URL="([^"]+)"$/.exec(sourceLine ?? "");
  if (!assignment || !source || !urlAssignment(sourceLine, "LOCAL_LIBPQ_URL", SOURCE_DATABASE)) return false;
  const script = assignment[1];
  const prefix = 'try { const value = process.env.DATABASE_URL; const url = new URL(value); if (!/';
  const regexEnd = "/.test(value) || ";
  const conditionEnd = ') process.exit(1); url.pathname = "';
  const pathEnd = '"; process.stdout.write(url.href); } catch { process.exit(1); }';
  if (!script.startsWith(prefix) || !script.endsWith(pathEnd)) return false;
  const regexEndIndex = script.indexOf(regexEnd, prefix.length);
  if (regexEndIndex === -1) return false;
  const conditionEndIndex = script.indexOf(conditionEnd, regexEndIndex + regexEnd.length);
  if (conditionEndIndex === -1) return false;
  const pathEndIndex = script.indexOf(pathEnd, conditionEndIndex + conditionEnd.length);
  if (pathEndIndex === -1) return false;

  const regexSource = script.slice(prefix.length, regexEndIndex);
  const conditions = script.slice(regexEndIndex + regexEnd.length, conditionEndIndex);
  const restorePath = script.slice(conditionEndIndex + conditionEnd.length, pathEndIndex);
  const requiredConditions = [
    'url.protocol !== "postgresql:"',
    'url.username !== "conference_os"',
    'url.hostname !== "127.0.0.1"',
    'url.port !== "55432"',
    'url.pathname !== "/conference_os_local"',
    '(url.search !== "" && url.search !== "?schema=public")',
    'url.hash !== ""',
  ];
  if (conditions !== requiredConditions.join(" || ")) return false;
  if (restorePath !== `/${RESTORE_DATABASE}`) return false;

  // Derive the entire regex language from the validated, rendered source selector.
  // Samples cannot certify an arbitrary regex (or text spliced into a shell word).
  const target = new URL(source[1]);
  const escape = (value) => value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const expectedPattern = `^${escape(`${target.protocol}//${target.username}`)}(?::[^@/?#]*)?@${escape(`${target.host}${target.pathname}`)}(?:\\?schema=public)?$`;
  return regexSource === expectedPattern;
}

function roleMatches(role, line, sourceLine) {
  const exact = {
    "unset-database-url": "unset DATABASE_URL",
    "export-env": "set -a",
    "load-env": ". ./.env || { set +a; exit 1; }",
    "stop-export": "set +a",
    "clear-libpq": CLEAR_LIBPQ_SELECTORS,
    "require-database-url": 'test -n "${DATABASE_URL:-}" || exit 1',
    "require-pgpass": 'test -r "$PGPASSFILE" || exit 1',
    "backup-directory": "install -d -m 700 ../conference-os-local-backup || exit 1",
    dump: 'pg_dump --format=custom --dbname="$LOCAL_LIBPQ_URL" --file=../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1',
    "preserve-agents": "git diff --quiet -- AGENTS.md || git stash push -- AGENTS.md || exit 1",
    fetch: "git fetch origin || exit 1",
    checkout: "git checkout --detach TARGET_COMMIT || exit 1",
    install: "npm ci || exit 1",
    "ledger-preflight": 'DATABASE_URL="$DATABASE_URL" node --input-type=module -e \'import { connectAndApplyLedgerRenames } from "./scripts/migration-ledger-renames.mjs"; await connectAndApplyLedgerRenames(process.env.DATABASE_URL);\' || exit 1',
    migrate: "npx prisma migrate deploy || exit 1",
    "expected-commit": 'EXPECTED_COMMIT="$(git rev-parse HEAD)" || exit 1',
    "start-source": 'SOURCE_COMMIT="$EXPECTED_COMMIT" npm run dev -- --hostname 127.0.0.1',
    "source-status": 'STATUS_JSON="$(curl --fail --silent --show-error http://127.0.0.1:3111/api/status)" || exit 1',
    "restore-status": 'STATUS_JSON="$(curl --fail --silent --show-error http://127.0.0.1:3112/api/status)" || exit 1',
    "status-check": "printf '%s\\n' \"$STATUS_JSON\" | jq -e --arg expected \"$EXPECTED_COMMIT\" '.commitSha == $expected' || exit 1",
    "create-restore": 'createdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1',
    restore: 'pg_restore --exit-on-error --no-owner --no-privileges --dbname="$LOCAL_RESTORE_LIBPQ_URL" ../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1',
    "start-restore": 'SOURCE_COMMIT="$EXPECTED_COMMIT" DATABASE_URL="$LOCAL_RESTORE_URL" npx next dev -p 3112 --hostname 127.0.0.1',
    "closed-port": 'node --input-type=module -e \'import { connect } from "node:net"; const socket = connect(3112, "127.0.0.1").once("connect", () => process.exit(1)).once("error", () => process.exit(0)); socket.setTimeout(2000, () => process.exit(1));\' || exit 1',
    "source-identity": 'test "$(psql --dbname="$LOCAL_LIBPQ_URL" --tuples-only --no-align --command=\'SELECT current_database();\')" = \'conference_os_local\' || exit 1',
    "drop-restore": 'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1',
  };
  if (Object.hasOwn(exact, role)) return line === exact[role];
  if (role === "source-url") return urlAssignment(line, "LOCAL_LIBPQ_URL", SOURCE_DATABASE);
  if (role === "restore-url") {
    return urlAssignment(line, "LOCAL_RESTORE_LIBPQ_URL", RESTORE_DATABASE);
  }
  if (role === "driver-url") return documentedDriverUrlIsSafe(line, sourceLine);
  if (role === "restore-absence") {
    return /^if test "\$\(psql --dbname="\$LOCAL_LIBPQ_URL" --tuples-only --no-align --command="SELECT 1 FROM pg_database WHERE datname = 'conference_os_restore_test';"\)" = 1; then echo "Restore database already exists; inspect it or run the recovery block before retrying\." >&2; exit 1; fi$/.test(
      line,
    );
  }
  if (role === "driver-identity") {
    return /^DATABASE_URL="\$LOCAL_RESTORE_URL" node --input-type=module -e 'import \{ createPrismaClient \} from "\.\/scripts\/lib\/prisma-client\.mjs"; const db = createPrismaClient\(process\.env\.DATABASE_URL\); try \{ const \[target\] = await db\.\$queryRawUnsafe\("SELECT current_database\(\) AS database, current_user AS username, host\(inet_server_addr\(\)\) AS hostname, inet_server_port\(\)::text AS port"\); if \(target\?\.hostname !== "127\.0\.0\.1" \|\| target\?\.port !== "55432" \|\| target\?\.username !== "conference_os" \|\| target\?\.database !== "conference_os_restore_test"\) process\.exitCode = 1; \} finally \{ await db\.\$disconnect\(\); \}' \|\| exit 1$/.test(
      line,
    );
  }
  if (role === "source-registration" || role === "restore-registration") {
    const variable = role === "source-registration" ? "LOCAL_LIBPQ_URL" : "LOCAL_RESTORE_LIBPQ_URL";
    return line ===
      `test "$(psql --dbname="$${variable}" --tuples-only --no-align --command="SELECT \\"firstName\\" || ' ' || \\"lastName\\" FROM \\"Registration\\" WHERE \\"firstName\\" = 'Ada' AND \\"lastName\\" = 'Attendee' LIMIT 1;")" = 'Ada Attendee' || exit 1`;
  }
  return false;
}

function roleDiagnostic(role, actual) {
  if (role === "expected-commit") return "expected commit assignment must use git rev-parse HEAD";
  if (role === "restore-absence") {
    return "restore database existence guard must query the exact disposable target";
  }
  if (role === "status-check") return "status check must compare commitSha to the expected commit";
  if (role === "driver-url") return "documented DATABASE_URL validator must preserve the exact approved local driver target";
  if (role === "restore") return unsupportedSyntaxDiagnostic(actual, "pg_restore");
  return `documented ${role} command is missing or malformed`;
}

function blockMatchesRoleOutline(block, roles, sourceLine) {
  return Boolean(roles) &&
    block.kind === "fenced" &&
    block.marker === "```" &&
    block.info === "bash" &&
    block.lines.length === roles.length &&
    block.lines.every((line, index) => roleMatches(roles[index], line.value, sourceLine));
}

function validateCodeSurfaces(blocks) {
  const sourceLine = blocks.flatMap(({ lines }) => lines).find(({ value }) => value.startsWith("LOCAL_LIBPQ_URL="))?.value;
  if (blocks.length !== COMMAND_ROLES.length) {
    const mismatchIndex = blocks.findIndex(
      (block, index) => !blockMatchesRoleOutline(block, COMMAND_ROLES[index], sourceLine),
    );
    const extra = blocks[mismatchIndex === -1 ? COMMAND_ROLES.length : mismatchIndex] ?? blocks.at(-1);
    throw Object.assign(new Error("local procedure must contain exactly the documented code surfaces"), {
      line: extra?.start ?? 1,
    });
  }

  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    const block = blocks[blockIndex];
    const roles = COMMAND_ROLES[blockIndex];
    if (block.kind !== "fenced" || block.marker !== "```" || block.info !== "bash") {
      throw Object.assign(new Error("unsupported executable code surface"), { line: block.start });
    }
    if (block.lines.length !== roles.length) {
      const extra = block.lines[roles.length] ?? block.lines.at(-1);
      throw Object.assign(new Error("restore block must contain exactly the documented commands"), {
        line: extra?.line ?? block.start,
      });
    }
    for (let lineIndex = 0; lineIndex < roles.length; lineIndex += 1) {
      const actual = block.lines[lineIndex];
      const role = roles[lineIndex];
      if (!roleMatches(role, actual.value, sourceLine)) {
        throw Object.assign(new Error(roleDiagnostic(role, actual.value)), {
          line: actual.line,
        });
      }
    }
  }
}

function databaseName(urlValue) {
  // libpq does not apply WHATWG dot-segment or empty-fragment normalization.
  const raw = /^postgresql:\/\/([^/?#]+)(\/[^?#]*)(\?[^#]*)?(#.*)?$/.exec(urlValue);
  if (!raw || /[\s\\]/.test(urlValue) ||
      raw[1] !== "conference_os@127.0.0.1:55432" || raw[3] !== undefined || raw[4] !== undefined) {
    throw new Error("database URL must use the exact loopback PostgreSQL connection fields");
  }
  const pathname = raw[2];
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new Error("database URL path has invalid encoding");
  }
  if (decoded !== pathname || !/^\/[a-z_]+$/.test(decoded)) {
    throw new Error("database URL must use an unambiguous literal database path");
  }
  return decoded.slice(1);
}

export function resolveLocalRestoreUrl(urlValue) {
  let url;
  try {
    url = new URL(urlValue);
  } catch {
    throw new Error("restore server URL must be a valid URL");
  }
  if (
    !/^postgresql:\/\/conference_os(?::[^@/?#]*)?@127\.0\.0\.1:55432\/conference_os_local(?:\?schema=public)?$/.test(
      urlValue,
    ) ||
    url.protocol !== "postgresql:" ||
    url.username !== "conference_os" ||
    url.hostname !== "127.0.0.1" ||
    url.port !== "55432" ||
    url.pathname !== `/${SOURCE_DATABASE}` ||
    (url.search !== "" && url.search !== "?schema=public") ||
    url.hash !== ""
  ) {
    throw new Error("restore server URL must use the exact approved local driver target");
  }
  url.pathname = `/${RESTORE_DATABASE}`;
  return url.href;
}

/** Check every executable code surface in the bounded local restore procedure. */
export function checkLocalRestoreSemantics(value) {
  if (!Buffer.isBuffer(value)) {
    throw new TypeError("local restore semantic contract input must be a raw byte buffer");
  }
  if (value.length > MAX_SEMANTIC_INPUT_BYTES) {
    return semanticFailure(1, "guide exceeds the 2 MiB semantic-input limit");
  }
  let source;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(value);
  } catch {
    return semanticFailure(1, "guide is not valid UTF-8");
  }
  let section;
  try {
    section = localSectionLines(source);
  } catch (error) {
    return semanticFailure(
      1,
      `cannot safely model local command: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!section) return semanticFailure(1, "local upgrade section boundaries must be unique and ordered");

  try {
    validateCodeSurfaces(section.blocks);
  } catch (error) {
    return semanticFailure(
      error?.line ?? section.start + 1,
      `cannot safely model local command: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return null;
}

function lineForByte(source, end) {
  let line = 1;
  for (let index = 0; index < end; index += 1) {
    if (source[index] === 0x0a) line += 1;
  }
  return line;
}

/** Compare the complete files as raw bytes. No text or Markdown normalization is permitted. */
export function compareLocalRestoreBytes(liveValue, reviewedValue) {
  if (!Buffer.isBuffer(liveValue) || !Buffer.isBuffer(reviewedValue)) {
    throw new TypeError("local restore contract inputs must be raw byte buffers");
  }
  const live = liveValue;
  const reviewed = reviewedValue;
  const sharedLength = Math.min(live.length, reviewed.length);
  let index = 0;
  while (index < sharedLength && live[index] === reviewed[index]) index += 1;
  if (index === live.length && index === reviewed.length) return null;

  const line = lineForByte(live, index);
  let reason = `raw bytes first differ at line ${line}`;
  if (index === live.length) reason = `live guide ends before the reviewed copy at line ${line}`;
  else if (index === reviewed.length) reason = `live guide has added bytes beginning at line ${line}`;
  return {
    line,
    detail: `local restore whole-guide raw-byte contract: ${reason}; ${REVIEW_REQUIRED}`,
  };
}

export function checkLocalRestoreContract(liveValue, reviewedValue) {
  return compareLocalRestoreBytes(liveValue, reviewedValue) ?? checkLocalRestoreSemantics(liveValue);
}
