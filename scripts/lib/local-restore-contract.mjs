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
  "unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGSERVICE PGSERVICEFILE";
const RESTORE_URL_ASSIGNMENT =
  'LOCAL_RESTORE_URL="$(node --input-type=module -e \'const url = new URL(process.env.DATABASE_URL); url.pathname = "/conference_os_restore_test"; process.stdout.write(url.href);\')" || exit 1';
const MAX_COMMAND_BLOCKS = 32;
const MAX_COMMAND_LINES = 4_096;
const MAX_COMMAND_CHARACTERS = 1_048_576;

// Every executable CommonMark surface in the bounded local procedure is literal. This is
// intentionally a narrow documentation contract, not a general shell interpreter.
const EXPECTED_CODE_BLOCKS = [
  [
    "unset DATABASE_URL",
    "set -a",
    ". ./.env || { set +a; exit 1; }",
    "set +a",
    CLEAR_LIBPQ_SELECTORS,
    'test -n "${DATABASE_URL:-}" || exit 1',
    'LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"',
    'LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test"',
    'test -r "$PGPASSFILE" || exit 1',
    "install -d -m 700 ../conference-os-local-backup || exit 1",
    'pg_dump --format=custom --dbname="$LOCAL_LIBPQ_URL" --file=../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1',
  ],
  [
    "git diff --quiet -- AGENTS.md || git stash push -- AGENTS.md || exit 1",
    "git fetch origin || exit 1",
    "git checkout --detach TARGET_COMMIT || exit 1",
    "npm ci || exit 1",
    "unset DATABASE_URL",
    "set -a",
    ". ./.env || { set +a; exit 1; }",
    "set +a",
    CLEAR_LIBPQ_SELECTORS,
    'test -n "${DATABASE_URL:-}" || exit 1',
  ],
  [
    'DATABASE_URL="$DATABASE_URL" node --input-type=module -e \'import { connectAndApplyLedgerRenames } from "./scripts/migration-ledger-renames.mjs"; await connectAndApplyLedgerRenames(process.env.DATABASE_URL);\' || exit 1',
    "npx prisma migrate deploy || exit 1",
    'EXPECTED_COMMIT="$(git rev-parse HEAD)" || exit 1',
    'SOURCE_COMMIT="$EXPECTED_COMMIT" npm run dev -- --hostname 127.0.0.1',
  ],
  [
    "unset DATABASE_URL",
    "set -a",
    ". ./.env || { set +a; exit 1; }",
    "set +a",
    CLEAR_LIBPQ_SELECTORS,
    'test -n "${DATABASE_URL:-}" || exit 1',
    'LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"',
    'test -r "$PGPASSFILE" || exit 1',
    'EXPECTED_COMMIT="$(git rev-parse HEAD)" || exit 1',
    'STATUS_JSON="$(curl --fail --silent --show-error http://127.0.0.1:3111/api/status)" || exit 1',
    "printf '%s\\n' \"$STATUS_JSON\" | jq -e --arg expected \"$EXPECTED_COMMIT\" '.commitSha == $expected' || exit 1",
    'test "$(psql --dbname="$LOCAL_LIBPQ_URL" --tuples-only --no-align --command="SELECT \\"firstName\\" || \' \' || \\"lastName\\" FROM \\"Registration\\" WHERE \\"firstName\\" = \'Ada\' AND \\"lastName\\" = \'Attendee\' LIMIT 1;")" = \'Ada Attendee\' || exit 1',
  ],
  [
    "unset DATABASE_URL",
    "set -a",
    ". ./.env || { set +a; exit 1; }",
    "set +a",
    CLEAR_LIBPQ_SELECTORS,
    'test -n "${DATABASE_URL:-}" || exit 1',
    'LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"',
    'LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test"',
    'test -r "$PGPASSFILE" || exit 1',
    'if test "$(psql --dbname="$LOCAL_LIBPQ_URL" --tuples-only --no-align --command="SELECT 1 FROM pg_database WHERE datname = \'conference_os_restore_test\';")" = 1; then echo "Restore database already exists; inspect it or run the recovery block before retrying." >&2; exit 1; fi',
    'createdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1',
    RESTORE_URL_ASSIGNMENT,
    'test "$(psql --dbname="$LOCAL_RESTORE_LIBPQ_URL" --tuples-only --no-align --command=\'SELECT current_database();\')" = \'conference_os_restore_test\' || exit 1',
    'pg_restore --exit-on-error --no-owner --no-privileges --dbname="$LOCAL_RESTORE_LIBPQ_URL" ../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1',
    'SOURCE_COMMIT="$EXPECTED_COMMIT" DATABASE_URL="$LOCAL_RESTORE_URL" npx next dev -p 3112 --hostname 127.0.0.1',
  ],
  [
    "unset DATABASE_URL",
    "set -a",
    ". ./.env || { set +a; exit 1; }",
    "set +a",
    CLEAR_LIBPQ_SELECTORS,
    'test -n "${DATABASE_URL:-}" || exit 1',
    'LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test"',
    'test -r "$PGPASSFILE" || exit 1',
    'EXPECTED_COMMIT="$(git rev-parse HEAD)" || exit 1',
    'STATUS_JSON="$(curl --fail --silent --show-error http://127.0.0.1:3112/api/status)" || exit 1',
    "printf '%s\\n' \"$STATUS_JSON\" | jq -e --arg expected \"$EXPECTED_COMMIT\" '.commitSha == $expected' || exit 1",
    'test "$(psql --dbname="$LOCAL_RESTORE_LIBPQ_URL" --tuples-only --no-align --command="SELECT \\"firstName\\" || \' \' || \\"lastName\\" FROM \\"Registration\\" WHERE \\"firstName\\" = \'Ada\' AND \\"lastName\\" = \'Attendee\' LIMIT 1;")" = \'Ada Attendee\' || exit 1',
  ],
  [
    'node --input-type=module -e \'import { connect } from "node:net"; const socket = connect(3112, "127.0.0.1").once("connect", () => process.exit(1)).once("error", () => process.exit(0)); socket.setTimeout(2000, () => process.exit(1));\' || exit 1',
    "unset DATABASE_URL",
    "set -a",
    ". ./.env || { set +a; exit 1; }",
    "set +a",
    CLEAR_LIBPQ_SELECTORS,
    'test -n "${DATABASE_URL:-}" || exit 1',
    'LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"',
    'test -r "$PGPASSFILE" || exit 1',
    'test "$(psql --dbname="$LOCAL_LIBPQ_URL" --tuples-only --no-align --command=\'SELECT current_database();\')" = \'conference_os_local\' || exit 1',
    'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1',
  ],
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

function localSectionLines(source) {
  const lines = semanticLines(source);
  const starts = lines.flatMap((line, index) => line === LOCAL_SECTION ? [index] : []);
  const ends = lines.flatMap((line, index) => line === NEXT_SECTION ? [index] : []);
  if (starts.length !== 1 || ends.length !== 1 || ends[0] <= starts[0]) return null;
  return { lines, start: starts[0] + 1, end: ends[0] };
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

function commandBlocks(section) {
  const blocks = [];
  let fence = null;
  let indented = null;
  for (let index = section.start; index < section.end; index += 1) {
    const lineNumber = index + 1;
    const raw = section.lines[index];
    if (fence) {
      const closer = /^( {0,3})(`{3,}|~{3,})[ \t]*$/.exec(raw);
      if (closer && closer[2][0] === fence.marker[0] && closer[2].length >= fence.marker.length) {
        blocks.push(fence.block);
        fence = null;
        continue;
      }
      const leading = /^ */.exec(raw)?.[0].length ?? 0;
      const content = raw.slice(Math.min(leading, fence.indent));
      fence.block.lines.push({ line: lineNumber, value: commandLineValue(content) });
      continue;
    }

    const opener = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(raw);
    if (opener && !(opener[2][0] === "`" && opener[3].includes("`"))) {
      if (indented) {
        blocks.push(indented);
        indented = null;
      }
      fence = {
        marker: opener[2],
        indent: opener[1].length,
        block: {
          start: lineNumber,
          kind: "fenced",
          marker: opener[2],
          info: opener[3].trim(),
          lines: [],
        },
      };
      continue;
    }

    const indentedValue = indentedCodeValue(raw);
    if (indentedValue !== null) {
      indented ??= { start: lineNumber, kind: "indented", lines: [] };
      indented.lines.push({ line: lineNumber, value: commandLineValue(indentedValue) });
    } else if (indented) {
      blocks.push(indented);
      indented = null;
    }
  }
  if (fence) {
    throw Object.assign(new Error("local upgrade section has an unclosed code fence"), { line: section.end });
  }
  if (indented) blocks.push(indented);
  if (blocks.length > MAX_COMMAND_BLOCKS) {
    throw Object.assign(new Error("local upgrade section exceeds the code-surface limit"), {
      line: blocks[MAX_COMMAND_BLOCKS].start,
    });
  }
  return blocks;
}

function mutationDiagnostic(actual, expected) {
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
  const expectedFirst = expected.trimStart().split(/[ \t]/, 1)[0].split("/").at(-1)?.toLowerCase();
  if (first !== expectedFirst) return "unknown command is unsupported";
  return "unmodeled command or shell syntax is unsupported";
}

function validateCodeSurfaces(blocks) {
  if (blocks.length !== EXPECTED_CODE_BLOCKS.length) {
    const extra = blocks[EXPECTED_CODE_BLOCKS.length] ?? blocks.at(-1);
    throw Object.assign(new Error("local procedure must contain exactly the documented code surfaces"), {
      line: extra?.start ?? 1,
    });
  }

  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    const block = blocks[blockIndex];
    const expected = EXPECTED_CODE_BLOCKS[blockIndex];
    if (block.kind !== "fenced" || block.marker !== "```" || block.info !== "bash") {
      throw Object.assign(new Error("unsupported executable code surface"), { line: block.start });
    }
    if (block.lines.length > MAX_COMMAND_LINES) {
      throw Object.assign(new Error("command block exceeds 4,096-line limit"), { line: block.start });
    }
    if (block.lines.reduce((total, record) => total + record.value.length, 0) > MAX_COMMAND_CHARACTERS) {
      throw Object.assign(new Error("command block exceeds character limit"), { line: block.start });
    }
    if (block.lines.length !== expected.length) {
      const extra = block.lines[expected.length] ?? block.lines.at(-1);
      throw Object.assign(new Error("restore block must contain exactly the documented commands"), {
        line: extra?.line ?? block.start,
      });
    }
    for (let lineIndex = 0; lineIndex < expected.length; lineIndex += 1) {
      const actual = block.lines[lineIndex];
      if (actual.value !== expected[lineIndex]) {
        throw Object.assign(new Error(mutationDiagnostic(actual.value, expected[lineIndex])), {
          line: actual.line,
        });
      }
    }
  }
}

function databaseName(urlValue) {
  let parsed;
  try {
    parsed = new URL(urlValue);
  } catch {
    throw new Error("database URL must be a valid URL");
  }
  if (
    parsed.protocol !== "postgresql:" ||
    parsed.username !== "conference_os" ||
    parsed.password !== "" ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.port !== "55432" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error("database URL must use the exact loopback PostgreSQL connection fields");
  }
  return decodeURIComponent(parsed.pathname.slice(1));
}

function validateDatabaseInvariants() {
  const source = databaseName("postgresql://conference_os@127.0.0.1:55432/conference_os_local");
  const restore = databaseName("postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test");
  if (source !== SOURCE_DATABASE) throw new Error(`source database must remain "${SOURCE_DATABASE}"`);
  if (restore !== RESTORE_DATABASE) throw new Error(`restore database must remain "${RESTORE_DATABASE}"`);

  const modeledServerUrl = new URL(
    "postgresql://conference_os:local@127.0.0.1:55432/conference_os_local?schema=public",
  );
  modeledServerUrl.pathname = `/${RESTORE_DATABASE}`;
  if (
    decodeURIComponent(modeledServerUrl.pathname.slice(1)) !== RESTORE_DATABASE ||
    modeledServerUrl.search !== "?schema=public"
  ) {
    throw new Error("restore server URL must replace only the parsed database pathname");
  }
}

/** Check every executable code surface in the bounded local restore procedure. */
export function checkLocalRestoreSemantics(value) {
  if (!Buffer.isBuffer(value)) {
    throw new TypeError("local restore semantic contract input must be a raw byte buffer");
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
    validateCodeSurfaces(commandBlocks(section));
    validateDatabaseInvariants();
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
