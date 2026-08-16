#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync, readdirSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Deliberate provider boundaries and legacy integration seams. New product
 * authorization code belongs behind src/lib/identity instead of growing this
 * list. Client widgets, middleware, provisioning, and raw-request MCP auth
 * necessarily remain SDK-aware during the incremental migration.
 */
export const ALLOWED_CLERK_IMPORT_FILES = new Set([
  "src/lib/identity/clerk.ts",
  "src/middleware.ts",
  "src/app/setup/actions.ts",
  "src/app/setup/setup-client.tsx",
  "src/app/sign-in/[[...sign-in]]/page.tsx",
  "src/app/sign-up/[[...sign-up]]/page.tsx",
  "src/components/account-user-button.tsx",
  "src/components/bug-reporter.tsx",
  "src/components/qa-walkthrough-panel.tsx",
  "src/components/clerk-provider-wrapper.tsx",
  "src/app/(public)/profile/clerk-account-section.tsx",
  "src/app/(public)/events/[eventSlug]/schedule/session-signup-form.tsx",
  "src/lib/mcp-admin-users.ts",
  "src/lib/mcp-auth.ts",
  "src/lib/meetup-member-link.ts",
  // #1190: OAuth authorize endpoint does the same raw mcpAdmin publicMetadata
  // lookup as mcp-auth.ts's Clerk-JWT path — same exception category, not a
  // new one. resolveClerkIdentity()'s IdentityActor drops publicMetadata
  // down to a derived `role` string, which loses the mcpAdmin bit this route
  // needs.
  "src/app/api/oauth/authorize/route.ts",
  // #1144: ephemeral Clerk profile provisioning for bulk imports and the
  // repaired claim flow both do raw Clerk Admin API lookups (getUserList /
  // createUser / getUser) — same exception category as mcp-admin-users.ts.
  "src/lib/ephemeral-clerk-user.ts",
  "src/lib/registration-claim.ts",
  // #1222: Clerk application invitations + sign-in tokens for partner
  // onboarding. Product code talks to this adapter; it is the only new
  // Backend API import. The redeem client uses the ticket strategy the
  // same way /sign-up does.
  "src/lib/identity/clerk-invitations.ts",
  "src/app/(public)/partner-onboarding/redeem/redeem-client.tsx",
]);

const DIRECT_CLERK_IMPORT =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)\s*["'`]?\s*@clerk(?:\/|["'`])/;
const IDENTITY_TEST_OVERRIDE = /\bsetIdentityProviderForTests\b/;
const IDENTITY_TEST_OVERRIDE_DEFINITION = "src/lib/identity/provider.ts";
const CODE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);

export function findForbiddenClerkImports(
  entries,
  allowed = ALLOWED_CLERK_IMPORT_FILES
) {
  return entries
    .filter(({ path, source }) =>
      DIRECT_CLERK_IMPORT.test(source) && !allowed.has(path)
    )
    .map(({ path }) => path)
    .sort();
}

export function findForbiddenIdentityTestOverrides(entries) {
  return entries
    .filter(
      ({ path, source }) =>
        path !== IDENTITY_TEST_OVERRIDE_DEFINITION &&
        IDENTITY_TEST_OVERRIDE.test(source)
    )
    .map(({ path }) => path)
    .sort();
}

export function findForbiddenBoundaryUsages(
  entries,
  allowed = ALLOWED_CLERK_IMPORT_FILES
) {
  return [
    ...new Set([
      ...findForbiddenClerkImports(entries, allowed),
      ...findForbiddenIdentityTestOverrides(entries),
    ]),
  ].sort();
}

function fileEntry(absolute) {
  return {
    path: relative(process.cwd(), absolute).split("\\").join("/"),
    source: readFileSync(absolute, "utf8"),
  };
}

function sourceEntries(rootDir) {
  const entries = [];
  const walk = (dir) => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const absolute = join(dir, item.name);
      if (item.isDirectory()) {
        walk(absolute);
        continue;
      }
      if (
        !CODE_EXTENSIONS.has(extname(item.name))
      ) {
        continue;
      }
      entries.push(fileEntry(absolute));
    }
  };
  walk(rootDir);
  return entries;
}

export function checkClerkImportBoundary(rootDir = resolve("src")) {
  const projectRoot = resolve(rootDir, "..");
  const rootEntries = readdirSync(projectRoot, { withFileTypes: true })
    .filter(
      (item) => item.isFile() && CODE_EXTENSIONS.has(extname(item.name))
    )
    .map((item) => fileEntry(join(projectRoot, item.name)));
  return findForbiddenBoundaryUsages([
    ...sourceEntries(rootDir),
    ...rootEntries,
  ]);
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const forbidden = checkClerkImportBoundary();
  if (forbidden.length > 0) {
    console.error(
      "Forbidden Clerk coupling or identity test override in product code:\n" +
        forbidden.map((path) => `- ${path}`).join("\n")
    );
    process.exit(1);
  }
  console.log("Clerk import boundary: PASS");
}
