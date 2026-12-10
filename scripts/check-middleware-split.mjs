#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Parser-based check for the middleware split.
 *
 * Compares top-level declarations in the base `src/middleware.ts` and its split modules
 * with the declarations now living in `src/middleware.ts` and
 * `src/lib/middleware/*.ts`. Each base declaration must appear exactly
 * once, with identical executable printer output and control comments whose
 * text and token attachment are unchanged, including leading and trailing trivia.
 * Imports and `export { ... }` re-exports are not declarations.
 * A declaration that is new, missing, duplicated, or edited is a failure,
 * except for exact before/after pairs and required exact additions below.
 * To record an intentional behavior change, hash normalizeDeclarationText
 * of the complete old and new declaration with SHA-256, add only that pair,
 * and add negative tests proving further edits still fail. Never waive a name.
 *
 * Also locks the top-level `if` and call statements (the Clerk init block
 * and `assertClerkProductionKeys()`). Those are not declarations, and a
 * split that rewrote them would still be a behavior change.
 *
 * Fail closed: a git error, a parse error, an empty declaration set, an
 * unnamed declaration, or a statement kind this script does not classify
 * exits 2. A real difference exits 1. Neither path exits 0.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { isMainModule } from "./lib/is-main.mjs";
import { declarationSourceText, normalizeDeclarationText } from "./source-comment-directive-guard.mjs";
export { normalizeDeclarationText } from "./source-comment-directive-guard.mjs";

// #518: pass req.nextUrl.pathname alongside nonce to select the standalone
// consent CSP. These pairs cover the entire declaration, including directives.
const APPROVED_DECLARATION_EDITS = new Map([
  ["if:isClerkConfigured", { before: "d4beac48df61a7529a1d81a6a4f93b6bc4e3842293eedf3a3ae457298047fa95", after: "453d2606d4ea7a5378afb0dcb0c3ae987894cff33d05fcb4c574172e58bb6582", }],
  // #529: require consent before tracking cookies and expire them after withdrawal.
  ["captureMarketingAttribution", {
    before: "7ec8af60410c9dd8782c1ccef77e776645c07ee30ce49def211c163da0228499",
    after: "f575962b11f26260477d2bd81a71377846568b13df157623010df17b49e24939",
  }],
  ["nextWithCsp", [
    {
      before: "199d31a9e12439911d45c3b1ac96d6bb0349beddb489af1f54361961bd7d578e",
      after: "f8f03df4d26ac527d63e99ca932792d5c3960eb7ff96d99b647a9b05ac86eb82",
    },
    // #144: overwrite origin metadata from the serving request URL.
    { before: "f8f03df4d26ac527d63e99ca932792d5c3960eb7ff96d99b647a9b05ac86eb82", after: "6811f64312079e0aa8d17311cf0c6cf5eb54288de62cd7bd214280f519780b64" },
    // #144: derive public origin using the explicit trusted-proxy model.
    { before: "f8f03df4d26ac527d63e99ca932792d5c3960eb7ff96d99b647a9b05ac86eb82", after: "aa6a7bddab8b9c26ebf9a7e8abcea822391de91c053c7de0e41b389dc24a4ecb" },
  ]],
  ["withCspHeader", {
    before: "b6f292575de737aa92ae6a285fc609afaf6062c3ebe09a99079418888e41d44c",
    after: "fcf7ac5660b7b888af446fefc6c36cadf1d2b7f6ad31e58f3d3d010b4e1858d3",
  }],
  // #528: gate event requests and mapped domains before rendering; keep static-file exclusions.
  ["middleware", { before: "01bb5533792e81f7c8ab56f71198f462e48e1df28edf07e29eb2c5141c0c14d1", after: "8aee8a6682c3bde6615c75077856327cecbf9c9d1a045636b73bc6dc756bcc20", }],
  ["config", { before: "6531aeaa6cc8c0170c9305cec8470e70c20b24d0e633339686ff84681b18043b", after: "b39f6926be23987d1631b0898ba5898dce859305d0f470b6b1d553e1cefbce19", }],
  ["rewriteCustomDomainHost", [
    { before: "014d226f08feaacf8d3697f93f0e87c1cca56c3901ebd628d48f83433fd44c37", after: "23acabdda4fed47825b234409ee5607acf5d7b4732358cad0c1fa041cee0769f", },
    // #144: overwrite origin metadata from the serving request URL.
    { before: "23acabdda4fed47825b234409ee5607acf5d7b4732358cad0c1fa041cee0769f", after: "aa3d47f2ac18b6fda5e7fb8d35a2c6f7dcded3b9c44993f251d7966b5530bab1" },
    // #144: derive public origin using the explicit trusted-proxy model.
    { before: "23acabdda4fed47825b234409ee5607acf5d7b4732358cad0c1fa041cee0769f", after: "b1b368ad16e3b96b9bcd8a5aa136f06dc6e4a0bcd4b8f3a9ad04063bb66e537a" },
  ]],
]);

const APPROVED_DECLARATION_ADDITIONS = new Map([
  ["enforceEventAccess", { file: "src/lib/middleware/event-access.ts", kind: "function", after: "9b32d4c0a468dd6c251798250931449c5257d1216cd3a4f80d7d2952df5920ff",
  }],
]);

const DECLARATION_KINDS = new Set([
  "function",
  "const",
  "let",
  "var",
  "type",
  "interface",
  "class",
  "enum",
]);

/**
 * @param {string} fileName
 * @param {string} source
 * @returns {{ ok: true, declarations: { name: string, kind: string, text: string }[], anchored: { name: string, text: string }[] } | { ok: false, error: string }}
 */
export function parseTopLevel(fileName, source) {
  const sf = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  if (!sf.parseDiagnostics) {
    return {
      ok: false,
      error: `${fileName}: parser did not report diagnostics — cannot evaluate`,
    };
  }
  if (sf.parseDiagnostics.length > 0) {
    const first = sf.parseDiagnostics[0];
    const message =
      typeof first.messageText === "string"
        ? first.messageText
        : first.messageText.messageText;
    return { ok: false, error: `${fileName}: cannot parse (${message})` };
  }

  /** @type {{ name: string, kind: string, text: string }[]} */
  const declarations = [];
  /** @type {{ name: string, text: string }[]} */
  const anchored = [];

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) {
      continue;
    }
    if (ts.isFunctionDeclaration(stmt)) {
      if (!stmt.name) {
        return { ok: false, error: `${fileName}: unnamed function declaration` };
      }
      declarations.push({
        name: stmt.name.text,
        kind: "function",
        text: declarationSourceText(sf, stmt),
      });
      continue;
    }
    if (ts.isVariableStatement(stmt)) {
      if (stmt.declarationList.declarations.length !== 1) {
        return {
          ok: false,
          error: `${fileName}: multi-declarator statement cannot be compared as one binding`,
        };
      }
      const decl = stmt.declarationList.declarations[0];
      if (!ts.isIdentifier(decl.name)) {
        return {
          ok: false,
          error: `${fileName}: non-identifier binding cannot be named`,
        };
      }
      const flags = stmt.declarationList.flags;
      const kind =
        flags & ts.NodeFlags.Const
          ? "const"
          : flags & ts.NodeFlags.Let
            ? "let"
            : "var";
      declarations.push({
        name: decl.name.text,
        kind,
        text: declarationSourceText(sf, stmt),
      });
      continue;
    }
    if (ts.isTypeAliasDeclaration(stmt)) {
      declarations.push({
        name: stmt.name.text,
        kind: "type",
        text: declarationSourceText(sf, stmt),
      });
      continue;
    }
    if (ts.isInterfaceDeclaration(stmt)) {
      declarations.push({
        name: stmt.name.text,
        kind: "interface",
        text: declarationSourceText(sf, stmt),
      });
      continue;
    }
    if (ts.isClassDeclaration(stmt)) {
      if (!stmt.name) {
        return { ok: false, error: `${fileName}: unnamed class declaration` };
      }
      declarations.push({
        name: stmt.name.text,
        kind: "class",
        text: declarationSourceText(sf, stmt),
      });
      continue;
    }
    if (ts.isEnumDeclaration(stmt)) {
      declarations.push({
        name: stmt.name.text,
        kind: "enum",
        text: declarationSourceText(sf, stmt),
      });
      continue;
    }
    if (ts.isExpressionStatement(stmt)) {
      const text = stmt.getText(sf);
      const call = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(text.trim());
      if (!call) {
        return {
          ok: false,
          error: `${fileName}: expression statement is not a plain call (${text.slice(0, 40)})`,
        };
      }
      anchored.push({ name: `call:${call[1]}`, text: declarationSourceText(sf, stmt) });
      continue;
    }
    if (ts.isIfStatement(stmt)) {
      const condition = stmt.expression.getText(sf).replace(/\s+/g, " ").trim();
      anchored.push({ name: `if:${condition}`, text: declarationSourceText(sf, stmt) });
      continue;
    }
    return {
      ok: false,
      error: `${fileName}: unclassified statement ${ts.SyntaxKind[stmt.kind]}`,
    };
  }

  for (const decl of declarations) {
    if (!DECLARATION_KINDS.has(decl.kind)) {
      return { ok: false, error: `${fileName}: bad kind ${decl.kind}` };
    }
  }
  return { ok: true, declarations, anchored };
}

/**
 * @param {string} baseSource
 * @param {{ name: string, source: string }[]} afterFiles
 */
export function evaluateSources(baseSource, afterFiles) {
  const base = parseTopLevel("src/middleware.ts", baseSource);
  if (!base.ok) {
    return { status: "cannot-evaluate", error: base.error, baseCount: 0 };
  }
  if (base.declarations.length === 0) {
    return {
      status: "cannot-evaluate",
      error: "base src/middleware.ts has no top-level declarations",
      baseCount: 0,
    };
  }

  /** @type {{ name: string, kind: string, text: string, file: string }[]} */
  const afterDecls = [];
  /** @type {{ name: string, text: string }[]} */
  const afterAnchored = [];
  for (const file of afterFiles) {
    const parsed = parseTopLevel(file.name, file.source);
    if (!parsed.ok) {
      return {
        status: "cannot-evaluate",
        error: parsed.error,
        baseCount: base.declarations.length,
      };
    }
    afterDecls.push(...parsed.declarations.map((decl) => ({ ...decl, file: file.name })));
    afterAnchored.push(...parsed.anchored);
  }
  if (afterDecls.length === 0) {
    return {
      status: "cannot-evaluate",
      error: "after tree has no top-level declarations",
      baseCount: base.declarations.length,
    };
  }

  /** @type {string[]} */
  const problems = [];
  /** @type {Map<string, { kind: string, text: string, file: string, count: number }>} */
  const afterByName = new Map();
  for (const decl of afterDecls) {
    const prev = afterByName.get(decl.name);
    if (!prev) {
      afterByName.set(decl.name, {
        kind: decl.kind,
        text: decl.text,
        file: decl.file,
        count: 1,
      });
      continue;
    }
    prev.count += 1;
  }
  for (const [name, entry] of afterByName) {
    if (entry.count !== 1) {
      problems.push(`mismatch: ${name} appears ${entry.count} times`);
    }
  }

  /** @type {Set<string>} */
  const baseNames = new Set();
  for (const decl of base.declarations) {
    if (baseNames.has(decl.name)) {
      return {
        status: "cannot-evaluate",
        error: `base declaration ${decl.name} is already duplicated`,
        baseCount: base.declarations.length,
      };
    }
    baseNames.add(decl.name);
    const found = afterByName.get(decl.name);
    if (!found) {
      problems.push(`mismatch: ${decl.name} missing after split`);
      continue;
    }
    if (found.kind !== decl.kind) {
      problems.push(
        `mismatch: ${decl.name} kind ${decl.kind} became ${found.kind}`,
      );
    }
    const left = normalizeDeclarationText(decl.text);
    const right = normalizeDeclarationText(found.text);
    if (left !== right) {
      // Retain historical exact pairs when a declaration gains another approved edit.
      const approved = [APPROVED_DECLARATION_EDITS.get(decl.name)].flat();
      if (!approved.some((pair) => pair &&
          createHash("sha256").update(left).digest("hex") === pair.before &&
          createHash("sha256").update(right).digest("hex") === pair.after)) {
        problems.push(`mismatch: ${decl.name} text differs`);
      }
    }
  }
  for (const name of afterByName.keys()) {
    if (!baseNames.has(name) && !APPROVED_DECLARATION_ADDITIONS.has(name)) {
      problems.push(`mismatch: ${name} is new`);
    }
  }
  // Require additions for the real middleware baseline, including after merge.
  // Small synthetic fixtures remain useful for exercising the general sensor.
  if (baseNames.has("middleware")) {
    for (const [name, approved] of APPROVED_DECLARATION_ADDITIONS) {
      const found = afterByName.get(name);
      if (!found || found.file !== approved.file || found.kind !== approved.kind ||
          createHash("sha256").update(normalizeDeclarationText(found.text)).digest("hex") !== approved.after) {
        problems.push(`mismatch: ${name} required exact addition differs`);
      }
    }
  } else {
    for (const name of APPROVED_DECLARATION_ADDITIONS.keys()) {
      if (afterByName.has(name) && !baseNames.has(name)) problems.push(`mismatch: ${name} is new`);
    }
  }

  const anchorProblems = diffAnchored(base.anchored, afterAnchored);
  if (anchorProblems.error) {
    return {
      status: "cannot-evaluate",
      error: anchorProblems.error,
      baseCount: base.declarations.length,
    };
  }
  problems.push(...anchorProblems.problems);

  return {
    status: problems.length === 0 ? "ok" : "mismatch",
    problems,
    baseCount: base.declarations.length,
    names: base.declarations.map((decl) => decl.name),
  };
}

/**
 * @param {{ name: string, text: string }[]} baseAnchored
 * @param {{ name: string, text: string }[]} afterAnchored
 */
function diffAnchored(baseAnchored, afterAnchored) {
  /** @type {Map<string, string>} */
  const baseMap = new Map();
  for (const stmt of baseAnchored) {
    if (baseMap.has(stmt.name)) {
      return {
        error: `base anchored statement ${stmt.name} is duplicated`,
        problems: [],
      };
    }
    baseMap.set(stmt.name, stmt.text);
  }
  /** @type {Map<string, string>} */
  const afterMap = new Map();
  for (const stmt of afterAnchored) {
    if (afterMap.has(stmt.name)) {
      return {
        error: `anchored statement ${stmt.name} appears more than once`,
        problems: [],
      };
    }
    afterMap.set(stmt.name, stmt.text);
  }
  /** @type {string[]} */
  const problems = [];
  for (const [name, text] of baseMap) {
    const found = afterMap.get(name);
    if (found === undefined) {
      problems.push(`mismatch: ${name} missing after split`);
      continue;
    }
    const left = normalizeDeclarationText(text);
    const right = normalizeDeclarationText(found);
    if (left !== right) {
      const approved = APPROVED_DECLARATION_EDITS.get(name);
      if (!approved || createHash("sha256").update(left).digest("hex") !== approved.before ||
          createHash("sha256").update(right).digest("hex") !== approved.after) {
        problems.push(`mismatch: ${name} text differs`);
      }
    }
  }
  for (const name of afterMap.keys()) {
    if (!baseMap.has(name)) {
      problems.push(`mismatch: ${name} is new`);
    }
  }
  return { error: null, problems };
}

function git(args) {
  try {
    return execFileSync("git", args, {
      encoding: "utf8",
      cwd: process.cwd(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`git ${args.join(" ")} failed: ${message}`);
  }
}

function loadAfterFiles() {
  const files = [
    {
      name: "src/middleware.ts",
      source: readFileSync("src/middleware.ts", "utf8"),
    },
  ];
  const dir = "src/lib/middleware";
  let entries = [];
  try {
    entries = readdirSync(dir);
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      return files;
    }
    throw new Error(`cannot read ${dir}: ${err instanceof Error ? err.message : err}`);
  }
  const tsFiles = entries.filter((name) => name.endsWith(".ts") && !name.endsWith(".d.ts")).sort();
  if (tsFiles.length === 0) {
    throw new Error(`${dir} exists but contains no TypeScript modules`);
  }
  for (const name of tsFiles) {
    const filePath = path.join(dir, name);
    files.push({ name: filePath, source: readFileSync(filePath, "utf8") });
  }
  return files;
}

function main() {
  let result;
  try {
    // --base <sha> pins the comparison; repository tests resolve origin/main.
    const baseFlag = process.argv.indexOf("--base");
    const baseSha =
      baseFlag !== -1
        ? String(process.argv[baseFlag + 1] ?? "").trim()
        : git(["merge-base", "HEAD", "origin/main"]).trim();
    if (!/^[0-9a-f]{40}$/.test(baseSha)) {
      throw new Error(`base sha is not a full sha: ${JSON.stringify(baseSha)}`);
    }
    const baseModules = git(["ls-tree", "-r", "--name-only", baseSha, "src/lib/middleware"]).trim().split("\n").filter((name) => name.endsWith(".ts"));
    const baseSource = ["src/middleware.ts", ...baseModules].map((name) => git(["show", `${baseSha}:${name}`])).join("\n");
    if (!baseSource.trim()) {
      throw new Error("base src/middleware.ts blob is empty");
    }
    result = evaluateSources(baseSource, loadAfterFiles());
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`CANNOT EVALUATE: ${message}`);
    process.exit(2);
  }

  console.log(`base-declarations: ${result.baseCount}`);
  if (result.status === "cannot-evaluate") {
    console.error(`CANNOT EVALUATE: ${result.error}`);
    process.exit(2);
  }
  if (result.names) {
    for (const name of result.names) console.log(name);
  }
  if (result.status === "mismatch") {
    for (const problem of result.problems) console.log(problem);
    process.exit(1);
  }
  console.log("ok");
}

if (isMainModule(import.meta.url)) {
  main();
}
