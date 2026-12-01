/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

const consumers = ["build-disposable-stamp-guard.mjs", "dsar-index-validity.mjs", "migration-ledger-renames.mjs", "neon-rehearsal-initialize.mjs", "neon-rehearsal-rollback.mjs"];
function inventory(sources) {
  const actual = Object.entries(sources).filter(([, source]) => /new (?:pg\.)?(?:Client|ClientImpl|Pool)\s*\(|pgConfigForDatabaseUrl/.test(source)).map(([file]) => file).sort();
  assert.deepEqual(actual, consumers);
  for (const file of consumers) {
    assert.match(sources[file], /import \{[^}]*pgConfigForDatabaseUrl[^}]*\} from ["']\.\/lib\/maintenance-database-policy\.mjs["']/);
    assert.doesNotMatch(sources[file], /new (?:pg\.)?(?:Client|ClientImpl|Pool)\s*\(\s*\{/);
    assert.doesNotMatch(sources[file], /from ["']\.\/neon-rehearsal-rollback\.mjs["']/);
  }
}
function sources() {
  return Object.fromEntries(readdirSync("scripts", { recursive: true }).filter(file => file.endsWith(".mjs") && !file.endsWith(".test.mjs") && file !== "lib/maintenance-database-policy.mjs").map(file => [file, readFileSync(`scripts/${file}`, "utf8")]));
}
test("every direct maintenance client consumes the shared TLS policy", () => inventory(sources()));
test("maintenance inventory rejects a raw client and a missing policy consumer", () => {
  const original = sources();
  assert.throws(() => inventory({ ...original, "untracked-maintenance.mjs": "new pg.Client({ connectionString: url })" }));
  for (const file of consumers) {
    assert.throws(() => inventory({ ...original, [file]: original[file].replace("pgConfigForDatabaseUrl", "unverifiedConfig") }));
    assert.throws(() => inventory({ ...original, [file]: original[file] + "\nnew pg.Client({ connectionString: url });" }));
  }
});
function assertGuide(text, file) {
  for (const phrase of ["migration ledger, rehearsal rollback, DSAR index verifier", "disposable-stamp guard, and rehearsal initializer", "certificate chain and the URL's DNS name or IP address", "sslmode=require&sslaccept=strict", "no separate Prisma URL is required"])
    assert.ok(text.includes(phrase), `${file}: ${phrase}`);
  assert.doesNotMatch(text, /Both maintenance clients|two Node `pg` maintenance clients|DNS targets also\s+verify hostnames|use a separate Prisma config/);
}
test("deployment guides describe the full inventory and exact identity policy", () => {
  for (const file of ["docs/DEPLOYMENT.md", "docs/user/self-hosting.md"]) assertGuide(readFileSync(file, "utf8"), file);
});
test("documentation guard refuses retained contradictory claims including wrapped lines", () => {
  const text = readFileSync("docs/DEPLOYMENT.md", "utf8");
  for (const oldClaim of ["Both maintenance clients", "two Node `pg` maintenance clients", "DNS targets also\nverify hostnames", "use a separate Prisma config"])
    assert.throws(() => assertGuide(`${text}\n${oldClaim}`, "negative fixture"));
});
