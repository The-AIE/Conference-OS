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
const MAX_COMMAND_LINES = 4_096;
const MAX_COMMAND_CHARACTERS = 1_048_576;
const MAX_SHELL_DEPTH = 16;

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

function semanticLines(source) {
  const withoutCrlf = source.replaceAll("\r\n", "");
  if (withoutCrlf.includes("\r")) throw new Error("bare carriage return is unsupported");
  if (source.includes("\r\n") && withoutCrlf.includes("\n")) {
    throw new Error("mixed line endings are unsupported");
  }
  return source.replaceAll("\r\n", "\n").split("\n");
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
      if (
        closer &&
        closer[2][0] === fence.marker[0] &&
        closer[2].length >= fence.marker.length
      ) {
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
        block: { start: lineNumber, lines: [] },
      };
      continue;
    }

    const indentedValue = indentedCodeValue(raw);
    if (indentedValue !== null) {
      indented ??= { start: lineNumber, lines: [] };
      indented.lines.push({ line: lineNumber, value: commandLineValue(indentedValue) });
    } else if (indented) {
      blocks.push(indented);
      indented = null;
    }
  }
  if (fence) {
    throw Object.assign(new Error("local upgrade section has an unclosed code fence"), {
      line: section.end,
    });
  }
  if (indented) blocks.push(indented);
  return blocks;
}

function commandSubstitution(source, start) {
  let depth = 1;
  let quote = null;
  for (let index = start + 2; index < source.length; index += 1) {
    const character = source[index];
    if (quote === "'") {
      if (character === "'") quote = null;
      continue;
    }
    if (character === "\\") {
      index += 1;
      continue;
    }
    if (quote === '"') {
      if (character === '"') quote = null;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (source.startsWith("$(", index)) {
      depth += 1;
      index += 1;
    } else if (character === ")" && --depth === 0) {
      return { content: source.slice(start + 2, index), end: index + 1 };
    }
  }
  throw new Error("unterminated command substitution");
}

function shellTokens(source) {
  const tokens = [];
  let word = null;
  const startWord = () => (word ??= { kind: "word", value: "", dynamic: false });
  const endWord = () => {
    if (word) tokens.push(word);
    word = null;
  };
  for (let index = 0; index < source.length;) {
    const character = source[index];
    if (character === " " || character === "\t") {
      endWord();
      index += 1;
      continue;
    }
    if (character === "#" && !word) break;
    if ("*?[]".includes(character) || (character === "@" && source[index + 1] === "(")) {
      throw new Error("unsupported shell expansion");
    }
    if ((character === "{" || character === "}") && word) {
      throw new Error("unsupported shell expansion");
    }
    if (";|&(){}<>".includes(character)) {
      endWord();
      const pair = source.slice(index, index + 2);
      const value = ["||", "&&", ">>", "<<", ">&", "<&"].includes(pair)
        ? pair
        : character;
      tokens.push({ kind: "operator", value });
      index += value.length;
      continue;
    }
    if (character === "\\") {
      if (index + 1 >= source.length) throw new Error("unterminated escape");
      startWord().value += source[index + 1];
      index += 2;
      continue;
    }
    if (character === "'") {
      const close = source.indexOf("'", index + 1);
      if (close === -1) throw new Error("unterminated single quote");
      startWord().value += source.slice(index + 1, close);
      index = close + 1;
      continue;
    }
    if (character === '"') {
      startWord();
      index += 1;
      while (index < source.length && source[index] !== '"') {
        if (source[index] === "\\") {
          if (index + 1 >= source.length) throw new Error("unterminated escape");
          word.value += source[index + 1];
          index += 2;
        } else if (source.startsWith("$(", index)) {
          const substitution = commandSubstitution(source, index);
          tokens.push({ kind: "substitution", value: substitution.content });
          word.dynamic = true;
          index = substitution.end;
        } else if (source[index] === "`") {
          throw new Error("unsupported shell expansion");
        } else if (source[index] === "$") {
          word.dynamic = true;
          const parameter = /^\$\{[^}]*\}|^\$[A-Za-z_][A-Za-z0-9_]*|^\$./.exec(
            source.slice(index),
          );
          if (!parameter) throw new Error("unsupported parameter expansion");
          index += parameter[0].length;
        } else {
          word.value += source[index];
          index += 1;
        }
      }
      if (source[index] !== '"') throw new Error("unterminated double quote");
      index += 1;
      continue;
    }
    if (source.startsWith("$(", index)) {
      const substitution = commandSubstitution(source, index);
      tokens.push({ kind: "substitution", value: substitution.content });
      startWord().dynamic = true;
      index = substitution.end;
      continue;
    }
    if (character === "`" || character === "$") {
      throw new Error("unsupported shell expansion");
    }
    startWord().value += character;
    index += 1;
  }
  endWord();
  return tokens;
}

function readOnlySql(value) {
  let quote = null;
  let visible = "";
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (quote) {
      if (character === quote && value[index + 1] === quote) index += 1;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === "'" || character === '"') quote = character;
    else visible += character;
  }
  if (quote) return false;
  const statements = visible.split(";").map((part) => part.trim()).filter(Boolean);
  return statements.length === 1 && /^SELECT\b/i.test(statements[0]);
}

function commandSegments(tokens) {
  const segments = [];
  let current = [];
  for (const token of tokens) {
    if (token.kind === "substitution") continue;
    if (token.kind === "operator" && [";", "|", "||", "&&", "&", "(", ")", "{", "}"].includes(token.value)) {
      if (current.length) segments.push(current);
      current = [];
    } else {
      current.push(token);
    }
  }
  if (current.length) segments.push(current);
  return segments;
}

function firstCommandWord(segment) {
  let index = 0;
  while (index < segment.length) {
    const token = segment[index];
    if (token.kind === "operator" && [">", ">>", "<", "<<", ">&", "<&"].includes(token.value)) {
      index += 2;
      continue;
    }
    if (token.kind !== "word") return null;
    if (["if", "then", "elif", "else", "while", "until", "do", "!"].includes(token.value)) {
      index += 1;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token.value)) {
      index += 1;
      continue;
    }
    if (["fi", "done"].includes(token.value)) return null;
    return { index, token };
  }
  return null;
}

function scanShellSource(source, line, depth = 0) {
  if (depth > MAX_SHELL_DEPTH) throw new Error("shell nesting limit exceeded");
  const tokens = shellTokens(source);
  const operations = [];
  for (const token of tokens) {
    if (token.kind === "substitution") {
      operations.push(...scanShellSource(token.value, line, depth + 1));
    }
  }
  for (const segment of commandSegments(tokens)) {
    const command = firstCommandWord(segment);
    if (!command) continue;
    if (command.token.dynamic) throw new Error("dynamic command word is unsupported");
    const name = command.token.value.split("/").at(-1);
    const args = segment.slice(command.index + 1).filter((token) => token.kind === "word");
    if (["pg_restore", "dropdb", "createdb"].includes(name)) {
      operations.push({ line, name });
    } else if (name === "psql") {
      const sqlCommands = [];
      for (let index = 0; index < args.length; index += 1) {
        if (args[index].value.startsWith("--command=")) {
          sqlCommands.push({ value: args[index].value.slice(10), dynamic: args[index].dynamic });
        } else if (["--command", "-c"].includes(args[index].value)) {
          sqlCommands.push({
            value: args[index + 1]?.value ?? "",
            dynamic: args[index + 1]?.dynamic ?? true,
          });
          index += 1;
        }
      }
      const hasRedirection = segment.some(
        (token) => token.kind === "operator" && [">", ">>", "<", "<<", ">&", "<&"].includes(token.value),
      );
      const exactVerificationArgv =
        args.length === 4 &&
        args[0].value === "--dbname=" && args[0].dynamic &&
        args[1].value === "--tuples-only" && !args[1].dynamic &&
        args[2].value === "--no-align" && !args[2].dynamic &&
        args[3].value.startsWith("--command=") && !args[3].dynamic;
      if (
        hasRedirection ||
        !exactVerificationArgv ||
        sqlCommands.length !== 1 ||
        sqlCommands[0].dynamic ||
        !readOnlySql(sqlCommands[0].value)
      ) {
        operations.push({ line, name: "psql-write" });
      }
    } else if (["bash", "sh", "dash", "zsh", "ksh"].includes(name)) {
      const commandIndex = args.findIndex((argument) => argument.value === "-c");
      const nested = args[commandIndex + 1];
      if (commandIndex === -1 || !nested || nested.dynamic) {
        throw new Error("unmodeled shell wrapper is unsupported");
      }
      operations.push(...scanShellSource(nested.value, line, depth + 1));
    } else if (
      [
        "command", "exec", "env", "sudo", "xargs", "parallel", "find", "nohup", "timeout",
        "setsid", "nice", "busybox", "eval",
      ].includes(name)
    ) {
      throw new Error("unmodeled command wrapper is unsupported");
    } else if (/^(?:python(?:[0-9]+(?:\.[0-9]+)?)?|perl|ruby|php|lua|deno|bun)$/.test(name)) {
      throw new Error("unmodeled interpreter is unsupported");
    }
  }
  return operations;
}

function shellOperations(block) {
  if (block.lines.length > MAX_COMMAND_LINES) {
    throw Object.assign(new Error("command block exceeds 4,096-line limit"), { line: block.start });
  }
  if (block.lines.reduce((total, record) => total + record.value.length, 0) > MAX_COMMAND_CHARACTERS) {
    throw Object.assign(new Error("command block exceeds character limit"), { line: block.start });
  }
  const logical = [];
  for (const record of block.lines) {
    const previous = logical.at(-1);
    const slashes = /\\+$/.exec(record.value)?.[0].length ?? 0;
    if (previous?.continued) {
      previous.value += record.value;
      previous.continued = slashes % 2 === 1;
      if (previous.continued) previous.value = previous.value.slice(0, -1);
    } else {
      logical.push({ ...record, continued: slashes % 2 === 1 });
      if (slashes % 2 === 1) logical.at(-1).value = record.value.slice(0, -1);
    }
  }
  if (logical.at(-1)?.continued) {
    throw Object.assign(new Error("unterminated line continuation"), { line: logical.at(-1).line });
  }
  return logical.flatMap((record) => scanShellSource(record.value, record.line));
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

  let blocks;
  try {
    blocks = commandBlocks(section);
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
  let restore;
  let cleanup;
  try {
    ({ restore } = modelGovernedBlock(restoreBlocks[0], RESTORE_BLOCK_MODEL, "restore"));
    ({ cleanup } = modelGovernedBlock(cleanupBlocks[0], CLEANUP_BLOCK_MODEL, "cleanup"));
    for (const block of blocks) {
      const allowed = block === restoreBlocks[0]
        ? new Set(["createdb", "pg_restore"])
        : block === cleanupBlocks[0]
          ? new Set(["dropdb"])
          : new Set();
      const dangerous = shellOperations(block).find(({ name }) => !allowed.has(name));
      if (dangerous) {
        throw Object.assign(
          new Error("restore, create, drop, and cleanup commands are forbidden outside their governed models"),
          { line: dangerous.line },
        );
      }
    }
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
