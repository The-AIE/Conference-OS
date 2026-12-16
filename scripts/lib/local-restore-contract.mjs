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
  let parsed;
  try {
    parsed = new URL(urlValue);
  } catch {
    throw new Error("database URL is invalid");
  }
  if (parsed.protocol !== "postgresql:" || !/^\/[A-Za-z0-9_]+$/.test(parsed.pathname)) {
    throw new Error("database URL must have one literal PostgreSQL database path");
  }
  return parsed.pathname.slice(1);
}

function optionValue(argv, name) {
  const matches = argv.filter((argument) => argument.startsWith(`${name}=`));
  if (matches.length !== 1) throw new Error(`expected exactly one ${name}= option`);
  return matches[0].slice(name.length + 1);
}

function localSectionLines(source) {
  const lines = source.split("\n");
  const starts = lines.flatMap((line, index) => line === LOCAL_SECTION ? [index] : []);
  const ends = lines.flatMap((line, index) => line === NEXT_SECTION ? [index] : []);
  if (starts.length !== 1 || ends.length !== 1 || ends[0] <= starts[0]) return null;
  return { lines, start: starts[0] + 1, end: ends[0] };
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

  const environment = Object.create(null);
  let fence = false;
  let restore = null;
  let cleanup = null;
  for (let index = section.start; index < section.end; index += 1) {
    const lineNumber = index + 1;
    const line = section.lines[index].replace(/^ {0,3}/, "");
    if (/^```bash[ \t]*$/.test(line)) {
      if (fence) return semanticFailure(lineNumber, "nested bash fence is unsupported");
      fence = true;
      continue;
    }
    if (/^```[ \t]*$/.test(line)) {
      fence = false;
      continue;
    }
    if (!fence) continue;
    const trimmed = line.trim();
    try {
      if (/^(?:LOCAL_LIBPQ_URL|LOCAL_RESTORE_LIBPQ_URL)=/.test(trimmed)) {
        if (!parseAssignment(trimmed, environment)) {
          return semanticFailure(lineNumber, "cannot safely model local database URL assignment");
        }
      } else if (/^pg_restore(?:[ \t]|$)/.test(trimmed)) {
        if (restore) return semanticFailure(lineNumber, "local procedure must contain exactly one pg_restore command");
        const argv = parseInvocation(trimmed, environment, "pg_restore");
        if (!argv.includes("--exit-on-error")) throw new Error("pg_restore must include --exit-on-error");
        const target = databaseName(optionValue(argv, "--dbname"));
        const sourceName = databaseName(environment.LOCAL_LIBPQ_URL ?? "");
        restore = { line: lineNumber, target, source: sourceName };
      } else if (/^dropdb(?:[ \t]|$)/.test(trimmed)) {
        if (cleanup) return semanticFailure(lineNumber, "local procedure must contain exactly one cleanup dropdb command");
        const argv = parseInvocation(trimmed, environment, "dropdb");
        const sourceName = databaseName(optionValue(argv, "--maintenance-db"));
        const positional = argv.filter((argument, position) =>
          position > 0 && !argument.startsWith("--")
        );
        if (positional.length !== 1) throw new Error("dropdb must have exactly one literal target");
        cleanup = { line: lineNumber, target: positional[0], source: sourceName };
      }
    } catch (error) {
      return semanticFailure(
        lineNumber,
        `cannot safely model local command: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (fence) return semanticFailure(section.end, "local upgrade section has an unclosed bash fence");
  if (!restore) return semanticFailure(section.start + 1, "local procedure must contain exactly one pg_restore command");
  if (!cleanup) return semanticFailure(section.start + 1, "local procedure must contain exactly one cleanup dropdb command");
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
