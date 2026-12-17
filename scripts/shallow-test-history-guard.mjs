/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Non-enforcing, PR-controlled local analyzer. Nothing here independently
 * protects CI; wiring a trusted gate requires separate owner approval.
 * Source is inert: no evaluation, module loading, subprocesses or filesystem I/O.
 * This is a deliberately small syntax recognizer, NOT a JavaScript interpreter.
 * Unsupported ordinary JavaScript is refused, not guessed safe.
 *
 * CLOSED COMMAND TABLE (no options/callbacks; exactly two call arguments):
 * APIs: spawn, spawnSync, execFile, execFileSync, imported by their own names
 * using `import { name } from "child_process"` or "node:child_process".
 * Each API admits exactly these executable / complete argv rows:
 *   git  | ["--version"]                                  | version only
 *   node | ["--version"]                                  | version only
 *   git  | ["ls-files", "--cached"]                        | index path names
 *   git  | ["ls-files", "--others", "--exclude-standard"]   | untracked paths
 * No path-qualified executables, Git global options (including -c), history,
 * objects, network, config, submodule or hook commands. No argv wildcards.
 * Calls must be standalone top-level statements. These syntactic checks do
 * not establish executable/PATH integrity or sanitize the host environment.
 *
 * Other accepted source: comments, empty statements, literal const/let/var
 * declarations (optionally exported), nested literal arrays/objects, simple
 * primitive type aliases. The ONLY capability exceptions are:
 * - top-level `const name = process.platform|arch|version;` (a direct read);
 * - top-level `module.exports = <literal data>;` (a direct assignment);
 * - top-level `type Name = typeof process|<imported API>;` (type-only query).
 * Reserved capability names are never runtime bindings or ordinary values.
 * Strings containing escape sequences and every other syntax are refused.
 *
 * One forward lexical pass, then one forward classification pass; no recursive
 * parser, speculative parse, dataflow, memoization or mutable module state.
 * Token storage is bounded. Node budget counts statements and data-literal values
 * (the recognizer's syntax nodes); nesting uses an explicit bounded stack.
 * Work charges source units, token allocation, token consumption and nodes.
 * All limits are fixed, per invocation, and failures return one constant code.
 */

export const LIMITS = Object.freeze({
  source: 65536, tokens: 4096, nodes: 1024, depth: 48,
  string: 512, argv: 3, work: 90000,
});
const APIS = new Set(["spawn", "spawnSync", "execFile", "execFileSync"]);
const COMMANDS = [
  ["git", "--version"], ["node", "--version"],
  ["git", "ls-files", "--cached"],
  ["git", "ls-files", "--others", "--exclude-standard"],
];
const RESERVED = new Set([
  ...APIS, "process", "module", "exports", "require", "global", "globalThis",
  "window", "self", "Function", "eval", "vm", "Reflect", "constructor",
  "__proto__", "prototype", "import", "export", "const", "let", "var",
  "type", "typeof", "true", "false", "null", "new", "this", "function",
  "arguments", "await", "yield", "break", "case", "catch", "class", "continue",
  "debugger", "default", "delete", "do", "else", "enum", "extends", "finally",
  "for", "if", "implements", "in", "instanceof", "interface", "package",
  "private", "protected", "public", "return", "static", "super", "switch",
  "throw", "try", "void", "while", "with",
]);

export function analyzeSource(source) {
  const refuse = (code) => { throw code; };
  if (typeof source !== "string" || source.length > LIMITS.source) {
    return { ok: false, code: "SOURCE_LIMIT" };
  }
  let work = 0, nodes = 0;
  const charge = (amount) => {
    work += amount;
    if (work > LIMITS.work) refuse("WORK_LIMIT");
  };
  const node = () => {
    if (++nodes > LIMITS.nodes) refuse("NODE_LIMIT");
    charge(8);
  };
  try {
    const tokens = [], brackets = [];
    let i = 0;
    const advance = () => { charge(1); return source[i++]; };
    const add = (kind, value) => {
      if (tokens.length >= LIMITS.tokens) refuse("TOKEN_LIMIT");
      charge(8);
      tokens.push({ kind, value });
    };
    // Each character is advanced once. Identifier and string slicing is disjoint.
    while (i < source.length) {
      const ch = source[i];
      if (/\s/.test(ch)) { advance(); continue; }
      if (ch === "/" && source[i + 1] === "/") {
        while (i < source.length && !["\n", "\r", "\u2028", "\u2029"].includes(source[i])) advance();
        continue;
      }
      if (ch === "/" && source[i + 1] === "*") {
        advance(); advance();
        while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) advance();
        if (i === source.length) refuse("PARSE");
        advance(); advance(); continue;
      }
      if (ch === '"' || ch === "'") {
        advance(); const start = i;
        while (i < source.length && source[i] !== ch) {
          if (i - start >= LIMITS.string) refuse("STRING_LIMIT");
          if (source[i] === "\\" || source[i] < " " || source[i] === "\u2028" || source[i] === "\u2029") refuse("SYNTAX");
          advance();
        }
        if (i === source.length) refuse("PARSE");
        const value = source.slice(start, i); advance(); add("string", value); continue;
      }
      if (/[a-zA-Z_$]/.test(ch)) {
        const start = i;
        while (i < source.length && /[a-zA-Z0-9_$]/.test(source[i])) advance();
        if (i - start > LIMITS.string) refuse("STRING_LIMIT");
        add("name", source.slice(start, i)); continue;
      }
      if (/[0-9]/.test(ch)) {
        const start = i;
        while (i < source.length && /[0-9]/.test(source[i])) advance();
        if (i - start > LIMITS.string) refuse("STRING_LIMIT");
        if (i - start > 1 && ch === "0") refuse("SYNTAX");
        add("number", source.slice(start, i)); continue;
      }
      if (!"[]{}();,:.=".includes(ch)) refuse("SYNTAX");
      if ("[{(".includes(ch)) {
        if (brackets.length >= LIMITS.depth) refuse("DEPTH_LIMIT");
        brackets.push(ch);
      } else if ("]})".includes(ch)) {
        if (brackets.pop() !== ({ "]": "[", "}": "{", ")": "(" })[ch]) refuse("PARSE");
      }
      advance(); add("punct", ch);
    }
    if (brackets.length) refuse("PARSE");
    let pos = 0;
    const peek = (value) => tokens[pos]?.kind !== "string" && tokens[pos]?.value === value;
    const take = () => {
      charge(8);
      if (pos >= tokens.length) refuse("PARSE");
      return tokens[pos++];
    };
    const expect = (value) => {
      const token = take();
      if (token.kind === "string" || token.value !== value) refuse("SYNTAX");
    };
    const bindings = new Set();
    const binding = () => {
      const token = take();
      if (token.kind !== "name" || RESERVED.has(token.value) || bindings.has(token.value)) refuse("BINDING");
      bindings.add(token.value);
    };
    const imported = new Set();
    // Data grammar has no identifiers, calls, methods, getters, spreads or keys
    // with capability semantics. Stack frames replace recursive descent.
    const data = () => {
      const stack = ["value"];
      while (stack.length) {
        const state = stack.pop();
        if (state === "value") {
          node(); const token = take();
          if (token.kind === "string" || token.kind === "number" ||
              (token.kind === "name" && ["true", "false", "null"].includes(token.value))) continue;
          if (token.value === ";") refuse("PARSE");
          if (token.kind !== "punct" || !["[", "{"].includes(token.value)) refuse("SYNTAX");
          stack.push(token.value === "[" ? "array" : "object");
        } else if (state === "array" || state === "object") {
          const close = state === "array" ? "]" : "}";
          if (peek(close)) { expect(close); continue; }
          if (state === "object") {
            const key = take();
            if (!["name", "string", "number"].includes(key.kind) || RESERVED.has(key.value)) refuse("SYNTAX");
            expect(":");
          }
          stack.push(state + "End", "value");
        } else {
          const container = state === "arrayEnd" ? "array" : "object";
          const close = container === "array" ? "]" : "}";
          if (peek(close)) { expect(close); continue; }
          expect(","); stack.push(container);
        }
      }
    };
    while (pos < tokens.length) {
      node();
      if (peek(";")) { expect(";"); continue; }
      if (peek("import")) {
        expect("import"); expect("{");
        do {
          const api = take();
          if (api.kind !== "name" || !APIS.has(api.value) || imported.has(api.value)) refuse("IMPORT");
          imported.add(api.value);
          if (!peek(",")) break;
          expect(",");
        } while (true);
        expect("}"); expect("from");
        const specifier = take();
        if (specifier.kind !== "string" || !["child_process", "node:child_process"].includes(specifier.value)) refuse("IMPORT");
      } else if (peek("module")) {
        expect("module"); expect("."); expect("exports"); expect("="); data();
      } else if (peek("type")) {
        expect("type"); binding(); expect("=");
        if (peek("typeof")) {
          expect("typeof"); const name = take();
          if (name.kind !== "name" || !(name.value === "process" || imported.has(name.value))) refuse("TYPE_QUERY");
        } else {
          const primitive = take();
          if (primitive.kind !== "name" || !["string", "number", "boolean"].includes(primitive.value)) refuse("SYNTAX");
        }
      } else if (peek("export") || peek("const") || peek("let") || peek("var")) {
        const exported = peek("export");
        if (exported) expect("export");
        const declaration = take();
        if (declaration.kind !== "name" || !["const", "let", "var"].includes(declaration.value)) refuse("SYNTAX");
        binding(); expect("=");
        if (peek("process")) {
          if (exported || declaration.value !== "const") refuse("PROCESS");
          expect("process"); expect("."); const member = take();
          if (member.kind !== "name" || !["platform", "arch", "version"].includes(member.value)) refuse("PROCESS");
        } else data();
      } else {
        const api = take();
        if (api.kind !== "name" || !imported.has(api.value)) refuse("CALL");
        expect("("); const executable = take(); expect(","); expect("[");
        const args = [];
        while (!peek("]")) {
          if (args.length >= LIMITS.argv) refuse("ARGV_LIMIT");
          const arg = take();
          if (arg.kind !== "string") refuse("COMMAND");
          args.push(arg.value);
          if (!peek("]")) expect(",");
        }
        expect("]"); expect(")");
        if (executable.kind !== "string" || !COMMANDS.some(([exe, ...argv]) =>
          exe === executable.value && argv.length === args.length && argv.every((value, index) => value === args[index]))) refuse("COMMAND");
      }
      expect(";");
    }
    return { ok: true, code: "OK" };
  } catch (code) {
    // Never echo source, tokens, parser errors, commands or subject data.
    const codes = ["SOURCE_LIMIT", "TOKEN_LIMIT", "STRING_LIMIT", "DEPTH_LIMIT", "NODE_LIMIT", "ARGV_LIMIT", "WORK_LIMIT", "PARSE", "SYNTAX", "BINDING", "IMPORT", "TYPE_QUERY", "PROCESS", "CALL", "COMMAND"];
    return { ok: false, code: codes.includes(code) ? code : "PARSE" };
  }
}
