#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Sensor for the #1395 stray Vercel project `repo` class of bug.
 *
 * The Vercel CLI auto-creates a project named after the current working
 * directory when `vercel link` / `vercel deploy` / `vercel pull` / `vercel
 * build` (or a bare `vercel`) runs without an existing `.vercel` link and
 * without `--project`. A checkout whose path segment is a generic name like
 * `repo` produces exactly that project name, linked to this GitHub repo,
 * with an empty env set.
 *
 * This guard does not claim to find the out-of-repo caller that created the
 * `repo` project. It fails the in-repo patterns that would do the same thing
 * from CI or from a committed script:
 *   1. `actions/checkout` with a generic `path:` (`repo`, `tmp`, …)
 *   2. a Vercel CLI invocation that can create a project and is not bound
 *      with `--project` / `--project=`
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const GENERIC_CHECKOUT_BASENAMES = Object.freeze(
  new Set(["repo", "tmp", "src", "app", "code", "project", "workspace"]),
);

/** Subcommands that create or link a project when the cwd is unlinked. */
export const CREATING_SUBCOMMANDS = Object.freeze(
  new Set(["", "link", "deploy", "pull", "build"]),
);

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
 * @param {string[]} argv tokens after the `vercel` binary
 * @returns {{ bound: boolean, creating: boolean, subcommand: string }}
 */
export function classifyVercelArgv(argv) {
  const bound = argv.some(
    (token) => token === "--project" || String(token).startsWith("--project="),
  );
  const positionals = vercelPositionals(argv);
  const subcommand = positionals[0] ?? "";
  const creating = CREATING_SUBCOMMANDS.has(subcommand);
  return { bound, creating, subcommand };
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

/**
 * @param {string[]} tokens
 * @returns {string[] | null} argv after the vercel binary, or null if not a vercel invocation
 */
export function vercelArgvFromTokens(tokens) {
  let i = 0;
  if (tokens[0] === "sudo") i += 1;
  if (tokens[i] === "npx" || tokens[i] === "pnpm" || tokens[i] === "yarn" || tokens[i] === "bunx") {
    i += 1;
    if (tokens[i] === "dlx") i += 1;
    if (tokens[i] === "--yes" || tokens[i] === "-y") i += 1;
  }
  const bin = tokens[i];
  if (!bin) return null;
  const base = bin.split(/[/\\]/).pop();
  if (base !== "vercel" && base !== "vc") return null;
  return tokens.slice(i + 1);
}

function finding(file, argv, reason) {
  return {
    file,
    argv,
    reason,
    command: ["vercel", ...argv].join(" "),
  };
}

/**
 * @param {string} source
 * @param {string} [file]
 * @returns {Array<{ file: string, argv: string[], reason: string, command: string }>}
 */
export function findUnboundVercelInvocationsInJs(source, file = "script.mjs") {
  const findings = [];
  let match;
  JS_CALL.lastIndex = 0;
  while ((match = JS_CALL.exec(source))) {
    const after = source.slice(match.index + match[0].length);
    let argv;
    if (after.trimStart().startsWith("[")) {
      argv = parseArrayStringLiterals(after);
    } else {
      const identMatch = after.match(/^([A-Za-z_$][\w$]*)/);
      const ident = identMatch?.[1];
      argv = ident
        ? parseArrayStringLiteralsFromLookback(source.slice(0, match.index), ident)
        : [];
    }
    const classified = classifyVercelArgv(argv);
    if (classified.creating && !classified.bound) {
      findings.push(
        finding(
          file,
          argv,
          classified.subcommand
            ? `vercel ${classified.subcommand} without --project`
            : "bare vercel invocation without --project",
        ),
      );
    }
  }
  return findings;
}

/**
 * Parse string literals from a JS array starting at the first `[`.
 * Stops at the matching `]` at depth 1. Non-string elements are ignored.
 * @param {string} sourceFromBracket
 * @returns {string[]}
 */
export function parseArrayStringLiterals(sourceFromBracket) {
  const start = sourceFromBracket.indexOf("[");
  if (start < 0) return [];
  const literals = [];
  let depth = 0;
  for (let i = start; i < sourceFromBracket.length; i += 1) {
    const ch = sourceFromBracket[i];
    if (ch === "[" ) {
      depth += 1;
      continue;
    }
    if (ch === "]") {
      depth -= 1;
      if (depth === 0) break;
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
  return literals;
}

/**
 * @param {string} before
 * @param {string} ident
 * @returns {string[]}
 */
function parseArrayStringLiteralsFromLookback(before, ident) {
  const assign = new RegExp(
    `(?:const|let|var)?\\s*${ident}\\s*=\\s*\\[`,
  );
  const matches = [...before.matchAll(new RegExp(assign.source, "g"))];
  const last = matches[matches.length - 1];
  if (!last) return [];
  return parseArrayStringLiterals(before.slice(last.index + last[0].length - 1));
}

/**
 * @param {string} yaml
 * @param {string} [file]
 * @returns {Array<{ file: string, argv: string[], reason: string, command: string }>}
 */
export function findUnboundVercelInvocationsInYaml(yaml, file = "workflow.yml") {
  const findings = [];
  for (const script of extractRunScripts(yaml)) {
    if (/\bVERCEL_PROJECT_ID\b/.test(script)) continue;
    for (const line of script.split(/\r?\n/)) {
      for (const tokens of tokenizeShellLine(line)) {
        const argv = vercelArgvFromTokens(tokens);
        if (!argv) continue;
        const classified = classifyVercelArgv(argv);
        if (classified.creating && !classified.bound) {
          findings.push(
            finding(
              file,
              argv,
              classified.subcommand
                ? `vercel ${classified.subcommand} without --project`
                : "bare vercel invocation without --project",
            ),
          );
        }
      }
    }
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
    const match = lines[i].match(/^([ \t]+)run:[ \t]*(.*)$/);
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
  const findings = [];
  for (const line of source.split(/\r?\n/)) {
    for (const tokens of tokenizeShellLine(line)) {
      const argv = vercelArgvFromTokens(tokens);
      if (!argv) continue;
      const classified = classifyVercelArgv(argv);
      if (classified.creating && !classified.bound) {
        findings.push(
          finding(
            file,
            argv,
            classified.subcommand
              ? `vercel ${classified.subcommand} without --project`
              : "bare vercel invocation without --project",
          ),
        );
      }
    }
  }
  return findings;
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
    for (const tokens of tokenizeShellLine(command)) {
      const argv = vercelArgvFromTokens(tokens);
      if (!argv) continue;
      const classified = classifyVercelArgv(argv);
      if (classified.creating && !classified.bound) {
        findings.push(
          finding(
            `${file}#scripts.${name}`,
            argv,
            classified.subcommand
              ? `vercel ${classified.subcommand} without --project`
              : "bare vercel invocation without --project",
          ),
        );
      }
    }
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

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const result = scanRepo();
  const lines = formatFindings(result);
  if (lines.length > 0) {
    console.error("Vercel auto-create guard failed:\n" + lines.map((l) => `- ${l}`).join("\n"));
    process.exit(1);
  }
  console.log("Vercel auto-create guard: PASS");
}
