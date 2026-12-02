#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Sensor for the #1395 stray Vercel project `repo` class of bug.
 *
 * The Vercel CLI auto-creates a project named after the current working
 * directory when `vercel link` / `vercel deploy` / `vercel pull` / `vercel
 * build` (or a bare `vercel` / `vercel .`) runs without an existing `.vercel`
 * link and without a project id. A checkout whose path segment is a generic
 * name like `repo` produces exactly that project name.
 *
 * The version-stable bind is:
 *   1. `vercel link --yes --project <id>` (or `VERCEL_PROJECT_ID` in env)
 *   2. `vercel deploy` in the same working directory (uses `.vercel/project.json`)
 * Deploy argv must omit `-p`, `--public`, and `--project`; the repository does
 * not rely on an unpinned CLI version's flag aliases for project selection.
 *
 * This guard fails in-repo patterns that would auto-create:
 *   1. `actions/checkout` with a generic `path:` (`repo`, `tmp`, …)
 *   2. a creating Vercel CLI invocation that is not bound to a known project
 *      id via env or a prior `vercel link` in the same cwd
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "./lib/is-main.mjs";

export const GENERIC_CHECKOUT_BASENAMES = Object.freeze(
  new Set(["repo", "tmp", "src", "app", "code", "project", "workspace"]),
);

/** Subcommands that create or link a project when the cwd is unlinked. */
export const CREATING_SUBCOMMANDS = Object.freeze(
  new Set(["", "link", "deploy", "pull", "build"]),
);
const LINKED_ONLY_SUBCOMMANDS = new Set(["pull", "build"]);

const BOOLEAN_FLAGS = new Set([
  "--yes",
  "-y",
  "--prod",
  "--force",
  "--debug",
  "--no-color",
  "--help",
  "-h",
  "--version",
  "-v",
  "--json",
  "--confirm",
  "--prebuilt",
  "--archive",
  "--public",
  "-p",
  "--no-wait",
  "--skip-domain",
  "--logs",
]);

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  ".vercel",
  "archive",
  "coverage",
  "dist",
]);

const JS_CALL =
  /(?:spawnSync|execFileSync|execSync|run|tryRun)\(\s*["']vercel["']\s*,\s*/g;

const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;

/**
 * @param {string} yaml
 * @param {string} [file]
 * @returns {Array<{ file: string, path: string, basename: string }>}
 */
export function findGenericCheckoutPaths(yaml, file = "workflow.yml") {
  const findings = [];
  const re = /uses:\s*actions\/checkout@[^\s]+/g;
  let match;
  while ((match = re.exec(yaml))) {
    const after = yaml.slice(match.index + match[0].length);
    const nextStep = after.search(/\n[ \t]+-[ \t]+(?:uses:|name:|run:|id:)/);
    const block = nextStep === -1 ? after.slice(0, 1200) : after.slice(0, nextStep);
    const pathMatch = block.match(/^[ \t]+path:[ \t]*["']?([^\s"'#]+)/m);
    if (!pathMatch) continue;
    const raw = pathMatch[1];
    const segments = raw.split(/[/\\]/).filter(Boolean);
    const basename = (segments[segments.length - 1] ?? raw)
      .replace(/["']/g, "")
      .toLowerCase();
    if (GENERIC_CHECKOUT_BASENAMES.has(basename)) {
      findings.push({ file, path: raw, basename });
    }
  }
  return findings;
}

/**
 * Walk argv, skipping flags, and return positional tokens.
 * @param {string[]} argv
 * @returns {string[]}
 */
export function vercelPositionals(argv) {
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token == null || token === "") continue;
    if (token === "--") {
      positionals.push(...argv.slice(i + 1).filter(Boolean));
      break;
    }
    if (token.startsWith("--") && token.includes("=")) continue;
    if (token.startsWith("-")) {
      if (!BOOLEAN_FLAGS.has(token) && argv[i + 1] && !argv[i + 1].startsWith("-")) {
        i += 1;
      }
      continue;
    }
    positionals.push(token);
  }
  return positionals;
}

/**
 * @param {string} token
 * @returns {boolean}
 */
export function isPathToken(token) {
  if (!token) return false;
  if (token === "." || token === "..") return true;
  if (token.startsWith("./") || token.startsWith("../") || token.startsWith("/")) {
    return true;
  }
  return token.includes("/") || token.includes("\\");
}

function hasLongProjectFlag(argv) {
  return argv.some(
    (token) => token === "--project" || String(token).startsWith("--project="),
  );
}

function hasShortProjectFlag(argv) {
  return argv.some((token) => token === "-p" || String(token).startsWith("-p="));
}

function envHasProjectId(env) {
  const value = env?.VERCEL_PROJECT_ID;
  if (typeof value === "string") return value.trim() !== "";
  return Boolean(value);
}

function flagValue(argv, name) {
  for (let i = 0; i < argv.length; i += 1) {
    const token = String(argv[i]);
    if (token === name) {
      const next = argv[i + 1];
      if (next != null && !String(next).startsWith("-")) return String(next);
      return "";
    }
    if (token.startsWith(`${name}=`)) return token.slice(name.length + 1);
  }
  return null;
}
function startsWithForbiddenBooleanFlag(argv) { for (let i = 0; i < argv.length; i += 1) { const token = String(argv[i] ?? "");
    if (token === "-p" || token === "--public" || token.startsWith("-p=") || token.startsWith("--public=")) return true;
    if (token === "--") return false;
    if (!token.startsWith("-")) return false;
    if (!BOOLEAN_FLAGS.has(token) && !token.includes("=") && argv[i + 1] && !String(argv[i + 1]).startsWith("-")) i += 1;
  } return false; }

/**
 * @param {string[]} argv tokens after the `vercel` binary
 * @param {{ env?: Record<string, string>, linkedProject?: boolean }} [context]
 * @returns {{ bound: boolean, creating: boolean, subcommand: string, pathDeploy: boolean }}
 */
export function classifyVercelArgv(argv, context = {}) {
  const env = context.env ?? {};
  const linkedProject = Boolean(context.linkedProject);
  const positionals = vercelPositionals(argv);
  const positional = positionals[0] ?? "";
  const flagLedCreating = startsWithForbiddenBooleanFlag(argv) && positional !== "" && !CREATING_SUBCOMMANDS.has(positional);
  const first = flagLedCreating ? "" : positional;
  const pathDeploy = first !== "" && !CREATING_SUBCOMMANDS.has(first) && isPathToken(first);
  const subcommand = first;
  const creating = flagLedCreating || CREATING_SUBCOMMANDS.has(first) || pathDeploy;
  const isLink = first === "link";
  let bound = false;
  if (isLink) {
    bound = hasLongProjectFlag(argv) || hasShortProjectFlag(argv) || envHasProjectId(env);
  } else if (creating) {
    const forbiddenFlag = hasLongProjectFlag(argv) || hasShortProjectFlag(argv) || argv.some((token) => token === "--public" || String(token).startsWith("--public="));
    if (
      !LINKED_ONLY_SUBCOMMANDS.has(first) && forbiddenFlag
    ) {
      bound = false;
    } else {
      bound = envHasProjectId(env) || linkedProject;
    }
  }
  return { bound, creating, subcommand, pathDeploy };
}

function unboundReason(classified) {
  if (classified.subcommand === "link") return "vercel link without --project";
  if (classified.pathDeploy) {
    return `unbound vercel path deploy (${classified.subcommand || "."})`;
  }
  if (classified.subcommand) {
    return `unbound vercel ${classified.subcommand} (no linked project)`;
  }
  return "unbound vercel invocation (no linked project)";
}

/**
 * Tokenize a shell command line. Quotes are stripped; operators split.
 * @param {string} line
 * @returns {string[][]}
 */
export function tokenizeShellLine(line) {
  const stripped = line.replace(/(^|\s)#.*$/, "").trim();
  if (!stripped) return [];
  const chunks = stripped.split(/\s*(?:&&|\|\||;|\||`)\s*/);
  const commands = [];
  for (const chunk of chunks) {
    const tokens = [];
    const re = /"([^"]*)"|'([^']*)'|`([^`]*)`|(\S+)/g;
    let match;
    while ((match = re.exec(chunk))) {
      tokens.push(match[1] ?? match[2] ?? match[3] ?? match[4]);
    }
    if (tokens.length) commands.push(tokens);
  }
  return commands;
}

function parseAssign(token) {
  const match = ASSIGN.exec(token);
  if (!match) return null;
  return { key: match[1], value: match[2] };
}

/**
 * Strip sudo / env / KEY=VAL / npx launchers and return vercel argv + env.
 * @param {string[]} tokens
 * @returns {{ env: Record<string, string>, argv: string[] } | null}
 */
export function parseVercelInvocation(tokens) {
  const env = {};
  let i = 0;
  if (tokens[0] === "sudo") i += 1;

  const takeAssigns = () => {
    while (i < tokens.length) {
      const parsed = parseAssign(tokens[i]);
      if (!parsed) break;
      env[parsed.key] = parsed.value;
      i += 1;
    }
  };

  takeAssigns();

  if (tokens[i] === "env") {
    i += 1;
    while (i < tokens.length) {
      const token = tokens[i];
      if (token === "--") {
        i += 1;
        break;
      }
      if (token === "-u" || token === "--unset") {
        i += 1;
        if (tokens[i] && !String(tokens[i]).startsWith("-")) i += 1;
        continue;
      }
      if (String(token).startsWith("-")) {
        i += 1;
        continue;
      }
      const parsed = parseAssign(token);
      if (parsed) {
        env[parsed.key] = parsed.value;
        i += 1;
        continue;
      }
      break;
    }
  }

  takeAssigns();

  if (
    tokens[i] === "npx" ||
    tokens[i] === "pnpm" ||
    tokens[i] === "yarn" ||
    tokens[i] === "bunx"
  ) {
    i += 1;
    if (tokens[i] === "dlx") i += 1;
    if (tokens[i] === "--yes" || tokens[i] === "-y") i += 1;
  }

  const bin = tokens[i];
  if (!bin) return null;
  const base = bin.split(/[/\\]/).pop();
  if (base !== "vercel" && base !== "vc") return null;
  return { env, argv: tokens.slice(i + 1) };
}

/**
 * @param {string[]} tokens
 * @returns {string[] | null} argv after the vercel binary, or null if not a vercel invocation
 */
export function vercelArgvFromTokens(tokens) {
  return parseVercelInvocation(tokens)?.argv ?? null;
}

function finding(file, argv, reason) {
  return {
    file,
    argv,
    reason,
    command: ["vercel", ...argv].join(" "),
  };
}

function extractTopLevelCommandSubstitutions(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === "$" && text[i + 1] === "(") {
      let depth = 0;
      let j = i + 1;
      for (; j < text.length; j += 1) {
        if (text[j] === "(") depth += 1;
        else if (text[j] === ")") {
          depth -= 1;
          if (depth === 0) {
            out.push(text.slice(i + 2, j));
            i = j + 1;
            break;
          }
        }
      }
      if (j >= text.length) break;
      continue;
    }
    i += 1;
  }
  return out;
}

function stripTopLevelCommandSubstitutions(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "$" && text[i + 1] === "(") {
      let depth = 0;
      let j = i + 1;
      for (; j < text.length; j += 1) {
        if (text[j] === "(") depth += 1;
        else if (text[j] === ")") {
          depth -= 1;
          if (depth === 0) {
            j += 1;
            break;
          }
        }
      }
      out += " ";
      i = j;
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out;
}

function invocationCwdKey(argv, fallback = "") {
  const fromFlag = flagValue(argv, "--cwd");
  if (fromFlag != null) return fromFlag;
  return fallback;
}

function recordBoundLink(linkedCwd, cwdKey, classified) {
  if (classified.subcommand === "link" && classified.bound) {
    linkedCwd.add(cwdKey);
  }
}

/**
 * Scan a shell snippet, tracking prior `vercel link` in the same cwd.
 * Command substitutions run in a subshell and are scanned independently.
 * @param {string} source
 * @param {string} file
 * @returns {Array<{ file: string, argv: string[], reason: string, command: string }>}
 */
function scanShellScript(source, file) {
  const findings = [];
  for (const inner of extractTopLevelCommandSubstitutions(source)) {
    findings.push(...scanShellScript(inner, file));
  }

  const surface = stripTopLevelCommandSubstitutions(source);
  const linkedCwd = new Set();
  const scriptEnv = {};

  for (const line of surface.split(/\r?\n/)) {
    for (const tokens of tokenizeShellLine(line)) {
      if (tokens[0] === "cd") {
        linkedCwd.delete("");
        continue;
      }
      if (tokens[0] === "export") {
        for (const token of tokens.slice(1)) {
          const parsed = parseAssign(token);
          if (parsed) scriptEnv[parsed.key] = parsed.value;
        }
        continue;
      }

      const parsed = parseVercelInvocation(tokens);
      if (!parsed) continue;
      const env = { ...scriptEnv, ...parsed.env };
      const cwdKey = invocationCwdKey(parsed.argv, "");
      const classified = classifyVercelArgv(parsed.argv, {
        env,
        linkedProject: linkedCwd.has(cwdKey),
      });
      recordBoundLink(linkedCwd, cwdKey, classified);
      if (classified.creating && !classified.bound) {
        findings.push(finding(file, parsed.argv, unboundReason(classified)));
      }
    }
  }
  return findings;
}

function parseArrayAt(sourceFromBracket) {
  const start = sourceFromBracket.indexOf("[");
  if (start < 0) return { literals: [], endIndex: -1 };
  const literals = [];
  let depth = 0;
  for (let i = start; i < sourceFromBracket.length; i += 1) {
    const ch = sourceFromBracket[i];
    if (ch === "[") {
      depth += 1;
      continue;
    }
    if (ch === "]") {
      depth -= 1;
      if (depth === 0) return { literals, endIndex: i };
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      let value = "";
      i += 1;
      while (i < sourceFromBracket.length) {
        const inner = sourceFromBracket[i];
        if (inner === "\\") {
          value += sourceFromBracket[i + 1] ?? "";
          i += 2;
          continue;
        }
        if (inner === quote) break;
        value += inner;
        i += 1;
      }
      literals.push(value);
    }
  }
  return { literals, endIndex: -1 };
}

/**
 * Parse string literals from a JS array starting at the first `[`.
 * Stops at the matching `]` at depth 1. Non-string elements are ignored.
 * @param {string} sourceFromBracket
 * @returns {string[]}
 */
export function parseArrayStringLiterals(sourceFromBracket) {
  return parseArrayAt(sourceFromBracket).literals;
}

/**
 * @param {string} before
 * @param {string} ident
 * @returns {string[] | null} literals, or null when the ident is unresolved
 */
function parseArrayStringLiteralsFromLookback(before, ident) {
  const escaped = ident.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const assign = new RegExp(`(?:const|let|var)?\\s*${escaped}\\s*=\\s*\\[`, "g");
  const matches = [...before.matchAll(assign)];
  const last = matches[matches.length - 1];
  if (!last) return null;
  return parseArrayAt(before.slice(last.index + last[0].length - 1)).literals;
}

function parseTrailingObject(after) {
  const comma = after.match(/^\s*,\s*/);
  if (!comma) return "";
  const rest = after.slice(comma[0].length);
  if (!rest.startsWith("{")) return "";
  let depth = 0;
  for (let i = 0; i < rest.length; i += 1) {
    const ch = rest[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return rest.slice(0, i + 1);
    }
  }
  return rest;
}

function cwdExprFromOptions(optionsSource) {
  if (!optionsSource) return "";
  const named = optionsSource.match(
    /\bcwd\s*:\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/,
  );
  if (named) return named[1];
  const lit = optionsSource.match(/\bcwd\s*:\s*(["'])(.*?)\1/);
  if (lit) return lit[2];
  if (/(?:^|{|,)\s*cwd\s*(,|})/.test(optionsSource)) return "cwd";
  return "";
}

function jsEnvFromOptions(optionsSource) {
  if (!optionsSource || !/\bVERCEL_PROJECT_ID\b/.test(optionsSource)) return {};
  return { VERCEL_PROJECT_ID: "set" };
}

function resolveJsArgv(after, sourceBefore) {
  if (after.trimStart().startsWith("[")) {
    const parsed = parseArrayAt(after);
    return {
      argv: parsed.literals,
      optionsSource: parsed.endIndex >= 0 ? parseTrailingObject(after.slice(parsed.endIndex + 1)) : "",
      unresolved: false,
    };
  }
  const identMatch = after.match(/^([A-Za-z_$][\w$]*)/);
  if (!identMatch) {
    return { argv: [], optionsSource: "", unresolved: true };
  }
  const ident = identMatch[1];
  const looked = parseArrayStringLiteralsFromLookback(sourceBefore, ident);
  if (looked == null) {
    return { argv: [], optionsSource: "", unresolved: true };
  }
  return {
    argv: looked,
    optionsSource: parseTrailingObject(after.slice(identMatch[0].length)),
    unresolved: false,
  };
}

/**
 * @param {string} source
 * @param {string} [file]
 * @returns {Array<{ file: string, argv: string[], reason: string, command: string }>}
 */
export function findUnboundVercelInvocationsInJs(source, file = "script.mjs") {
  const invocations = [];
  JS_CALL.lastIndex = 0;
  let match;
  while ((match = JS_CALL.exec(source))) {
    const after = source.slice(match.index + match[0].length);
    const resolved = resolveJsArgv(after, source.slice(0, match.index));
    if (resolved.unresolved) continue;
    const jsCwd = cwdExprFromOptions(resolved.optionsSource);
    invocations.push({
      argv: resolved.argv,
      cwdKey: invocationCwdKey(resolved.argv, jsCwd),
      env: jsEnvFromOptions(resolved.optionsSource),
    });
  }

  const findings = [];
  const linkedCwd = new Set();
  for (const inv of invocations) {
    const classified = classifyVercelArgv(inv.argv, {
      env: inv.env,
      linkedProject: linkedCwd.has(inv.cwdKey),
    });
    recordBoundLink(linkedCwd, inv.cwdKey, classified);
    if (classified.creating && !classified.bound) {
      findings.push(finding(file, inv.argv, unboundReason(classified)));
    }
  }
  return findings;
}

/**
 * @param {string} yaml
 * @param {string} [file]
 * @returns {Array<{ file: string, argv: string[], reason: string, command: string }>}
 */
export function findUnboundVercelInvocationsInYaml(yaml, file = "workflow.yml") {
  const findings = [];
  for (const script of extractRunScripts(yaml)) {
    findings.push(...scanShellScript(script, file));
  }
  return findings;
}

/**
 * @param {string} yaml
 * @returns {string[]}
 */
export function extractRunScripts(yaml) {
  const scripts = [];
  const lines = yaml.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^([ \t]+)(?:-[ \t]+)?run:[ \t]*(.*)$/);
    if (!match) continue;
    const indent = match[1];
    const rest = match[2];
    if (rest === "|" || rest === "|-" || rest === ">" || rest === ">-") {
      const block = [];
      const childIndent = indent + " ";
      i += 1;
      while (i < lines.length) {
        const line = lines[i];
        if (line.trim() === "") {
          block.push("");
          i += 1;
          continue;
        }
        if (!line.startsWith(childIndent) && !line.startsWith(indent + "\t")) break;
        block.push(line.slice(indent.length + 1));
        i += 1;
      }
      i -= 1;
      scripts.push(block.join("\n"));
    } else if (rest) {
      scripts.push(rest);
    }
  }
  return scripts;
}

/**
 * @param {string} source
 * @param {string} [file]
 * @returns {Array<{ file: string, argv: string[], reason: string, command: string }>}
 */
export function findUnboundVercelInvocationsInShell(source, file = "script.sh") {
  return scanShellScript(source, file);
}

/**
 * @param {string} jsonText
 * @param {string} [file]
 */
export function findUnboundVercelInvocationsInPackageJson(jsonText, file = "package.json") {
  const findings = [];
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return findings;
  }
  const scripts = parsed?.scripts ?? {};
  for (const [name, command] of Object.entries(scripts)) {
    if (typeof command !== "string") continue;
    findings.push(...scanShellScript(command, `${file}#scripts.${name}`));
  }
  return findings;
}

function walkFiles(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (item.name.startsWith(".") && item.name !== ".github") continue;
    if (SKIP_DIRS.has(item.name)) continue;
    const absolute = join(dir, item.name);
    if (item.isDirectory()) {
      walkFiles(absolute, acc);
      continue;
    }
    acc.push(absolute);
  }
  return acc;
}

function posixRelative(root, absolute) {
  return relative(root, absolute).split("\\").join("/");
}

/**
 * @param {string} [root]
 * @returns {{
 *   checkout: Array<{ file: string, path: string, basename: string }>,
 *   vercel: Array<{ file: string, argv: string[], reason: string, command: string }>,
 * }}
 */
export function scanRepo(root = resolve(fileURLToPath(new URL("..", import.meta.url)))) {
  const checkout = [];
  const vercel = [];
  const files = walkFiles(root);

  for (const absolute of files) {
    const rel = posixRelative(root, absolute);
    if (/\.test\.(mjs|js|ts|cjs)$/.test(rel)) continue;
    const ext = extname(absolute);
    const name = absolute.split(/[/\\]/).pop() ?? "";

    if (
      rel.startsWith(".github/workflows/") &&
      (ext === ".yml" || ext === ".yaml")
    ) {
      const text = readFileSync(absolute, "utf8");
      checkout.push(...findGenericCheckoutPaths(text, rel));
      vercel.push(...findUnboundVercelInvocationsInYaml(text, rel));
      continue;
    }

    if (name === "package.json" && rel === "package.json") {
      vercel.push(
        ...findUnboundVercelInvocationsInPackageJson(readFileSync(absolute, "utf8"), rel),
      );
      continue;
    }

    if (name === "Makefile" || name === "makefile") {
      vercel.push(
        ...findUnboundVercelInvocationsInShell(readFileSync(absolute, "utf8"), rel),
      );
      continue;
    }

    if (ext === ".sh") {
      vercel.push(
        ...findUnboundVercelInvocationsInShell(readFileSync(absolute, "utf8"), rel),
      );
      continue;
    }

    if (ext === ".mjs" || ext === ".js" || ext === ".cjs" || ext === ".ts") {
      vercel.push(
        ...findUnboundVercelInvocationsInJs(readFileSync(absolute, "utf8"), rel),
      );
    }
  }

  return { checkout, vercel };
}

export function formatFindings(result) {
  const lines = [];
  for (const item of result.checkout) {
    lines.push(
      `${item.file}: actions/checkout path "${item.path}" uses generic basename "${item.basename}"`,
    );
  }
  for (const item of result.vercel) {
    lines.push(`${item.file}: ${item.reason} (${item.command})`);
  }
  return lines;
}

const invokedDirectly = isMainModule(import.meta.url);

if (invokedDirectly) {
  const result = scanRepo();
  const lines = formatFindings(result);
  if (lines.length > 0) {
    console.error("Vercel auto-create guard failed:\n" + lines.map((l) => `- ${l}`).join("\n"));
    process.exit(1);
  }
  console.log("Vercel auto-create guard: PASS");
}
