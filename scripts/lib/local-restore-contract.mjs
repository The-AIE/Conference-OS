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
const RESTORE_ARCHIVE = "../conference-os-local-backup/conference-os-before-upgrade.dump";

const RESTORE_BLOCK_MODEL = [
  { literal: "unset DATABASE_URL" },
  { literal: "set -a" },
  { literal: ". ./.env || { set +a; exit 1; }" },
  { literal: "set +a" },
  { literal: 'test -n "${DATABASE_URL:-}" || exit 1' },
  { url: "LOCAL_LIBPQ_URL" },
  { url: "LOCAL_RESTORE_LIBPQ_URL" },
  { literal: 'test -r "$PGPASSFILE" || exit 1' },
  {
    literal:
      'if test "$(psql --dbname="$LOCAL_LIBPQ_URL" --tuples-only --no-align --command="SELECT 1 FROM pg_database WHERE datname = \'conference_os_restore_test\';")" = 1; then echo "Restore database already exists; inspect it or run the recovery block before retrying." >&2; exit 1; fi',
  },
  {
    literal:
      'createdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1',
  },
  {
    literal:
      'LOCAL_RESTORE_URL="${DATABASE_URL%conference_os_local}conference_os_restore_test"',
  },
  {
    literal:
      'test "$(psql --dbname="$LOCAL_RESTORE_LIBPQ_URL" --tuples-only --no-align --command=\'SELECT current_database();\')" = \'conference_os_restore_test\' || exit 1',
  },
  { restore: true },
  {
    literal:
      'SOURCE_COMMIT="$EXPECTED_COMMIT" DATABASE_URL="$LOCAL_RESTORE_URL" npx next dev -p 3112 --hostname 127.0.0.1',
  },
];

const CLEANUP_BLOCK_MODEL = [
  {
    literal:
      'node --input-type=module -e \'import { connect } from "node:net"; const socket = connect(3112, "127.0.0.1").once("connect", () => process.exit(1)).once("error", () => process.exit(0)); socket.setTimeout(2000, () => process.exit(1));\' || exit 1',
  },
  { literal: "unset DATABASE_URL" },
  { literal: "set -a" },
  { literal: ". ./.env || { set +a; exit 1; }" },
  { literal: "set +a" },
  { literal: 'test -n "${DATABASE_URL:-}" || exit 1' },
  { url: "LOCAL_LIBPQ_URL" },
  { literal: 'test -r "$PGPASSFILE" || exit 1' },
  {
    literal:
      'test "$(psql --dbname="$LOCAL_LIBPQ_URL" --tuples-only --no-align --command=\'SELECT current_database();\')" = \'conference_os_local\' || exit 1',
  },
  { cleanup: true },
];

function semanticFailure(line, detail) {
  return { line, detail: `local restore command contract: ${detail}` };
}

function readParameter(source, index) {
  if (source[index + 1] === "(") {
    throw new Error("command substitution is unsupported");
  }
  if (source[index + 1] === "{") {
    const close = source.indexOf("}", index + 2);
    if (close === -1) throw new Error("unterminated parameter expansion");
    const name = source.slice(index + 2, close);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new Error("only simple parameter expansion is supported");
    }
    return { part: { kind: "parameter", name }, next: close + 1 };
  }
  const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(index + 1));
  if (!match) return { part: { kind: "literal", value: "$" }, next: index + 1 };
  return {
    part: { kind: "parameter", name: match[0] },
    next: index + 1 + match[0].length,
  };
}

function tokenizeCommandLine(source) {
  const tokens = [];
  let index = 0;
  while (index < source.length) {
    while (source[index] === " " || source[index] === "\t") index += 1;
    if (index >= source.length) break;
    if (source.startsWith("||", index)) {
      tokens.push({ kind: "operator", value: "||" });
      index += 2;
      continue;
    }
    if ("|&;<>()".includes(source[index])) {
      throw new Error(`unsupported operator ${source[index]}`);
    }

    const parts = [];
    while (index < source.length && source[index] !== " " && source[index] !== "\t") {
      const character = source[index];
      if (source.startsWith("||", index)) break;
      if ("|&;<>()".includes(character)) {
        throw new Error(`unsupported operator ${character}`);
      }
      if (character === "'") {
        const close = source.indexOf("'", index + 1);
        if (close === -1) throw new Error("unterminated single quote");
        parts.push({ kind: "literal", value: source.slice(index + 1, close) });
        index = close + 1;
        continue;
      }
      if (character === '"') {
        index += 1;
        let literal = "";
        while (index < source.length && source[index] !== '"') {
          if (source[index] === "`" || source[index] === "\\") {
            throw new Error("escapes and command substitutions are unsupported");
          }
          if (source[index] === "$") {
            if (literal) parts.push({ kind: "literal", value: literal });
            literal = "";
            const parameter = readParameter(source, index);
            parts.push(parameter.part);
            index = parameter.next;
            continue;
          }
          literal += source[index];
          index += 1;
        }
        if (index >= source.length) throw new Error("unterminated double quote");
        if (literal) parts.push({ kind: "literal", value: literal });
        index += 1;
        continue;
      }
      if (character === "`" || character === "\\") {
        throw new Error("escapes and command substitutions are unsupported");
      }
      if (character === "$") {
        const parameter = readParameter(source, index);
        parts.push(parameter.part);
        index = parameter.next;
        continue;
      }
      let end = index + 1;
      while (
        end < source.length &&
        !" \t'\"`\\|&;<>()$".includes(source[end])
      ) end += 1;
      parts.push({ kind: "literal", value: source.slice(index, end) });
      index = end;
    }
    if (parts.length === 0) throw new Error("empty command word");
    tokens.push({ kind: "word", parts });
  }
  return tokens;
}

function resolveWord(word, environment) {
  let value = "";
  for (const part of word.parts) {
    if (part.kind === "literal") value += part.value;
    else if (Object.hasOwn(environment, part.name)) value += environment[part.name];
    else throw new Error(`unresolved parameter $${part.name}`);
  }
  return value;
}

function parseAssignment(line, environment) {
  const tokens = tokenizeCommandLine(line);
  if (tokens.length !== 1 || tokens[0].kind !== "word") return false;
  const first = tokens[0].parts[0];
  if (first?.kind !== "literal") return false;
  const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(first.value);
  if (!match) return false;
  const parts = [];
  if (match[2]) parts.push({ kind: "literal", value: match[2] });
  parts.push(...tokens[0].parts.slice(1));
  environment[match[1]] = resolveWord({ parts }, environment);
  return true;
}

function parseInvocation(line, environment, command) {
  const tokens = tokenizeCommandLine(line);
  const separator = tokens.findIndex(
    (token) => token.kind === "operator" && token.value === "||",
  );
  if (separator === -1) throw new Error("missing || exit 1 failure boundary");
  const tail = tokens.slice(separator + 1);
  if (
    tail.length !== 2 ||
    tail.some((token) => token.kind !== "word") ||
    resolveWord(tail[0], environment) !== "exit" ||
    resolveWord(tail[1], environment) !== "1"
  ) throw new Error("unsupported failure boundary");
  const commandTokens = tokens.slice(0, separator);
  if (commandTokens.some((token) => token.kind !== "word")) {
    throw new Error("unsupported operator in command");
  }
  const argv = commandTokens.map((word) => resolveWord(word, environment));
  if (argv[0] !== command) throw new Error(`expected ${command} as argv[0]`);
  return argv;
}

function databaseName(urlValue) {
  const match =
    /^postgresql:\/\/conference_os@127\.0\.0\.1:55432\/([A-Za-z0-9_]+)$/.exec(urlValue);
  if (!match) {
    throw new Error(
      "database URL must use the supported loopback PostgreSQL URL grammar without query or fragment",
    );
  }
  return match[1];
}

function requireExactArgv(argv, expected, command) {
  if (
    argv.length !== expected.length ||
    argv.some((argument, index) => argument !== expected[index])
  ) {
    throw new Error(`${command} argv must exactly match the documented command`);
  }
}

function localSectionLines(source) {
  const lines = source.split("\n");
  const starts = lines.flatMap((line, index) => line === LOCAL_SECTION ? [index] : []);
  const ends = lines.flatMap((line, index) => line === NEXT_SECTION ? [index] : []);
  if (starts.length !== 1 || ends.length !== 1 || ends[0] <= starts[0]) return null;
  return { lines, start: starts[0] + 1, end: ends[0] };
}

function fencedBashBlocks(section) {
  const blocks = [];
  let block = null;
  for (let index = section.start; index < section.end; index += 1) {
    const lineNumber = index + 1;
    const line = section.lines[index].replace(/^ {0,3}/, "");
    if (/^```bash[ \t]*$/.test(line)) {
      if (block) throw Object.assign(new Error("nested bash fence is unsupported"), { line: lineNumber });
      block = { start: lineNumber, lines: [] };
      continue;
    }
    if (/^```[ \t]*$/.test(line) && block) {
      blocks.push(block);
      block = null;
      continue;
    }
    if (block) block.lines.push({ line: lineNumber, value: line.trim() });
  }
  if (block) {
    throw Object.assign(new Error("local upgrade section has an unclosed bash fence"), {
      line: section.end,
    });
  }
  return blocks;
}

function blockCandidates(blocks, predicate) {
  return blocks.filter((block) => block.lines.some(({ value }) => predicate(value)));
}

function modelGovernedBlock(block, model, kind) {
  if (block.lines.length !== model.length) {
    const extra = block.lines[model.length] ?? block.lines.at(-1);
    throw Object.assign(
      new Error(`${kind} block must contain exactly the documented commands`),
      { line: extra?.line ?? block.start },
    );
  }

  const environment = Object.create(null);
  let restore = null;
  let cleanup = null;
  for (let index = 0; index < model.length; index += 1) {
    const expected = model[index];
    const actual = block.lines[index];
    try {
      if (expected.literal !== undefined) {
        if (actual.value !== expected.literal) {
          throw new Error(`${kind} block contains an unmodeled command or shell construct`);
        }
      } else if (expected.url !== undefined) {
        if (!actual.value.startsWith(`${expected.url}=`)) {
          throw new Error(`${kind} block contains an unmodeled command or shell construct`);
        }
        if (!parseAssignment(actual.value, environment)) {
          throw new Error("cannot safely model local database URL assignment");
        }
        databaseName(environment[expected.url]);
      } else if (expected.restore) {
        const argv = parseInvocation(actual.value, environment, "pg_restore");
        const restoreUrl = environment.LOCAL_RESTORE_LIBPQ_URL ?? "";
        requireExactArgv(
          argv,
          [
            "pg_restore",
            "--exit-on-error",
            "--no-owner",
            "--no-privileges",
            `--dbname=${restoreUrl}`,
            RESTORE_ARCHIVE,
          ],
          "pg_restore",
        );
        restore = {
          line: actual.line,
          target: databaseName(restoreUrl),
          source: databaseName(environment.LOCAL_LIBPQ_URL ?? ""),
        };
      } else if (expected.cleanup) {
        const argv = parseInvocation(actual.value, environment, "dropdb");
        const sourceUrl = environment.LOCAL_LIBPQ_URL ?? "";
        if (
          argv.length !== 3 ||
          argv[0] !== "dropdb" ||
          argv[1] !== `--maintenance-db=${sourceUrl}` ||
          !/^[A-Za-z0-9_]+$/.test(argv[2])
        ) {
          throw new Error("dropdb argv must exactly match the documented command shape");
        }
        cleanup = {
          line: actual.line,
          target: argv[2],
          source: databaseName(sourceUrl),
        };
      }
    } catch (error) {
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
        line: actual.line,
      });
    }
  }
  return { restore, cleanup };
}

/** Model only the local procedure's simple assignments, pg_restore, and dropdb argv. */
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
  const section = localSectionLines(source);
  if (!section) return semanticFailure(1, "local upgrade section boundaries must be unique and ordered");

  let blocks;
  try {
    blocks = fencedBashBlocks(section);
  } catch (error) {
    return semanticFailure(
      error?.line ?? section.start + 1,
      `cannot safely model local command: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const restoreBlocks = blockCandidates(blocks, (line) =>
    line.startsWith('LOCAL_RESTORE_URL="${DATABASE_URL%conference_os_local}'),
  );
  const cleanupBlocks = blockCandidates(blocks, (line) =>
    line.startsWith("node --input-type=module -e 'import { connect } from \"node:net\";"),
  );
  if (restoreBlocks.length !== 1) {
    return semanticFailure(section.start + 1, "local procedure must contain exactly one restore block");
  }
  if (cleanupBlocks.length !== 1) {
    return semanticFailure(section.start + 1, "local procedure must contain exactly one cleanup block");
  }
  for (const block of blocks) {
    if (block === restoreBlocks[0] || block === cleanupBlocks[0]) continue;
    const dangerous = block.lines.find(({ value }) => /\b(?:pg_restore|dropdb)\b/.test(value));
    if (dangerous) {
      return semanticFailure(
        dangerous.line,
        "restore and cleanup commands are forbidden outside their governed blocks",
      );
    }
  }

  let restore;
  let cleanup;
  try {
    ({ restore } = modelGovernedBlock(restoreBlocks[0], RESTORE_BLOCK_MODEL, "restore"));
    ({ cleanup } = modelGovernedBlock(cleanupBlocks[0], CLEANUP_BLOCK_MODEL, "cleanup"));
  } catch (error) {
    return semanticFailure(
      error?.line ?? section.start + 1,
      `cannot safely model local command: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (restore.source !== SOURCE_DATABASE) {
    return semanticFailure(restore.line, `pg_restore source must remain "${SOURCE_DATABASE}"`);
  }
  if (restore.target === restore.source) {
    return semanticFailure(
      restore.line,
      `pg_restore target "${restore.target}" must be separate from source database "${restore.source}"`,
    );
  }
  if (restore.target !== RESTORE_DATABASE) {
    return semanticFailure(
      restore.line,
      `pg_restore target "${restore.target}" must be disposable restore database "${RESTORE_DATABASE}"`,
    );
  }
  if (cleanup.source !== SOURCE_DATABASE) {
    return semanticFailure(cleanup.line, `cleanup maintenance database must remain "${SOURCE_DATABASE}"`);
  }
  if (cleanup.target !== restore.target || cleanup.target === cleanup.source) {
    return semanticFailure(
      cleanup.line,
      `cleanup dropdb target "${cleanup.target}" must equal disposable restore target "${restore.target}" and must not equal source database "${cleanup.source}"`,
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
