/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export type ParsedPrismaField = {
  name: string;
  typeName: string;
  list: boolean;
  optional: boolean;
  fieldUnique: boolean;
};

export type ParsedPrismaModel = {
  name: string;
  fields: ParsedPrismaField[];
  /** Bare field names from @@unique and @@id on this model. */
  uniqueSets: string[][];
};

export type ParsedPrismaSchema = {
  models: ParsedPrismaModel[];
  /** Lines the text parser refused. Empty when the schema uses supported syntax. */
  problems: string[];
};

const FIELD_RE = /^([A-Za-z_]\w*)\s+([A-Za-z_]\w*)(\[\])?(\?)?/;
const MODEL_OPEN_RE = /^model\s+([A-Za-z_]\w*)\s*\{$/;
const ENUM_OPEN_RE = /^enum\s+[A-Za-z_]\w*\s*\{$/;
const CONFIG_OPEN_RE = /^(?:generator|datasource)\s+[A-Za-z_]\w*\s*\{$/;

function snippet(line: string): string {
  const compact = line.replace(/\s+/g, " ").trim();
  return compact.length > 160 ? `${compact.slice(0, 157)}...` : compact;
}

/**
 * Remove line comments and block comments, including ones that span lines.
 * Quoted strings are left intact. Newlines inside a block comment are kept
 * so later lines stay on their own line.
 */
function stripPrismaComments(schemaText: string): {
  text: string;
  problems: string[];
} {
  const problems: string[] = [];
  let out = "";
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < schemaText.length; i += 1) {
    const c = schemaText[i];
    const next = schemaText[i + 1];
    if (quote) {
      out += c;
      if (c === "\\") {
        if (next !== undefined) {
          out += next;
          i += 1;
        }
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      out += c;
      continue;
    }
    if (c === "/" && next === "/") {
      i += 1;
      while (i + 1 < schemaText.length && schemaText[i + 1] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && next === "*") {
      i += 2;
      let closed = false;
      while (i < schemaText.length) {
        if (schemaText[i] === "*" && schemaText[i + 1] === "/") {
          i += 1;
          closed = true;
          break;
        }
        if (schemaText[i] === "\n") out += "\n";
        i += 1;
      }
      if (!closed) problems.push("unclosed block comment");
      continue;
    }
    out += c;
  }

  if (quote) problems.push("unclosed string");
  return { text: out, problems };
}

function extractBalanced(
  source: string,
  openIndex: number,
  open: string,
  close: string,
): { inner: string; end: number } | null {
  if (source[openIndex] !== open) return null;
  let depth = 0;
  let quote: "'" | '"' | null = null;
  for (let i = openIndex; i < source.length; i += 1) {
    const c = source[i];
    if (quote) {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (c === open) depth += 1;
    else if (c === close) {
      depth -= 1;
      if (depth === 0) {
        return { inner: source.slice(openIndex + 1, i), end: i + 1 };
      }
    }
  }
  return null;
}

function splitTopLevel(source: string, separator: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let paren = 0;
  let bracket = 0;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    if (quote) {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (c === "(") paren += 1;
    else if (c === ")") paren -= 1;
    else if (c === "[") bracket += 1;
    else if (c === "]") bracket -= 1;
    else if (c === separator && paren === 0 && bracket === 0) {
      parts.push(source.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(source.slice(start));
  return parts;
}

/** `name` or `name(sort: Desc)` / `name(length: 10)` → `name`. */
function bareFieldName(token: string): string | null {
  const trimmed = token.trim();
  const match = trimmed.match(/^([A-Za-z_]\w*)(.*)$/);
  if (!match) return null;
  const rest = match[2].trim();
  if (rest === "") return match[1];
  if (!rest.startsWith("(")) return null;
  const wrapped = extractBalanced(rest, 0, "(", ")");
  if (!wrapped || rest.slice(wrapped.end).trim() !== "") return null;
  return match[1];
}

/**
 * Index of the `[` opening the field list in a `@@unique` / `@@id`
 * argument list. Top-level only: `fields:` inside a quoted `map` or
 * `name` is not a field list. Null when the list is missing or ambiguous.
 */
function fieldListAt(argsInner: string): number | null {
  let offset = 0;
  let found: number | null = null;
  const parts = splitTopLevel(argsInner, ",");
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    const trimmed = part.trim();
    const lead = part.length - part.trimStart().length;
    let here: number | null = null;
    if (trimmed.startsWith("[")) {
      here = offset + lead;
    } else {
      const named = /^fields\s*:/.exec(trimmed);
      if (named) {
        const after = lead + named[0].length;
        const tail = part.slice(after);
        const tailLead = tail.length - tail.trimStart().length;
        const bracket = after + tailLead;
        if (part[bracket] !== "[") return null;
        here = offset + bracket;
      }
    }
    if (here !== null) {
      if (found !== null) return null;
      found = here;
    }
    offset += part.length;
    if (index < parts.length - 1) offset += 1;
  }
  return found;
}

/**
 * Field names from `@@unique` / `@@id`, positional `[...]` or
 * `fields: [...]`, with per-field arguments stripped.
 * Returns null when the attribute is not a form this parser accepts.
 */
function parseKeyFieldNames(line: string): string[] | null {
  const header = line.match(/^@@(?:unique|id)\b/);
  if (!header) return null;
  const open = line.indexOf("(", header[0].length);
  if (open < 0 || line.slice(header[0].length, open).trim() !== "") return null;
  const args = extractBalanced(line, open, "(", ")");
  if (!args || line.slice(args.end).trim() !== "") return null;

  const listAt = fieldListAt(args.inner);
  if (listAt === null) return null;
  const list = extractBalanced(args.inner, listAt, "[", "]");
  if (!list) return null;

  const names: string[] = [];
  for (const part of splitTopLevel(list.inner, ",")) {
    if (part.trim() === "") continue;
    const name = bareFieldName(part);
    if (!name) return null;
    names.push(name);
  }
  return names.length > 0 ? names : null;
}

type OpenBlock =
  | { kind: "model"; model: ParsedPrismaModel }
  | { kind: "enum" }
  | { kind: "config" };

/**
 * Text parser for prisma/schema.prisma. Prisma.dmmf is not available from
 * the prisma-client generator this repo uses. Block comments are stripped
 * first. A non-empty line that is not a supported declaration, field, `@@`
 * attribute, or closing brace is reported in `problems` rather than skipped.
 */
export function parsePrismaSchema(schemaText: string): ParsedPrismaSchema {
  const stripped = stripPrismaComments(schemaText);
  const problems = [...stripped.problems];
  const models: ParsedPrismaModel[] = [];
  let block: OpenBlock | null = null;

  for (const rawLine of stripped.text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (!block) {
      const opened = line.match(MODEL_OPEN_RE);
      if (opened) {
        block = {
          kind: "model",
          model: { name: opened[1], fields: [], uniqueSets: [] },
        };
        continue;
      }
      if (ENUM_OPEN_RE.test(line)) {
        block = { kind: "enum" };
        continue;
      }
      if (CONFIG_OPEN_RE.test(line)) {
        block = { kind: "config" };
        continue;
      }
      problems.push(`unrecognized schema line: ${snippet(line)}`);
      continue;
    }

    if (line === "}") {
      if (block.kind === "model") models.push(block.model);
      block = null;
      continue;
    }

    if (block.kind === "enum") {
      if (/^[A-Za-z_]\w*(?:\s+@|$)/.test(line) || line.startsWith("@@")) continue;
      problems.push(`unrecognized schema line: ${snippet(line)}`);
      continue;
    }

    if (block.kind === "config") {
      if (/^[A-Za-z_]\w*\s*=/.test(line)) continue;
      problems.push(`unrecognized schema line: ${snippet(line)}`);
      continue;
    }

    const model = block.model;
    if (line.startsWith("@@")) {
      const keyAttr = line.match(/^@@(unique|id)\b/);
      if (keyAttr) {
        const names = parseKeyFieldNames(line);
        if (!names) {
          problems.push(
            `unparsed @@${keyAttr[1]} on ${model.name}: ${snippet(line)}`,
          );
        } else {
          model.uniqueSets.push(names);
        }
      }
      continue;
    }

    const field = line.match(FIELD_RE);
    const rest = field ? line.slice(field[0].length).trim() : "";
    if (!field || (rest !== "" && !rest.startsWith("@"))) {
      problems.push(
        `unrecognized schema line in ${model.name}: ${snippet(line)}`,
      );
      continue;
    }
    model.fields.push({
      name: field[1],
      typeName: field[2],
      list: Boolean(field[3]),
      optional: Boolean(field[4]),
      fieldUnique: /(?<!@)@(?:unique|id)\b/.test(rest),
    });
  }

  if (block?.kind === "model") {
    problems.push(`unclosed model ${block.model.name}`);
  } else if (block) {
    problems.push(`unclosed ${block.kind} block`);
  }

  return { models, problems };
}

/**
 * Problems with a credential's inactive marker. It must be a scalar column of
 * the entry's model (never a relation, a list, the Clerk-id column itself, or
 * a member of a unique key with it): a nullable DateTime for the field-name
 * form, a String for the field-equals-value form (#357 r4691062847).
 */
