/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { isGuardSensorFile } from "./agent-quality-sensors-lib.mjs";
import { evaluateSources, normalizeDeclarationText, parseTopLevel } from "./check-middleware-split.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const CURRENT_CUSTOM_DOMAIN_ROUTING = `  // Routing requires an authority header; a request-URL fallback is metadata only.
  if (!req.headers.has("host") && !req.headers.has("x-forwarded-host")) return null;
  // Never rewrite API, static, or auth surfaces through the event path.
  const { pathname } = req.nextUrl;
  if (
    pathname.startsWith("/api/") ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/sign-in") ||
    pathname.startsWith("/sign-up") ||
    pathname.startsWith("/embed/") ||
    pathname.startsWith("/organizer")
  ) {
    return null;
  }

  const servingOrigin = publicServingOrigin(req);
  if (!servingOrigin) {
    // Malformed forwarding cannot select a domain. A direct platform request
    // can still continue without using any of that metadata.
    const directHeaders = new Headers(req.headers);
    directHeaders.delete("x-forwarded-host");
    directHeaders.delete("x-forwarded-proto");
    const directOrigin = publicServingOrigin({ headers: directHeaders, nextUrl: req.nextUrl });
    if (directOrigin && isPlatformHost(new URL(directOrigin).hostname)) return null;
    return withCspHeader(new NextResponse(null, { status: 400 }), req);
  }
  const host = normalizeHostHeader(new URL(servingOrigin).host);
  if (!host || isPlatformHost(host)) return null;`;

const PREDECESSOR_CUSTOM_DOMAIN_ROUTING = `  const host = normalizeHostHeader(
    req.headers.get("x-forwarded-host") ?? req.headers.get("host"),
  );
  if (!host || isPlatformHost(host)) return null;

  // Never rewrite API, static, or auth surfaces through the event path.
  const { pathname } = req.nextUrl;
  if (
    pathname.startsWith("/api/") ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/sign-in") ||
    pathname.startsWith("/sign-up") ||
    pathname.startsWith("/embed/") ||
    pathname.startsWith("/organizer")
  ) {
    return null;
  }`;

for (const [name, declaration, binding, approvedOrigin, reverseEdits, beforeHash, currentHash, unsafeHash] of [
  ["src/lib/middleware/request-id.ts", "nextWithCsp", "requestHeaders", "publicServingOrigin(req) ?? \"\"", [],
    "f8f03df4d26ac527d63e99ca932792d5c3960eb7ff96d99b647a9b05ac86eb82",
    "aa6a7bddab8b9c26ebf9a7e8abcea822391de91c053c7de0e41b389dc24a4ecb",
    "6811f64312079e0aa8d17311cf0c6cf5eb54288de62cd7bd214280f519780b64"],
  ["src/lib/middleware/custom-domain.ts", "rewriteCustomDomainHost", "h", "servingOrigin",
    [[CURRENT_CUSTOM_DOMAIN_ROUTING, PREDECESSOR_CUSTOM_DOMAIN_ROUTING]],
    "23acabdda4fed47825b234409ee5607acf5d7b4732358cad0c1fa041cee0769f",
    "8a57cd300e1d32189a9d5b7f7b6accc2647858b120385026b87fd736a7cc562a",
    "aa3d47f2ac18b6fda5e7fb8d35a2c6f7dcded3b9c44993f251d7966b5530bab1"],
]) {
  test(`rejects the superseded request-URL declaration for ${declaration} (#144)`, () => {
    const current = readFileSync(path.join(root, name), "utf8");
    const getDeclaration = source => {
      const parsed = parseTopLevel(name, source);
      assert.equal(parsed.ok, true);
      return parsed.declarations.find(entry => entry.name === declaration).text;
    };
    const hash = source => createHash("sha256").update(normalizeDeclarationText(source)).digest("hex");
    const currentDeclaration = getDeclaration(current);
    const approvedStatement = `${binding}.set(CSP_REQUEST_ORIGIN_HEADER, ${approvedOrigin});`;
    // Reverse the exact approved edit so this stays valid when origin/main already contains it.
    let baseDeclaration = currentDeclaration;
    for (const [approved, predecessor] of [[approvedStatement, ""], ...reverseEdits]) {
      assert.equal(baseDeclaration.split(approved).length, 2);
      baseDeclaration = baseDeclaration.replace(approved, predecessor);
    }
    const before = current.replace(currentDeclaration, baseDeclaration);
    const unsafeDeclaration = baseDeclaration.replace(
      `${binding}.set(CSP_NONCE_HEADER, nonce);`,
      `${binding}.set(CSP_REQUEST_ORIGIN_HEADER, req.nextUrl.origin);\n${binding}.set(CSP_NONCE_HEADER, nonce);`,
    );
    assert.equal(hash(baseDeclaration), beforeHash);
    assert.equal(hash(currentDeclaration), currentHash);
    assert.equal(hash(unsafeDeclaration), unsafeHash);
    assert.equal(evaluateSources(before, [{ name, source: current }]).status, "ok");
    const mutated = current.replace(currentDeclaration, unsafeDeclaration);
    assert.notEqual(mutated, current);
    assert.equal(evaluateSources(before, [{ name, source: mutated }]).status, "mismatch");
    assert.equal(evaluateSources(current, [{ name, source: current }]).status, "ok", "post-merge baseline");
    assert.equal(evaluateSources(current, [{ name, source: mutated }]).status, "mismatch");
  });
}

test("only the exact OAuth pathname additions to both CSP declarations are accepted (#518)", () => {
  // Literal pre-change declarations keep the test valid after #518 merges.
  const before = `
const REQUEST_ID_HEADER = "x-request-id";
function nextWithCsp(req: NextRequest): NextResponse {
  const nonce = createCspNonce();
  const csp = buildContentSecurityPolicy({ nonce });
  const requestId = resolveRequestId(req);
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set(CSP_NONCE_HEADER, nonce);
  // Next reads CSP from the request during render to attach nonces.
  requestHeaders.set("Content-Security-Policy", csp);
  requestHeaders.set(REQUEST_ID_HEADER, requestId);
  // Expose the pathname to server layouts that enforce route-aware access gates.
  requestHeaders.set("x-pathname", req.nextUrl.pathname);

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });
  response.headers.set("Content-Security-Policy", csp);
  return withRequestId(response, requestId);
}

/** Attach the same CSP policy to redirects / non-next responses. */
function withCspHeader(response: NextResponse, req: NextRequest): NextResponse {
  // Prefer reusing a nonce already minted on this request if present.
  const existing = req.headers.get(CSP_NONCE_HEADER);
  const nonce = existing && existing.length > 0 ? existing : createCspNonce();
  response.headers.set(
    "Content-Security-Policy",
    buildContentSecurityPolicy({ nonce }),
  );
  return withRequestId(response, resolveRequestId(req));
}
`;
  const after = before.replaceAll(
    "buildContentSecurityPolicy({ nonce })",
    "buildContentSecurityPolicy({ nonce, pathname: req.nextUrl.pathname })",
  );
  assert.notEqual(before, after);
  const evaluate = (source, base = before) => evaluateSources(base, [{ name: "src/lib/middleware/request-id.ts", source }]);
  assert.equal(evaluate(after).status, "ok");
  for (const changed of [
    after.replaceAll("pathname: req.nextUrl.pathname", "pathname: req.nextUrl.pathname + '/extra'"),
    after.replaceAll("{ nonce, pathname:", "{ pathname:"),
    after.replace('requestHeaders.set("x-pathname", req.nextUrl.pathname);', ""),
    after.replace("return withRequestId(response, resolveRequestId(req));", "return response;"),
    after.replace('const REQUEST_ID_HEADER = "x-request-id";', 'const REQUEST_ID_HEADER = "x-other-id";'),
    after + "\nfunction extra() {}\n",
  ]) assert.equal(evaluate(changed).status, "mismatch", changed);
  // An exception is a specific before/after pair, never a waiver by declaration name.
  assert.equal(evaluate(after, before.replace("const nonce = createCspNonce();", 'const nonce = "fixed";')).status, "mismatch");
});

test("identical declarations pass, including trailing whitespace and CRLF", () => {
  const base = "export function alpha() {\n  return 1;  \r\n}\r\n";
  const after = "export function alpha() {\n  return 1;\n}\n";
  const result = evaluateSources(base, [{ name: "src/middleware.ts", source: after }]);
  assert.equal(result.status, "ok");
  assert.equal(result.baseCount, 1);
  assert.deepEqual(result.names, ["alpha"]);
});

test("comment-only declaration edits pass while executable edits still fail", () => {
  const base = `function compilePattern() {
  // Historical explanation.
  return 1;
}
`;
  const commentOnly = `function compilePattern() {
  // Explain the current invariant.
  return 1;
}
`;
  const same = evaluateSources(base, [
    { name: "src/lib/middleware/routes.ts", source: commentOnly },
  ]);
  assert.equal(same.status, "ok");

  const changed = evaluateSources(base, [
    {
      name: "src/lib/middleware/routes.ts",
      source: commentOnly.replace("return 1", "return 2"),
    },
  ]);
  assert.equal(changed.status, "mismatch");

  for (const [before, after] of [
    ["function value() { return /a\\/\\/b/; }", "function value() { return /a\\/\\/c/; }"],
    ["function value() { return `a ${1} // first`; }", "function value() { return `a ${1} // second`; }"],
  ]) {
    const result = evaluateSources(before, [
      { name: "src/lib/middleware/routes.ts", source: after },
    ]);
    assert.equal(result.status, "mismatch");
  }
});

test("a one-character body change names the declaration and does not pass", () => {
  const base = "function compilePattern() {\n  return 1;\n}\n";
  const after = "function compilePattern() {\n  return 2;\n}\n";
  const result = evaluateSources(base, [{ name: "src/lib/middleware/routes.ts", source: after }]);
  assert.equal(result.status, "mismatch");
  assert.equal(result.baseCount, 1);
  assert.ok(result.problems.some((problem) => problem.includes("compilePattern")));
});

test("a new declaration, a missing declaration, and a duplicate are mismatches", () => {
  const base = "const A = 1;\nfunction b() {}\n";
  const added = evaluateSources(base, [
    { name: "src/middleware.ts", source: "const A = 1;\nfunction b() {}\nfunction extra() {}\n" },
  ]);
  assert.equal(added.status, "mismatch");
  assert.ok(added.problems.some((problem) => problem.includes("extra")));

  const missing = evaluateSources(base, [
    { name: "src/middleware.ts", source: "const A = 1;\n" },
  ]);
  assert.equal(missing.status, "mismatch");
  assert.ok(missing.problems.some((problem) => problem.includes("b")));

  const duplicated = evaluateSources(base, [
    { name: "src/middleware.ts", source: "const A = 1;\nfunction b() {}\n" },
    { name: "src/lib/middleware/routes.ts", source: "function b() {}\n" },
  ]);
  assert.equal(duplicated.status, "mismatch");
  assert.ok(duplicated.problems.some((problem) => problem.includes("b") && problem.includes("2")));
});

test("imports and re-exports are not new declarations", () => {
  const base = "function compilePattern() {\n  return 1;\n}\n";
  const after = `import type { NextRequest } from "next/server";
function compilePattern() {
  return 1;
}
export { compilePattern };
`;
  const result = evaluateSources(base, [{ name: "src/lib/middleware/routes.ts", source: after }]);
  assert.equal(result.status, "ok");
});

test("an unparseable file, an empty base, and an unclassified statement cannot evaluate", () => {
  const broken = evaluateSources("function {\n", [
    { name: "src/middleware.ts", source: "function {\n" },
  ]);
  assert.equal(broken.status, "cannot-evaluate");

  const empty = evaluateSources("import { x } from \"./x\";\n", [
    { name: "src/middleware.ts", source: "import { x } from \"./x\";\n" },
  ]);
  assert.equal(empty.status, "cannot-evaluate");
  assert.equal(empty.baseCount, 0);

  const namespace = evaluateSources("namespace Hidden { export const x = 1 }\n", [
    { name: "src/middleware.ts", source: "namespace Hidden { export const x = 1 }\n" },
  ]);
  assert.equal(namespace.status, "cannot-evaluate");
  assert.match(namespace.error, /unclassified/);
});

test("the Clerk if-block and the assert call are locked text, not skipped", () => {
  const base = `assertClerkProductionKeys();
const ready = true;
if (isClerkConfigured) {
  ready;
}
`;
  const same = evaluateSources(base, [{ name: "src/middleware.ts", source: base }]);
  assert.equal(same.status, "ok");

  const edited = evaluateSources(base, [
    {
      name: "src/middleware.ts",
      source: `assertClerkProductionKeys();
const ready = true;
if (isClerkConfigured) {
  ready;
  extra;
}
`,
    },
  ]);
  assert.equal(edited.status, "mismatch");
  assert.ok(edited.problems.some((problem) => problem.includes("if:isClerkConfigured")));
});

// The review base includes the middleware's already-split modules.
// Resolved inside the test so the other cases still run without an origin/main ref.
test("the repo tree matches origin/main middleware declarations plus exact approved edits", () => {
  const BASE_SHA = execFileSync("git", ["rev-parse", "origin/main"], { cwd: root, encoding: "utf8" }).trim();
  const result = spawnSync(process.execPath, ["scripts/check-middleware-split.mjs", "--base", BASE_SHA], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
  assert.match(result.stdout, /^base-declarations: (\d+)$/m);
  const count = Number(/^base-declarations: (\d+)$/m.exec(result.stdout)?.[1]);
  assert.ok(count > 0);
  assert.match(result.stdout, /\nok\n$/);
  const names = result.stdout
    .split("\n")
    .filter((line) => line && line !== "ok" && !line.startsWith("base-declarations:"));
  assert.equal(names.length, count);
  assert.equal(new Set(names).size, count);
});

test("event access accepts only the exact declaration changes and required addition (#528)", () => {
  const basePaths = ["src/middleware.ts", ...execFileSync("git", ["ls-tree", "-r", "--name-only", "origin/main", "src/lib/middleware"], { cwd: root, encoding: "utf8" }).trim().split("\n").filter((name) => name.endsWith(".ts"))];
  const base = basePaths.map((name) => execFileSync("git", ["show", `origin/main:${name}`], { cwd: root, encoding: "utf8" })).join("\n");
  const files = ["src/middleware.ts", ...readdirSync(path.join(root, "src/lib/middleware")).filter((name) => name.endsWith(".ts")).map((name) => `src/lib/middleware/${name}`)]
    .map((name) => ({ name, source: readFileSync(path.join(root, name), "utf8") }));
  assert.equal(evaluateSources(base, files).status, "ok");
  assert.equal(evaluateSources(files.map((file) => file.source).join("\n"), files).status, "ok", "post-merge baseline");
  for (const [name, before, after] of [
    ["src/middleware.ts", "if (eventAccessResponse) return withCspHeader(eventAccessResponse, req);", "if (false) return withCspHeader(eventAccessResponse, req);"],
    ["src/middleware.ts", "if (eventAccessResponse) return withCspHeader(eventAccessResponse, request);", "if (false) return withCspHeader(eventAccessResponse, request);"],
    ["src/middleware.ts", "await auth.protect({", "await auth({"],
    ["src/middleware.ts", "if (!isProtectedRouteFallback(req.nextUrl.pathname))", "if (true)"],
    ["src/middleware.ts", "await handleEmbedRoute(req)", "null"],
    ["src/middleware.ts", "await rewriteCustomDomainHost(req)", "null"],
    ["src/middleware.ts", 'if (clerkMw) {', 'if (clerkMw) { await handleEmbedRoute(req);'],
    ["src/middleware.ts", 'runtime: "nodejs"', 'runtime: "edge"'],
    ["src/middleware.ts", '"/events/:path*",', ''],
    ["src/lib/middleware/custom-domain.ts", "if (accessResponse) return withCspHeader(accessResponse, req);", "if (false) return withCspHeader(accessResponse, req);"],
    ...[["if (!slug) return withCspHeader(new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'private, no-store' } }), req);", "if (!slug) return null;"], ["status: 404", "status: 200"], ["'private, no-store'", "'public, max-age=60'"]].map(([before, after]) => ["src/lib/middleware/custom-domain.ts", before, after]),
    ["src/lib/middleware/event-access.ts", "req.headers.set('x-event-shell', 'full')", "req.headers.set('x-event-shell', 'minimal')"],
    ["src/lib/middleware/event-access.ts", "const capability = await hasEventTicketAccess(req, slug, pathname)", "const capability = true"],
    ["src/lib/middleware/event-access.ts", "if (access.ok ||", "if (true ||"],
    ["src/lib/middleware/event-access.ts", "['next-router-state-tree', 'next-router-prefetch', 'next-router-segment-prefetch']", "['next-router-state-tree']"],
    ["src/lib/middleware/event-access.ts", " || eventTicketPath(pathname, match?.[1] ?? slug) || eventCapabilityRoute(pathname)", ""],
    ["src/lib/middleware/event-access.ts", "req.headers.get('sec-fetch-dest') === 'empty'", "false"],
    ["src/lib/middleware/event-access.ts", "req.headers.get('sec-fetch-mode') !== 'navigate'", "true"],
    ["src/lib/middleware/event-access.ts", "req.method === 'GET'", "req.method === 'POST'"],
    ["src/lib/middleware/event-access.ts", "'Content-Type': 'text/html'", "'Content-Type': 'text/x-component'"],
    ["src/lib/middleware/event-access.ts", "export async function enforceEventAccess(req: NextRequest, pathname = req.nextUrl.pathname) {", "export const enforceEventAccess = async (req: NextRequest, pathname = req.nextUrl.pathname) => {"],
  ]) {
    const file = files.find((file) => file.name === name);
    assert.ok(file.source.includes(before), before);
    const changed = files.map((file) => file.name === name ? { ...file, source: file.source.replace(before, after) } : file);
    assert.equal(evaluateSources(base, changed).status, "mismatch", before);
  }
  assert.equal(evaluateSources(base, files.filter((file) => !file.name.endsWith("/event-access.ts"))).status, "mismatch");
  const addition = files.find((file) => file.name.endsWith("/event-access.ts"));
  assert.equal(evaluateSources(base, files.map((file) => file === addition ? { ...file, name: "moved.ts" } : file)).status, "mismatch");
  assert.equal(evaluateSources(base, [...files, addition]).status, "mismatch");
  assert.equal(evaluateSources(base, files.map((file) => file === addition ? { ...file, source: file.source.replace("function enforceEventAccess", "function renamedEventAccess") } : file)).status, "mismatch");
  assert.equal(evaluateSources(base, [...files, { name: "extra.ts", source: "function extra() {}" }]).status, "mismatch");
  assert.ok(base.includes("await handleEmbedRoute(req)"));
  assert.equal(evaluateSources(base.replace("await handleEmbedRoute(req)", "await handleEmbedRoute(other)"), files).status, "mismatch");
});


test("moved declarations preserve every eslint and TypeScript directive verbatim", () => {
  for (const directive of ["// eslint-disable-next-line no-console -- reason", "/* eslint-disable no-console */", "// eslint-disable-line no-console", "/* eslint-enable no-console */", "// @ts-ignore -- reason", "// @ts-expect-error -- reason", "// @ts-check", "// @ts-nocheck"]) {
    const plain = "function alpha() {\n  return 1;\n}\n";
    const guarded = `function alpha() {\n  ${directive}\n  return 1;\n}\n`;
    assert.equal(evaluateSources(guarded, [{ name: "part.ts", source: guarded }]).status, "ok");
    assert.equal(evaluateSources(guarded, [{ name: "part.ts", source: plain }]).status, "mismatch", `removed ${directive}`);
    assert.equal(evaluateSources(plain, [{ name: "part.ts", source: guarded }]).status, "mismatch", `added ${directive}`);
    if (directive.includes("reason")) assert.equal(evaluateSources(guarded, [{ name: "part.ts", source: guarded.replace("reason", "changed reason") }]).status, "mismatch", "directive explanation changed");
  }
});

// Literal declarations keep this exact-pair proof stable after #529 merges.
test("only the exact consent-gated attribution declaration is accepted (#529)", () => {
  const before = `function captureMarketingAttribution(req: NextRequest, response: NextResponse) {
  const currentTouch = utmTouchFromSearchParams(req.nextUrl.searchParams);
  const refCode = normalizeReferralCode(req.nextUrl.searchParams.get("ref"));
  // Write attribution cookies only when UTM or referral data is present. Minting cos_vid on bare
  // event visits would force private/no-store responses and prevent public HTML cache hits.
  if (!hasUtmTouch(currentTouch) && !refCode) return response;

  const cookieOptions = {
    httpOnly: true,
    maxAge: ATTRIBUTION_COOKIE_MAX_AGE,
    path: "/",
    sameSite: "lax" as const,
    secure: req.nextUrl.protocol === "https:",
  };
  const visitorId = req.cookies.get(ATTRIBUTION_VISITOR_COOKIE)?.value;
  if (!visitorId) {
    response.cookies.set(ATTRIBUTION_VISITOR_COOKIE, crypto.randomUUID(), {
      ...cookieOptions,
      maxAge: 365 * 24 * 60 * 60,
    });
  }

  if (hasUtmTouch(currentTouch)) {
    const firstTouch =
      decodeUtmTouch(req.cookies.get(ATTRIBUTION_FIRST_COOKIE)?.value) ??
      currentTouch;
    response.cookies.set(
      ATTRIBUTION_FIRST_COOKIE,
      encodeUtmTouch(firstTouch),
      cookieOptions,
    );
    response.cookies.set(
      ATTRIBUTION_LAST_COOKIE,
      encodeUtmTouch(currentTouch),
      cookieOptions,
    );
  }

  // Persist inbound referral codes for conversion attribution. Count clicks in page/server helpers
  // because middleware does not access the database.
  if (refCode) {
    response.cookies.set(REFERRAL_COOKIE, refCode, {
      ...cookieOptions,
      maxAge: REFERRAL_COOKIE_MAX_AGE,
    });
  }

  return response;
}`;
  const after = `function captureMarketingAttribution(req: NextRequest, response: NextResponse) {
  if (parseMarketingConsent(req.headers.get("cookie")) === "denied") {
    expireTrackingCookies(req, response);
  }
  // /api/track owns attribution writes, including acceptance on the landing page.
  return response;
}`;
  const evaluate = (source, base = before) => evaluateSources(base, [{ name: "src/lib/middleware/attribution.ts", source }]);
  assert.equal(evaluate(after).status, "ok");
  for (const changed of [
    after.replace('parseMarketingConsent(req.headers.get("cookie"))', '"granted"'),
    after.replace('req.headers.get("cookie")', '(name) => req.cookies.get(name)?.value'),
    after.replace("expireTrackingCookies(req, response)", "void 0"),
    after.replace('=== "denied"', '!== "granted"'),
    after + "\nfunction extra() {}\n",
    after + "\n" + after,
  ]) {
    assert.notEqual(changed, after);
    assert.equal(evaluate(changed).status, "mismatch", changed);
  }
  const wrongBase = before.replace('crypto.randomUUID()', '"fixed"');
  assert.notEqual(wrongBase, before);
  assert.equal(evaluate(after, wrongBase).status, "mismatch");
});

test("mutation proof recognizes only the exact middleware declaration guard path (#529)", () => {
  assert.equal(isGuardSensorFile("scripts/check-middleware-split.mjs"), true);
  assert.equal(isGuardSensorFile("src/lib/marketing-consent-contract.ts"), true);
  for (const path of ["scripts/check-middleware-split.test.mjs", "scripts/check-middleware-split-extra.mjs", "src/lib/check-middleware-split.mjs", "src/lib/marketing-attribution.ts", "src/lib/marketing-consent.ts", "src/lib/marketing-consent-contract-extra.ts", "src/lib/marketing-consent-contract.test.ts", "src/lib/marketing-attribution-extra.ts", "src/lib/marketing-attribution.test.ts"]) {
    assert.equal(isGuardSensorFile(path), false, path);
  }
});

test("trusted CSP origin permits only exact public-origin assignments (#144)", () => {
  for (const [name, binding, expression] of [
    ["src/lib/middleware/request-id.ts", "requestHeaders", 'publicServingOrigin(req) ?? ""'],
    ["src/lib/middleware/custom-domain.ts", "h", "servingOrigin"],
  ]) {
    const after = readFileSync(path.join(root, name), "utf8");
    const assignment = `${binding}.set(CSP_REQUEST_ORIGIN_HEADER, ${expression});`;
    assert.equal(after.split(assignment).length, 2, "one unconditional origin overwrite");
    const before = execFileSync("git", ["show", `origin/main:${name}`], { cwd: root, encoding: "utf8" });
    const evaluate = (source, base = before) => evaluateSources(base, [{ name, source }]);
    assert.equal(evaluate(after).status, "ok");
    for (const replacement of [
      `${binding}.set(CSP_REQUEST_ORIGIN_HEADER, req.headers.get("origin"));`,
      `${binding}.set(CSP_REQUEST_ORIGIN_HEADER, req.nextUrl.hostname);`,
      `${binding}.set(CSP_REQUEST_ORIGIN_HEADER, req.nextUrl.origin);`,
      `if (!${binding}.has(CSP_REQUEST_ORIGIN_HEADER)) ${assignment}`,
      `${binding}.set(CSP_NONCE_HEADER, ${expression});`,
      "",
    ]) {
      assert.equal(evaluate(after.replace(assignment, replacement), after).status, "mismatch", replacement);
    }
    if (name.endsWith("custom-domain.ts")) {
      for (const [from, to] of [
        ['directHeaders.delete("x-forwarded-host");', ''],
        ['directHeaders.delete("x-forwarded-proto");', ''],
        ['pathname.startsWith("/api/")', 'false'],
        ['isPlatformHost(new URL(directOrigin).hostname)', 'true'],
      ]) {
        assert.ok(after.includes(from));
        assert.equal(evaluate(after.replace(from, to), after).status, "mismatch", from);
      }
      assert.equal(evaluate(after.replace('const servingOrigin = publicServingOrigin(req);', 'const servingOrigin = req.nextUrl.origin;')).status, "mismatch");
    }
    assert.equal(evaluate(after, before.replace("const nonce = createCspNonce();", 'const nonce = "fixed";')).status, "mismatch", "exact before is required too");
  }
});
