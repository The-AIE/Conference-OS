/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { access, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { rootCertificates } from "node:tls";
import { fileURLToPath } from "node:url";

import { checkOperationalDocContracts, markdownReader } from "./check-front-door-docs.mjs";
import { prismaDatabaseUrl } from "./lib/maintenance-database-policy.mjs";
import { markdownAnalysis, markdownLineRecords } from "./markdown-anchor-contracts.mjs";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const userDocsRoot = path.join(repoRoot, "docs", "user");
const imagesRoot = path.join(repoRoot, "public", "help", "images", "1.0");
const manifestPath = path.join(imagesRoot, "manifest.json");
const organizerNavRoot = path.join(
  repoRoot,
  "src",
  "app",
  "(admin)",
  "organizer",
  "_nav",
);

const requiredGuides = [
  "README.md",
  "organizer.md",
  "event-setup-how-to.md",
  "program-how-to.md",
  "audience-operations-how-to.md",
  "crm-partners-support-how-to.md",
  "outreach-reporting-how-to.md",
  "operations-admin-how-to.md",
  "attendee.md",
  "speaker.md",
  "reviewer.md",
  "sponsor.md",
  "staff.md",
  "volunteer.md",
  "promoter.md",
  "using-agents.md",
  "self-hosting.md",
];

const visualRoleGuides = requiredGuides.filter(
  (name) =>
    ![
      "README.md",
      "event-setup-how-to.md",
      "program-how-to.md",
      "audience-operations-how-to.md",
      "crm-partners-support-how-to.md",
      "outreach-reporting-how-to.md",
      "operations-admin-how-to.md",
      "using-agents.md",
      "self-hosting.md",
    ].includes(name),
);

const organizerFeatureGuideCoverage = {
  "activity.nav.ts": "outreach-reporting-how-to.md",
  "attendance.nav.ts": "audience-operations-how-to.md",
  "budget.nav.ts": "outreach-reporting-how-to.md",
  "ce-readiness.nav.ts": "operations-admin-how-to.md",
  "cfp.nav.ts": "program-how-to.md",
  "checkin.nav.ts": "audience-operations-how-to.md",
  "community-partners.nav.ts": "crm-partners-support-how-to.md",
  "crm.nav.ts": "crm-partners-support-how-to.md",
  "invites.nav.ts": "audience-operations-how-to.md",
  "media-partners.nav.ts": "audience-operations-how-to.md",
  "media.nav.ts": "audience-operations-how-to.md",
  "messaging.nav.ts": "outreach-reporting-how-to.md",
  "moderation.nav.ts": "outreach-reporting-how-to.md",
  "navigation.nav.ts": "operations-admin-how-to.md",
  "offsite-events.nav.ts": "program-how-to.md",
  "overview.nav.ts": "operations-admin-how-to.md",
  "projects.nav.ts": "operations-admin-how-to.md",
  "promotions.nav.ts": "outreach-reporting-how-to.md",
  "pull-quotes.nav.ts": "program-how-to.md",
  "recap.nav.ts": "program-how-to.md",
  "reports.nav.ts": "outreach-reporting-how-to.md",
  "revenue.nav.ts": "outreach-reporting-how-to.md",
  "reviews.nav.ts": "program-how-to.md",
  "schedule.nav.ts": "program-how-to.md",
  "scholarships.nav.ts": "audience-operations-how-to.md",
  "segments.nav.ts": "audience-operations-how-to.md",
  "settings.nav.ts": "event-setup-how-to.md",
  "speaker-cards.nav.ts": "program-how-to.md",
  "sponsors.nav.ts": "crm-partners-support-how-to.md",
  "support.nav.ts": "crm-partners-support-how-to.md",
  "tickets.nav.ts": "audience-operations-how-to.md",
  "traffic.nav.ts": "outreach-reporting-how-to.md",
  "vendors.nav.ts": "crm-partners-support-how-to.md",
  "virtual.nav.ts": "program-how-to.md",
  "volunteers.nav.ts": "audience-operations-how-to.md",
};

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function localMarkdownTargets(markdown) {
  return [...markdown.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)]
    .map((match) => match[1]?.trim() ?? "")
    .filter(Boolean)
    .filter((target) => !/^(?:https?:|mailto:|tel:|#)/i.test(target))
    .filter((target) => !target.startsWith("/"))
    .map((target) => target.replace(/^<|>$/g, "").split("#")[0].split("?")[0])
    .filter(Boolean);
}

test("the user handbook includes every supported role guide", async () => {
  const handbook = await readFile(path.join(userDocsRoot, "README.md"), "utf8");

  for (const guide of requiredGuides) {
    assert.equal(
      await exists(path.join(userDocsRoot, guide)),
      true,
      `missing required user guide: ${guide}`,
    );
    if (guide !== "README.md") {
      assert.match(
        handbook,
        new RegExp(`\\(\\./${guide.replace(".", "\\.")}\\)`),
        `handbook does not link to ${guide}`,
      );
    }
  }
});

test("every organizer navigation feature has a complete how-to chapter", async () => {
  const navFiles = (await readdir(organizerNavRoot))
    .filter((name) => name.endsWith(".nav.ts"))
    .sort();
  assert.deepEqual(
    Object.keys(organizerFeatureGuideCoverage).sort(),
    navFiles,
    "organizer feature coverage must change with the navigation registry",
  );

  for (const [navFile, guide] of Object.entries(
    organizerFeatureGuideCoverage,
  )) {
    assert.ok(requiredGuides.includes(guide), `${navFile} maps outside corpus`);
    const markdown = await readFile(path.join(userDocsRoot, guide), "utf8");
    assert.match(markdown, /^#\s+\S/m, `${navFile} maps to an empty guide`);
    assert.ok(markdown.length > 2_000, `${guide} is too thin for ${navFile}`);
  }
});

test("local source links and images in user guides resolve on disk", async () => {
  for (const guide of requiredGuides) {
    const guidePath = path.join(userDocsRoot, guide);
    const markdown = await readFile(guidePath, "utf8");

    for (const target of localMarkdownTargets(markdown)) {
      const resolved = path.resolve(path.dirname(guidePath), decodeURI(target));
      assert.equal(
        await exists(resolved),
        true,
        `${guide} links to missing local target: ${target}`,
      );
    }
  }
});

test("role screenshots have useful alt text", async () => {
  for (const guide of visualRoleGuides) {
    const markdown = await readFile(path.join(userDocsRoot, guide), "utf8");
    const images = [...markdown.matchAll(/!\[([^\]]*)\]\(([^)]+)\)/g)];
    assert.ok(images.length > 0, `${guide} does not include a screenshot`);
    for (const [, alt, target] of images) {
      assert.ok(
        alt.trim().length >= 12,
        `${guide} has weak alt text for ${target}`,
      );
    }
  }
});

test("the screenshot manifest is complete and matches the image directory", async () => {
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  assert.match(manifest.sourceHead, /^[0-9a-f]{40}$/);
  assert.match(manifest.dataClassification, /fictional/i);
  assert.ok(Array.isArray(manifest.screenshots));

  const manifestFiles = new Set();
  for (const entry of manifest.screenshots) {
    assert.match(entry.file, /^[a-z0-9-]+\.jpg$/);
    assert.ok(entry.route, `missing route for ${entry.file}`);
    assert.ok(entry.role, `missing role for ${entry.file}`);
    assert.ok(entry.purpose, `missing purpose for ${entry.file}`);
    assert.equal(await exists(path.join(imagesRoot, entry.file)), true);
    assert.equal(
      manifestFiles.has(entry.file),
      false,
      `duplicate ${entry.file}`,
    );
    manifestFiles.add(entry.file);
  }

  const diskFiles = new Set(
    (await readdir(imagesRoot)).filter((name) => name.endsWith(".jpg")),
  );
  assert.deepEqual(manifestFiles, diskFiles);

  const allMarkdown = (
    await Promise.all(
      requiredGuides.map((guide) =>
        readFile(path.join(userDocsRoot, guide), "utf8"),
      ),
    )
  ).join("\n");

  for (const image of diskFiles) {
    assert.match(
      allMarkdown,
      new RegExp(`public/help/images/1\\.0/${image.replace(".", "\\.")}`),
    );
  }
});

test("the self-hosting rehearsal pins database identity and operator safety", async (t) => {
  const guide = await readFile(
    path.join(userDocsRoot, "self-hosting.md"),
    "utf8",
  );

  const requiredClaims = [
    "Production baseline is PostgreSQL 16; PostgreSQL 15+ is supported only for local development.",
    "only when the origin is reachable only through that complete trusted proxy chain. A bypass or shorter path lets a caller supply the `X-Forwarded-For` value used for rate limits and request attribution.",
    "Install the revision's locked dependencies before invoking Prisma or `tsx` scripts.",
    'CONFERENCEOS_DATABASE_IDENTIFIERS="$(tr -d \'\\n\' < config/database-identifiers.example.json)" DATABASE_URL="$LOCAL_DATABASE_URL" npm run seed:demo',
    "The normal stamp path requires no rows in the counted event, registration, ticket-order, virtual-registration, or CRM-contact tables; use it while the disposable database is new and empty.",
    "DATABASE_URL='DISPOSABLE_DATABASE_URL' npm run db:stamp-disposable",
    "DATABASE_URL='DISPOSABLE_DATABASE_URL' npm run db:stamp-disposable -- --status",
    "DATABASE_URL='DISPOSABLE_DATABASE_URL' npm run db:stamp-disposable -- --remove",
    "Use the existing-data path only for a fixture database you have verified is disposable.",
    "DATABASE_URL='DISPOSABLE_DATABASE_URL' npm run db:stamp-disposable -- --existing-data --confirm-target DISPOSABLE_DATABASE_HOST",
    "A restored, branched, or otherwise copied stamp does not count when its connection target differs.",
    "Stamping refuses protected or known production hosts, `VERCEL_ENV=production`, and ambiguous connection targets; a stamp cannot override those refusals.",
    "The implemented success line is exactly `Clerk import boundary: PASS`.",
    "../runbooks/rate-limiting.md#trusted-client-ip",
    "include `sslmode=verify-full&sslrootcert=/absolute/path/to/trusted-ca.pem`",
    "The complete application URL includes the exact database path and percent-encoded username and password",
    "DATABASE_URL=\"$PRODUCTION_DATABASE_URL\" node --input-type=module -e 'import { connectAndApplyLedgerRenames } from \"./scripts/migration-ledger-renames.mjs\"; await connectAndApplyLedgerRenames(process.env.DATABASE_URL);'",
    "systemctl --user restart conference-os",
    "VERCEL_GIT_COMMIT_SHA takes precedence over SOURCE_COMMIT",
    "does not prove which database the service uses",
    "SOURCE_EVENT_COUNT=",
    "dropdb --maintenance-db=\"$PRODUCTION_LIBPQ_URL\" conference_os_restore_test",
    "Do not edit `.env`, `.env.local`, `.env.production`, or the managed service's protected environment file.",
    "SECRETS_ENCRYPTION_KEY",
    "COMM_PREFERENCE_TOKEN_SECRET",
    "TEST_MODE_SECRET",
  ];

  for (const claim of requiredClaims) {
    assert.ok(guide.includes(claim), `self-hosting guide must pin: ${claim}`);
  }

  const npmCiOffset = guide.indexOf("npm ci");
  const prismaDeployOffset = guide.indexOf("npx prisma migrate deploy");
  assert.notEqual(npmCiOffset, -1, "the self-hosting guide must include npm ci");
  assert.notEqual(
    prismaDeployOffset,
    -1,
    "the self-hosting guide must include Prisma migration deployment",
  );
  assert.ok(
    npmCiOffset < prismaDeployOffset,
    "locked dependencies must be installed before Prisma runs",
  );

  const migrationProcedure = guide.match(
    /5\. Run the repository's migration-ledger preflight[\s\S]*?```bash\n([\s\S]*?)\n\s*```/,
  )?.[1];
  assert.ok(migrationProcedure, "the production migration procedure must exist");
  assert.match(
    migrationProcedure,
    /PRISMA_DATABASE_URL="\$\(\n\s+DATABASE_URL="\$PRODUCTION_DATABASE_URL" node --input-type=module -e 'import \{ prismaDatabaseUrl \} from "\.\/scripts\/lib\/maintenance-database-policy\.mjs"; process\.stdout\.write\(prismaDatabaseUrl\(process\.env\.DATABASE_URL\)\);'\n\s*\)"/,
    "the migration procedure must derive Prisma's URL with the maintenance policy",
  );
  assert.match(
    migrationProcedure,
    /DATABASE_URL="\$PRISMA_DATABASE_URL" npx prisma migrate deploy/,
    "the Prisma child must receive only the maintenance-policy URL",
  );
  assert.doesNotMatch(
    migrationProcedure,
    /DATABASE_URL="\$PRODUCTION_DATABASE_URL" npx prisma migrate deploy/,
    "the Prisma child must not receive the raw libpq URL",
  );

  const caDirectory = await mkdtemp(path.join(tmpdir(), "cos-user-docs-tls-"));
  t.after(() => rm(caDirectory, { recursive: true, force: true }));
  const caPath = path.join(caDirectory, "production-ca.pem");
  await writeFile(caPath, rootCertificates[0]);
  const protectedProductionUrl = new URL(
    "postgresql://operator:password@database.example/conference_os",
  );
  protectedProductionUrl.searchParams.set("sslmode", "verify-full");
  protectedProductionUrl.searchParams.set("sslrootcert", caPath);
  const translatedPrismaUrl = new URL(
    prismaDatabaseUrl(protectedProductionUrl.toString()),
  );
  assert.equal(translatedPrismaUrl.searchParams.get("sslmode"), "require");
  assert.equal(translatedPrismaUrl.searchParams.get("sslaccept"), "strict");
  assert.equal(translatedPrismaUrl.searchParams.get("sslcert"), caPath);
  assert.notEqual(translatedPrismaUrl.searchParams.get("sslmode"), "verify-full");

  const restoreServerCommand = guide.match(
    /3\. Prove the isolated port is unused[\s\S]*?```bash\n([\s\S]*?)\n\s*```/,
  )?.[1];
  assert.ok(restoreServerCommand, "the restored-data server procedure must exist");
  assert.match(
    restoreServerCommand,
    /npm start -- -p 3101 --hostname 127\.0\.0\.1/,
    "the restored-data server must listen only on IPv4 loopback",
  );

  const serviceStopOffset = guide.indexOf(
    "systemctl --user stop conference-os",
  );
  const sourceCountOffset = guide.indexOf('SOURCE_EVENT_COUNT="$(psql');
  const dumpOffset = guide.indexOf("pg_dump -Fc");
  const archiveProtectionOffset = guide.indexOf(
    'chmod 700 "$UPGRADE_BACKUP_DIR"',
  );
  assert.notEqual(serviceStopOffset, -1, "the upgrade must stop its writer");
  assert.notEqual(sourceCountOffset, -1, "the upgrade must archive a source count");
  assert.notEqual(dumpOffset, -1, "the upgrade must create a PostgreSQL dump");
  assert.notEqual(
    archiveProtectionOffset,
    -1,
    "the backup directory must be private before archive creation",
  );
  assert.ok(
    serviceStopOffset < sourceCountOffset && sourceCountOffset < dumpOffset,
    "the writer must stop before the archived count and dump are captured",
  );
  assert.ok(
    archiveProtectionOffset < dumpOffset,
    "archive permissions must be restrictive before pg_dump creates the file",
  );

  const upgradeDisciplineOffset = guide.indexOf("## 3. Upgrade a self-hosted install");
  const passwordFileProtectionOffset = guide.indexOf(
    'install -m 600 /dev/null "$PGPASSFILE"',
    upgradeDisciplineOffset,
  );
  const passwordFileExportOffset = guide.indexOf(
    "export PGPASSFILE",
    upgradeDisciplineOffset,
  );
  const firstStandaloneClientOffset = guide.indexOf(
    'psql --dbname="$PRODUCTION_LIBPQ_URL"',
    upgradeDisciplineOffset,
  );
  assert.notEqual(
    passwordFileProtectionOffset,
    -1,
    "the libpq password file must be created with restrictive permissions",
  );
  assert.notEqual(
    passwordFileExportOffset,
    -1,
    "standalone PostgreSQL clients must be directed to the protected password file",
  );
  assert.notEqual(
    firstStandaloneClientOffset,
    -1,
    "standalone PostgreSQL clients must use a password-free connection URL",
  );
  assert.ok(
    passwordFileProtectionOffset < passwordFileExportOffset &&
      passwordFileExportOffset < firstStandaloneClientOffset,
    "the protected password file must be active before any standalone client runs",
  );
  assert.doesNotMatch(
    guide,
    /(?:psql|pg_dump|createdb|pg_restore|dropdb)[^\n]*(?:PRODUCTION|RESTORE)_DATABASE_URL/,
    "standalone PostgreSQL client argv must not contain a complete URL with a password",
  );
  for (const command of [
    'psql --dbname="$PRODUCTION_LIBPQ_URL"',
    'pg_dump -Fc --dbname="$PRODUCTION_LIBPQ_URL"',
    'createdb --maintenance-db="$PRODUCTION_LIBPQ_URL"',
    'pg_restore --exit-on-error --no-owner --no-privileges --dbname="$RESTORE_LIBPQ_URL"',
    'dropdb --maintenance-db="$PRODUCTION_LIBPQ_URL"',
  ]) {
    assert.ok(
      guide.includes(command),
      `standalone PostgreSQL client must use protected libpq auth: ${command}`,
    );
  }

  const dumpFailureOffset = guide.indexOf('rm -f -- "$UPGRADE_BACKUP"');
  const checkoutOffset = guide.indexOf("git checkout --detach RELEASE_TAG_OR_COMMIT");
  const upgradeNpmCiOffset = guide.indexOf("npm ci", dumpOffset);
  const upgradePrismaDeployOffset = guide.indexOf(
    "npx prisma migrate deploy",
    dumpOffset,
  );
  const buildOffset = guide.indexOf("npm run build", dumpOffset);
  const serviceRestartOffset = guide.indexOf(
    "systemctl --user restart conference-os",
  );
  const restoreOffset = guide.indexOf(
    "pg_restore --exit-on-error",
    guide.indexOf("## 4. Back up and restore"),
  );
  assert.notEqual(
    dumpFailureOffset,
    -1,
    "a failed dump must remove its partial archive and terminate the procedure",
  );
  assert.ok(
    dumpOffset < dumpFailureOffset,
    "pg_dump must be directly guarded by the documented failure boundary",
  );
  for (const [name, offset] of [
    ["release checkout", checkoutOffset],
    ["dependency installation", upgradeNpmCiOffset],
    ["migration", upgradePrismaDeployOffset],
    ["build", buildOffset],
    ["service restart", serviceRestartOffset],
    ["restore", restoreOffset],
  ]) {
    assert.notEqual(offset, -1, `the self-hosting guide must include ${name}`);
    assert.ok(dumpFailureOffset < offset, `dump success must precede ${name}`);
  }

  const restoreValidationOffset = guide.indexOf(
    'psql --dbname="$RESTORE_LIBPQ_URL" --tuples-only --no-align --command=\'SELECT count(*) FROM "Event";\'',
  );
  const restoreServerOffset = guide.indexOf(
    'env -u VERCEL_GIT_COMMIT_SHA DATABASE_URL="$RESTORE_DATABASE_URL"',
  );
  assert.notEqual(
    restoreOffset,
    -1,
    "the restore must stop on its first PostgreSQL restore error",
  );
  assert.notEqual(
    restoreValidationOffset,
    -1,
    "the restored source count must be validated through the password-free URL",
  );
  assert.notEqual(
    restoreServerOffset,
    -1,
    "the isolated verification server command must remain documented",
  );
  assert.ok(
    restoreOffset < restoreValidationOffset &&
      restoreValidationOffset < restoreServerOffset,
    "restore success must precede validation and isolated server startup",
  );
  assert.doesNotMatch(
    guide,
    /^\d+\. `npm run seed:demo`$/m,
    "the demo seed must never rely on dotenv loading",
  );
  assert.doesNotMatch(
    guide,
    /^\d+\. `unset DATABASE_URL`$/m,
    "unsetting the shell variable does not override Next.js environment files",
  );
  assert.doesNotMatch(
    guide,
    /clerk-import-boundary: OK/,
    "the documented auth-boundary output must match the script",
  );
});

test("the local rehearsal authenticates from initialization onward", async () => {
  const guide = await readFile(
    path.join(userDocsRoot, "self-hosting.md"),
    "utf8",
  );

  assert.doesNotMatch(
    guide,
    /initdb[^\n]*-A\s+trust/,
    "the disposable cluster must never enable trust authentication",
  );
  assert.match(
    guide,
    /initdb[^\n]*-A\s+scram-sha-256[^\n]*--pwfile="\$LOCAL_PG_PASSWORD_FILE"/,
    "initdb must enable password authentication using a protected password file",
  );
  assert.match(
    guide,
    /install -m 600 \/dev\/null "\$LOCAL_PG_PASSWORD_FILE"/,
    "the initialization credential file must be private before it is populated",
  );
  assert.match(
    guide,
    /printf '127\.0\.0\.1:55432:\*:conference_os:%s\\n'/,
    "the password file must authenticate maintenance and restore databases",
  );
  assert.match(
    guide,
    /pg_ctl[^\n]*-o "-h 127\.0\.0\.1 -p 55432 -k \\\"\$LOCAL_PG_DIR\\\"" start/,
    "the unprivileged cluster must place its socket in the private local directory",
  );
  assert.match(
    guide,
    /DATABASE_URL="postgresql:\/\/conference_os:LOCAL_DATABASE_PASSWORD@127\.0\.0\.1:55432\/conference_os_local"/,
    "the .env example must authenticate consistently with the local cluster",
  );
  assert.doesNotMatch(
    guide,
    /(?:initdb|createdb|psql|pg_ctl)[^\n]*\$LOCAL_PG_PASSWORD(?:\s|$)/,
    "the local database password must not be exposed in a client argument",
  );
});

test("the local upgrade fails closed before database operations", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const procedure = guide.match(/## Upgrade and restore a local install([\s\S]*?)## 3\. Upgrade a self-hosted install/)?.[1];
  assert.ok(procedure, "the local upgrade procedure must exist");
  const loads = procedure.match(/\. \.\/\.env/g) ?? [];
  const guardedLoads = procedure.match(/unset DATABASE_URL\n   set -a\n   \. \.\/\.env \|\| \{ set \+a; exit 1; \}\n   set \+a\n   test -n "\$\{DATABASE_URL:-\}" \|\| exit 1/g) ?? [];
  assert.equal(guardedLoads.length, loads.length, "every .env load must replace and validate DATABASE_URL");
  assert.equal(loads.length, 6, "every local upgrade phase must reload .env safely");
  assert.equal(
    procedure.match(/curl --fail --silent --show-error[^\n]*\/api\/status/g)?.length,
    2,
    "both status checks must reject HTTP errors",
  );
  assert.match(
    guide,
    /127\.0\.0\.1:55432:\*:conference_os:%s\\n'[\s\S]*## Upgrade and restore a local install/,
    "the protected password file must authenticate the restore database before the upgrade",
  );
  assert.ok(procedure.includes("git diff --quiet -- AGENTS.md || git stash push -- AGENTS.md || exit 1"));
  assert.ok(procedure.includes("An existing cluster needs the same `*` database entry in its local password file."));
  assert.ok(procedure.includes("npx next dev -p 3112 --hostname 127.0.0.1"));
  assert.match(procedure, /Restore database already exists; inspect it or run the recovery block before retrying/);
  assert.doesNotMatch(
    procedure,
    /(?:psql|pg_dump|createdb|pg_restore|dropdb)[^\n]*DATABASE_URL/,
    "standalone clients must not receive the password-bearing application URL",
  );
});

test("the upgrade proves the managed writer is inactive and its listener is absent", async () => {
  const guide = await readFile(
    path.join(userDocsRoot, "self-hosting.md"),
    "utf8",
  );
  const shutdownProcedure = guide.match(
    /2\. Enter a maintenance window[\s\S]*?```bash\n([\s\S]*?)\n\s*```/,
  )?.[1];

  assert.ok(shutdownProcedure, "the managed-service shutdown procedure must exist");
  assert.match(
    shutdownProcedure,
    /systemctl --user stop conference-os \|\| \{[^}]*exit 1; \}[\s\S]*LoadState --value\)" = loaded/,
    "the stop command must succeed and the named unit must be loaded",
  );
  assert.match(
    shutdownProcedure,
    /systemctl --user show conference-os --property=ActiveState --value/,
    "the service manager must report the named unit's state",
  );
  assert.match(
    shutdownProcedure,
    /test[^\n]*= inactive \|\| \{[^}]*exit 1; \}/,
    "only an explicit inactive state may pass the service-manager check",
  );
  assert.match(
    shutdownProcedure,
    /if ss -H -ltn 'sport = :3000' \| grep -q \.; then[\s\S]*?exit 1[\s\S]*?fi/,
    "a remaining listener on the known local port must abort the upgrade",
  );
  assert.doesNotMatch(
    shutdownProcedure,
    /!\s*curl/,
    "a curl failure must not be treated as proof that the writer stopped",
  );
});

test("the upgrade backup is one fail-closed identity and dump transaction", async () => {
  const guide = await readFile(
    path.join(userDocsRoot, "self-hosting.md"),
    "utf8",
  );
  const backupProcedure = guide.match(
    /3\. While all writers remain stopped[\s\S]*?```bash\n([\s\S]*?)\n\s*```/,
  )?.[1];

  assert.ok(backupProcedure, "the production backup procedure must exist");
  assert.match(
    backupProcedure,
    /try \{[^\n]*new URL\(process\.env\.PRODUCTION_DATABASE_URL\)[^\n]*\} catch \{ process\.exit\(1\); \}/,
    "malformed production URLs must fail without exposing the thrown input",
  );
  assert.match(
    backupProcedure,
    /\{[\s\S]*PRODUCTION_DATABASE_URL[\s\S]*PRODUCTION_LIBPQ_URL[\s\S]*current_database\(\)[\s\S]*SOURCE_EVENT_COUNT="\$\(psql[\s\S]*test -n "\$SOURCE_EVENT_COUNT"[\s\S]*pg_dump -Fc[\s\S]*\} \|\| \{[\s\S]*rm -f -- "\$UPGRADE_BACKUP"[\s\S]*exit 1;[\s\S]*\}/,
    "identity, count, and dump must share one abort boundary that removes a partial archive",
  );
  assert.match(
    backupProcedure,
    /pathname: url\.pathname[\s\S]*JSON\.stringify\(target\(applicationUrl\)\) === JSON\.stringify\(target\(libpqUrl\)\)/,
    "the protected and password-free URLs must select the same exact target",
  );
  for (const component of ["protocol", "username", "hostname", "port", "pathname", "searchParams"]) {
    assert.ok(
      backupProcedure.includes(component),
      `URL target comparison must include ${component}`,
    );
  }
  assert.doesNotMatch(
    backupProcedure,
    /(?:console\.|process\.(?:stdout|stderr))|echo[^\n]*(?:PRODUCTION_DATABASE_URL|PRODUCTION_LIBPQ_URL)/,
    "the target comparison must not print either secret-bearing value",
  );
  assert.doesNotMatch(
    backupProcedure,
    /^test[^\n]*current_database[\s\S]*^SOURCE_EVENT_COUNT=.*\n^test -n[\s\S]*^pg_dump/m,
    "backup prerequisites must not return to an unguarded interactive sequence",
  );
  assert.match(
    guide,
    /test "\$\(psql --dbname="\$RESTORE_LIBPQ_URL"[^\n]*current_database\(\);'\)" = 'conference_os_restore_test' \|\| \{[^}]*exit 1; \}/,
    "restore identity query failure or mismatch must abort before pg_restore",
  );
});


// Source mutations only: none of these strings are evaluated by a shell.
test("the production local restore command contract accepts the published procedure", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  assert.deepEqual(localRestoreViolations(guide), []);
});

test("the production local restore command contract accepts the published CRLF procedure", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  assert.deepEqual(localRestoreViolations(guide.replace(/\r?\n/g, "\r\n")), []);
});

function localRestoreViolations(guide) {
  return checkOperationalDocContracts(repoRoot, {
    readText: (file) => file === "docs/user/self-hosting.md" ? guide : null,
  }).violations.filter(({ code }) => code === "local-restore-command-contract");
}

test("the production local restore command contract rejects source mutations", async (t) => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const start = guide.indexOf("## Upgrade and restore a local install");
  const end = guide.indexOf("## 3. Upgrade a self-hosted install", start);
  const procedure = guide.slice(start, end);
  const line = (prefix) => {
    const matches = procedure.split("\n").filter((value) => value.trimStart().startsWith(prefix));
    assert.equal(matches.length, 1, `fixture needs one ${prefix} line`);
    return matches[0];
  };
  const dump = line("pg_dump ");
  const restore = line("pg_restore ");
  const cleanup = line("dropdb ");
  const restoreIdentity = line('test "$(psql --dbname="$LOCAL_RESTORE_LIBPQ_URL" --tuples-only --no-align --command=\'SELECT current_database();\')"');
  const cleanupIdentity = line('test "$(psql --dbname="$LOCAL_LIBPQ_URL" --tuples-only --no-align --command=\'SELECT current_database();\')"');
  const afterDump = (command) => procedure.replace(dump, `${dump}\n   ${command}`);
  const cases = [
    ["Grok: quote-concatenated client in the executed backup fence", afterDump("drop''db --maintenance-db=\"$LOCAL_LIBPQ_URL\" conference_os_local")],
    ["Grok: backslash-escaped client in the executed backup fence", afterDump('dro\\pdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_local')],
    ["Grok: line-continued client in the executed backup fence", afterDump('pg_resto\\\n   re --dbname="$LOCAL_LIBPQ_URL" backup.dump')],
    ["Grok: nested-list shell fence with a disallowed restore", procedure + '\n   - Additional restore:\n\n     ```bash\n     pg_rest\'\'ore --dbname="postgresql://conference_os@127.0.0.1:55432/conference_os_local" ../conference-os-local-backup/conference-os-before-upgrade.dump\n     ```\n\n'],
    ["nested-list shell fence with a literal disallowed restore", procedure + '\n   - Additional restore:\n\n     ```bash\n     pg_restore --dbname="$LOCAL_LIBPQ_URL" backup.dump\n     ```\n\n'],
    ["shell redirection must not be stripped as a Markdown quote", procedure.replace(restore, restore.replace('   pg_restore', '   > pg_restore'))],
    ["restore into source database", procedure.replace(restore, restore.replace('$LOCAL_RESTORE_LIBPQ_URL', '$LOCAL_LIBPQ_URL'))],
    ["cleanup source database", procedure.replace(cleanup, cleanup.replace('conference_os_restore_test', 'conference_os_local'))],
    ["restore URL source pathname", procedure.replaceAll('/conference_os_restore_test"', '/conference_os_local"')],
    ["restore URL query target override", procedure.replaceAll('/conference_os_restore_test"', '/conference_os_restore_test?dbname=conference_os_local"')],
    ["restore URL non-loopback host", procedure.replaceAll('@127.0.0.1:55432/conference_os_restore_test', '@database.example:55432/conference_os_restore_test')],
    ["restore short target override", procedure.replace(restore, restore.replace(' || exit 1', ' -d conference_os_local || exit 1'))],
    ["restore create and clean flags", procedure.replace(restore, restore.replace(' --exit-on-error', ' --clean --create --exit-on-error'))],
    ["cleanup target override", procedure.replace(cleanup, cleanup.replace(' || exit 1', ' --host=database.example || exit 1'))],
    ["cleanup moved to backup fence", procedure.replace(`${cleanup}\n`, '').replace(dump, `${dump}\n${cleanup}`)],
    ["restore moved to backup fence", procedure.replace(`${restore}\n`, '').replace(dump, `${dump}\n${restore}`)],
    ["restore identity after restore", procedure.replace(`${restoreIdentity}\n`, '').replace(restore, `${restore}\n${restoreIdentity}`)],
    ["cleanup identity after cleanup", procedure.replace(`${cleanupIdentity}\n`, '').replace(cleanup, `${cleanup}\n${cleanupIdentity}`)],
    ["dump removed", procedure.replace(`${dump}\n`, '')],
    ["restore-server loopback binding removed", procedure.replace('npx next dev -p 3112 --hostname 127.0.0.1', 'npx next dev -p 3112')],
    ["restored-server check points to source", procedure.replace('http://127.0.0.1:3112/api/status', 'http://127.0.0.1:3111/api/status')],
    ["credential disclosure", afterDump('echo "$DATABASE_URL"')],
    ["unclosed fence", procedure.replace('   ```\n', '   ``` trailing-text\n')],
    ["unknown fence language", procedure.replace('```bash', '```sh')],
  ];
  for (const command of [
    'drop""db --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_local',
    '$(printf dropdb) --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_local',
    '`printf dropdb` --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_local',
    'eval "$COMMAND"', '$CLIENT "$TARGET"', '. ./other-settings', 'source ./other-settings',
    'bash -c "$COMMAND"', 'env dropdb conference_os_local', 'alias dropdb=true',
    'function dropdb() { true; }', 'exec dropdb conference_os_local',
  ]) cases.push([`unapproved backup syntax ${command.split(' ')[0]}`, afterDump(command)]);
  for (const [name, command] of [
    ['append target override', 'LOCAL_RESTORE_LIBPQ_URL+="?dbname=conference_os_local"'],
    ['subscript assignment', 'LOCAL_RESTORE_LIBPQ_URL[0]="$LOCAL_LIBPQ_URL"'],
    ['printf assignment', 'printf -v LOCAL_RESTORE_LIBPQ_URL %s "$LOCAL_LIBPQ_URL"'],
    ['read assignment', 'read LOCAL_RESTORE_LIBPQ_URL'],
    ['nameref assignment', 'declare -n target=LOCAL_RESTORE_LIBPQ_URL'],
    ['export assignment', 'export LOCAL_RESTORE_LIBPQ_URL="$LOCAL_LIBPQ_URL"'],
    ['late source', '. ./other-settings'],
  ]) cases.push([`post-check restore ${name}`, procedure.replace(restore, `   ${command}\n${restore}`)]);
  cases.push(["post-check cleanup port override", procedure.replace(cleanup, `   declare LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55433/conference_os_local"\n${cleanup}`)]);
  for (const [name, mutated] of cases) {
    await t.test(name, () => {
      assert.notEqual(mutated, procedure, "mutation must change the fixture");
      const violations = localRestoreViolations(guide.slice(0, start) + mutated + guide.slice(end));
      assert.equal(violations.length, 1, "production checker must reject for the local command-contract reason");
      assert.match(violations[0].detail, /local restore command contract:/);
    });
  }
});

test("the production local restore command contract rejects additional rendered code", async (t) => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const endHeading = "## 3. Upgrade a self-hosted install";
  const command = 'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_local';
  const cases = [
    ["column-zero blockquote", `>     ${command}`],
    ["spaced blockquote", ` >     ${command}`],
    ["two-space blockquote", `  >     ${command}`],
    ["three-space blockquote", `   >     ${command}`],
    ["blockquote after quoted blank", `>\n>     ${command}`],
    ["same-line list marker with five spaces", `-     ${command}`],
    ["same-line list marker with tab padding", `-\t   ${command}`],
    ["same-line numbered list marker", `1.     ${command}`],
    ["same-line list fence", `- \`\`\`bash\n  ${command}\n  \`\`\``],
    ["raw pre", `<pre>\n${command}\n</pre>`],
    ["raw pre and code", `<pre><code>\n${command}\n</code></pre>`],
    ["raw pre nested in HTML", `<div><PRE>\n${command}\n</PRE></div>`],
  ];
  for (const [name, block] of cases) {
    await t.test(name, () => {
      const mutated = guide.replace(endHeading, `${block}\n\n${endHeading}`);
      assert.notEqual(mutated, guide, "mutation must change the fixture");
      const violations = localRestoreViolations(mutated);
      assert.equal(violations.length, 1, "production checker must reject additional rendered code");
      assert.match(violations[0].detail, /local restore command contract:/);
      assert.doesNotMatch(violations[0].detail, /LOCAL_LIBPQ_URL|conference_os_local|dropdb/);
      if (name.startsWith("raw pre"))
        assert.equal(violations[0].detail, "local restore command contract: unapproved raw HTML pre block");
    });
  }
});

test("the production restore contract closes lists at rendered block boundaries", async (t) => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const endHeading = "## 3. Upgrade a self-hosted install";
  const command = 'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_local';
  for (const [name, boundary] of [
    ["ATX heading", "# Recovery"],
    ["compact thematic break", "***"],
    ["spaced asterisk thematic break", "* * *"],
    ["spaced hyphen thematic break", "- - -"],
  ]) await t.test(name, () => {
    const block = `- Recovery note\n${boundary}\n    ${command}`;
    const parsed = markdownReader(() => block)("fixture.md");
    assert.equal(parsed.states.at(-1).code, true);
    assert.deepEqual(localRestoreViolations(guide.replace(endHeading, `${block}\n\n${endHeading}`)).map(({ detail }) => detail), [
      "local restore command contract: unclosed fence or unapproved indented code",
    ]);
  });
});

test("the production restore contract uses only rendered headings and fences", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const startHeading = "## Upgrade and restore a local install";
  const endHeading = "## 3. Upgrade a self-hosted install";
  const start = guide.indexOf(startHeading);
  const firstFence = guide.indexOf("   ```bash", start);
  const firstFenceEnd = guide.indexOf("   ```\n", firstFence) + "   ```\n".length;
  const commentedFence = guide.slice(0, firstFence) + "<!--\n" +
    guide.slice(firstFence, firstFenceEnd) + "-->\n" + guide.slice(firstFenceEnd);
  assert.deepEqual(localRestoreViolations(commentedFence).map(({ detail }) => detail), [
    "local restore command contract: unapproved shell fence: syntax, executable spelling or target changed",
  ]);

  const end = guide.indexOf(endHeading, start);
  const commentedSection = guide.slice(0, start) + "<!--\n" + guide.slice(start, end) + "-->\n" + guide.slice(end);
  assert.deepEqual(localRestoreViolations(commentedSection).map(({ detail }) => detail), [
    "local restore command contract: expected one bounded local procedure",
  ]);

  const visibleEquivalent = guide
    .replace(startHeading, `${startHeading} ##`)
    .replace(endHeading, `${endHeading} ###`);
  assert.deepEqual(localRestoreViolations(visibleEquivalent), []);
});

test("the production local restore command contract bounds raw HTML checks to rendered procedure content", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  assert.deepEqual(localRestoreViolations(guide + "\n<pre>sample</pre>\n"), []);
  assert.deepEqual(localRestoreViolations(guide.replace("## 3. Upgrade a self-hosted install", "<!-- <pre>sample</pre> -->\n\n## 3. Upgrade a self-hosted install")), []);
});

test("the production local restore command contract rejects repeated same-line list containers", async (t) => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const endHeading = "## 3. Upgrade a self-hosted install";
  const command = 'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_local';
  for (const prefix of ["- -     ", "1. 1.     ", "- 1.     ", "1. -     ", "+ *     ", "- 2) +     ", "- -\t    "]) {
    await t.test(JSON.stringify(prefix), () => {
      const source = `${prefix}${command}`;
      const violations = localRestoreViolations(guide.replace(endHeading, `${source}\n\n${endHeading}`));
      assert.deepEqual(violations.map(({ detail }) => detail), ["local restore command contract: unclosed fence or unapproved indented code"]);
      assert.equal(markdownReader(() => source)("fixture.md").states[0].code, true);
    });
  }
});

test("the production local restore command contract preserves repeated same-line list prose", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const endHeading = "## 3. Upgrade a self-hosted install";
  for (const prefix of ["- - ", "1. 1. ", "- 1. ", "1. - ", "+ * ", "- 2) + "]) {
    const source = `${prefix}Recovery guidance\n\n${" ".repeat(prefix.length)}Continued guidance`;
    const parsed = markdownReader(() => source)("fixture.md");
    assert.equal(parsed.states.some(({ code }) => code), false);
    assert.deepEqual(localRestoreViolations(guide.replace(endHeading, `${source}\n\n${endHeading}`)), []);
  }
});

test("the production local restore command contract rejects inline raw pre containers", async (t) => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const endHeading = "## 3. Upgrade a self-hosted install";
  const command = 'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_local';
  for (const [name, markup] of [
    ["exact review example", `<pre>${command}</pre>`],
    ["code child", `<pre><code>${command}</code></pre>`],
    ["mixed case and attributes", `<pRe class="restore" data-note='>'><CoDe>${command}</CoDe></PrE>`],
    ["multiline attributes", `<PRE\n class="restore">${command}</PRE>`],
    ["form-feed boundary", `<pre\fclass="restore">${command}</pre>`],
    ["vertical-tab boundary", `<pre\vclass="restore">${command}</pre>`],
  ]) {
    await t.test(name, () => {
      const violations = localRestoreViolations(guide.replace(endHeading, `Recovery: ${markup}\n\n${endHeading}`));
      assert.deepEqual(violations.map(({ detail }) => detail), ["local restore command contract: unapproved raw HTML pre block"]);
    });
  }
});

test("the production local restore command contract excludes literal commented and out-of-procedure inline pre", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const endHeading = "## 3. Upgrade a self-hosted install";
  const markup = '<PrE class="sample"><code>example</code></PrE>';
  for (const source of [
    "Recovery: `AGENTS.md`",
    `Recovery: <!-- ${markup} -->`,
    `<!--\nRecovery: ${markup}\n-->`,
    'Recovery: \\<pre>example\\</pre>',
    'Recovery: &lt;pre&gt;example&lt;/pre&gt;',
    'Recovery: <span title="<pre>example</pre>">guidance</span>',
  ]) assert.deepEqual(localRestoreViolations(guide.replace(endHeading, `${source}\n\n${endHeading}`)), [], source);
  assert.deepEqual(localRestoreViolations(`Recovery: ${markup}\n\n${guide}`), []);
  assert.deepEqual(localRestoreViolations(guide.replace(endHeading, `${endHeading}\n\nRecovery: ${markup}`)), []);
});

test("the production local restore contract does not allowlist fixture-only literals", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const endHeading = "## 3. Upgrade a self-hosted install";
  const markup = '<PrE class="sample"><code>example</code></PrE>';
  assert.deepEqual(localRestoreViolations(guide.replace(endHeading, `Recovery: \`${markup}\`\n\n${endHeading}`)).map(({ detail }) => detail), [
    "local restore command contract: unapproved inline code",
  ]);
});

test("the production local restore command contract preserves prose in quoted lists", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const prose = "> - Note\n>\n>     Continued guidance\n\n";
  assert.deepEqual(localRestoreViolations(guide.replace("## 3. Upgrade a self-hosted install", prose + "## 3. Upgrade a self-hosted install")), []);
  const parsed = markdownReader(() => prose)("fixture.md");
  assert.equal(parsed.states[2].code, false);
  assert.equal(parsed.states[2].listContent, 2);
});

test("the production Markdown parser sees nested local shell fences", () => {
  const fixture = '1. Backup\n\n   - Restore\n\n     ```bash\n     pg_restore rejected-target\n     ```\n';
  const parsed = markdownReader(() => fixture)("fixture.md");
  assert.equal(parsed.states[5].fenced, true);
  assert.deepEqual(parsed.fences, [{ line: 5, info: "bash", lines: ["pg_restore rejected-target"], closed: true }]);
});

test("the production restore contract sees quoted code after nonblank blocks", async (t) => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const heading = "## Upgrade and restore a local install";
  const command = 'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_local';
  for (const [name, block] of [
    ["immediately after procedure heading", `>     ${command}`],
    ["new quote after prose", `Guidance\n>     ${command}`],
    ["nested quote after quoted prose", `> Guidance\n> >     ${command}`],
    ["quoted heading", `> ### Recovery\n>     ${command}`],
    ["quoted list heading", `> - ### Recovery\n>       ${command}`],
    ["quoted setext heading", `> Recovery\n> ===\n>     ${command}`],
    ["quoted thematic break", `> ---\n>     ${command}`],
    ["quoted closed fence", `> ~~~text\n> sample\n> ~~~\n>     ${command}`],
    ["tab indented quote", `>\t\t${command}`],
  ]) {
    await t.test(name, () => {
      const source = `${heading}\n${block}`;
      const mutated = guide.replace(heading, source);
      assert.deepEqual(localRestoreViolations(mutated).map(({ detail }) => detail), [
        "local restore command contract: unclosed fence or unapproved indented code",
      ]);
      const parsed = markdownReader(() => source)("fixture.md");
      assert.equal(parsed.states.at(-1).code, true);
    });
  }
});

test("the production restore contract preserves quoted paragraph continuations", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const heading = "## Upgrade and restore a local install";
  for (const block of [
    "> Guidance\n>     Continued guidance",
    "> > Guidance\n> >     Continued guidance",
    "> - Guidance\n>       Continued guidance",
    "Guidance\n    Continued guidance",
    ">   Ordinary quoted prose",
    "> ===\n>     Continued guidance",
    "> *-_\n>     Continued guidance",
    "1. Guidance\n      - Detail\n       ~~~literal\n       Continued guidance",
  ]) {
    const source = `${heading}\n${block}`;
    assert.equal(markdownReader(() => source)("fixture.md").states.some(({ code }) => code), false);
    assert.deepEqual(localRestoreViolations(guide.replace(heading, source)), []);
  }
});

test("quoted lazy continuations preserve paragraph quote context", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const heading = "## Upgrade and restore a local install";
  const block = "> Quoted guidance\nlazy continuation\n>     [Missing](./missing.md)";
  const parsed = markdownReader(() => block)("fixture.md");
  assert.equal(parsed.states.at(-1).code, false);
  assert.deepEqual(localRestoreViolations(guide.replace(heading, `${heading}\n${block}`)), []);
});

test("the production restore contract sees fences dedented from deeper lists without blanks", async (t) => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const heading = "## Upgrade and restore a local install";
  const command = 'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_local';
  for (const [name, prefix, indent, bodyIndent] of [
    ["three spaces relative to outer item", "1. Guidance\n      - Detail", 6, 3],
    ["outer item margin", "1. Guidance\n      - Detail", 3, 3],
    ["intermediate item margin", "1. Guidance\n   - Detail\n       - Deeper detail", 5, 5],
    ["different marker widths", "123456789. Guidance\n   - Detail\n       - Deeper detail", 6, 5],
    ["wide marker followed by ancestor sibling", "- Guidance\n  123456789. Detail\n   - Sibling\n     - Nested\n       - Deeper\n         - Deepest", 6, 5],
  ]) {
    for (const eol of ["\n", "\r\n"]) await t.test(`${name} ${JSON.stringify(eol)}`, () => {
      const pad = " ".repeat(indent);
      const bodyPad = " ".repeat(bodyIndent);
      const block = `${prefix}\n${pad}\`\`\`bash\n${bodyPad}${command}\n${pad}\`\`\``;
      const source = `${heading}\n${block}`.replaceAll("\n", eol);
      assert.deepEqual(localRestoreViolations(guide.replace(heading, source)).map(({ detail }) => detail), [
        "local restore command contract: unapproved shell fence: syntax, executable spelling or target changed",
      ]);
      const parsed = markdownReader(() => source)("fixture.md");
      const fenceLine = prefix.split("\n").length + 2;
      assert.equal(parsed.states[fenceLine - 1].fenced, true);
      assert.equal(parsed.records[fenceLine - 1].start, source.indexOf(`${pad}\`\`\`bash`));
      assert.deepEqual(parsed.fences, [{ line: fenceLine, info: "bash", lines: [command], closed: true }]);
    });
  }
});

test("the production restore contract accepts reviewed fences after deeper list prose", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const start = guide.indexOf("## Upgrade and restore a local install");
  const open = guide.indexOf("   ```bash", start);
  const close = guide.indexOf("   ```\n", open + 1);
  for (const indent of [3, 4, 5, 6]) {
    const pad = " ".repeat(indent);
    const source = guide.slice(0, open) + `      - Detail\n${pad}\`\`\`bash` +
      guide.slice(open + "   ```bash".length, close) + pad + guide.slice(close + 3);
    assert.deepEqual(localRestoreViolations(source), []);
    const parsed = markdownReader(() => source)("fixture.md");
    const original = markdownReader(() => guide)("fixture.md");
    assert.deepEqual(parsed.fences.map(({ info, lines, closed }) => ({ info, lines, closed })),
      original.fences.map(({ info, lines, closed }) => ({ info, lines, closed })));
  }
});

test("the production Markdown container transitions stay bounded on adversarial nesting", { timeout: 5_000 }, async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const heading = "## Upgrade and restore a local install";
  for (const depth of [64, 128, 256]) {
    const nested = Array.from({ length: depth }, (_, index) => `${"  ".repeat(index)}- Detail`).join("\n");
    // Invalid fence info must neither pop the list nor repeatedly walk it.
    const prose = "\n    ```invalid`".repeat(300);
    const source = `${nested}${prose}\n     ~~~bash\n    sample\n     ~~~\n`;
    const parsed = markdownReader(() => source)("fixture.md");
    assert.deepEqual(parsed.fences, [{ line: depth + 301, info: "bash", lines: ["sample"], closed: true }]);
    assert.equal(parsed.states[depth + 299].listContent, depth * 2);
    assert.equal(parsed.records[depth + 300].start, source.indexOf("     ~~~bash"));
    const quoted = `${heading}\n${"> ".repeat(depth)}    sample`;
    assert.equal(markdownReader(() => quoted)("fixture.md").states.at(-1).code, true);
    assert.deepEqual(localRestoreViolations(guide.replace(heading, quoted)).map(({ detail }) => detail), [
      "local restore command contract: unclosed fence or unapproved indented code",
    ]);
  }
});

test("the production restore contract handles all CommonMark line endings with source offsets", async (t) => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const heading = "## Upgrade and restore a local install";
  for (const eol of ["\n", "\r\n", "\r"]) await t.test(JSON.stringify(eol), () => {
    assert.deepEqual(localRestoreViolations(guide.replaceAll("\n", eol)), []);
    for (const block of ["```bash\ndropdb rejected-target\n```", "    dropdb rejected-target"]) {
      const insertion = `${heading}\n\n${block}\n\n`.replaceAll("\n", eol);
      const source = guide.replace(heading, insertion);
      const violations = localRestoreViolations(source);
      assert.equal(violations.length, 1);
      assert.ok([
        "local restore command contract: unclosed fence or unapproved indented code",
        "local restore command contract: unapproved shell fence: syntax, executable spelling or target changed",
      ].includes(violations[0].detail));
      const parsed = markdownReader(() => insertion)("fixture.md");
      const records = markdownLineRecords(insertion);
      assert.equal(parsed.records[2].start, insertion.indexOf(block.split("\n")[0]));
      assert.deepEqual(parsed.records.map(({ start, end }) => [start, end]), records.map(({ start, end }) => [start, end]));
      assert.equal(parsed.states[2].code || parsed.states[2].fenced, true);
    }
    const headings = `# First${eol}text${eol}## Second${eol}`;
    assert.deepEqual([...markdownAnalysis(headings).slugs], ["first", "second"]);
  });
});

test("the production restore contract rejects unreviewed rendered inline literals", async (t) => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const end = "## 3. Upgrade a self-hosted install";
  const command = "dropdb rejected-target";
  const forms = [
    `\`${command}\``, `\`\` ${command} \`\``, "`pg_restore\nrejected-target`",
    ...["code", "kbd", "samp", "tt"].flatMap((tag) => [
      `<${tag}>${command}</${tag}>`, `<${tag.toUpperCase()} class='sample'>${command}</${tag.toUpperCase()}>`,
      `<${tag}>${command}`, `<${tag}><b>${command}</b></${tag}>`,
    ]),
    "<code\f>dropdb rejected-target</code>", "<div>\n<code>dropdb rejected-target</code>\n</div>",
  ];
  for (const [index, form] of forms.entries()) await t.test(`form ${index}`, () => {
    assert.deepEqual(localRestoreViolations(guide.replace(end, `Recovery: ${form}\n\n${end}`)).map(({ detail }) => detail), [
      "local restore command contract: unapproved inline code",
    ]);
  });
});

test("the production restore contract preserves reviewed inline literals and hidden examples", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const end = "## 3. Upgrade a self-hosted install";
  for (const form of ["`AGENTS.md`", "`` AGENTS.md ``", "<code>AGENTS.md</code>", "<kbd>AGENTS.md</kbd>", "<samp>AGENTS.md</samp>", "<tt>AGENTS.md</tt>", "<!-- `dropdb rejected-target` <code>dropdb rejected-target</code> -->", "\\`dropdb rejected-target\\`", "\\<code>dropdb rejected-target\\</code>"]) {
    assert.deepEqual(localRestoreViolations(guide.replace(end, `Guidance: ${form}\n\n${end}`)), []);
  }
  assert.deepEqual(localRestoreViolations(`\`dropdb rejected-target\`\n\n${guide}`), []);
  assert.deepEqual(localRestoreViolations(guide.replace(end, `${end}\n\n<code>dropdb rejected-target</code>`)), []);
});

test("the production Markdown parser caps repeated same-line markers deterministically", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const heading = "## Upgrade and restore a local install";
  for (const depth of [65, 128, 512]) {
    const diagnostics = {};
    const source = `${heading}\n\n${"- ".repeat(depth)}sample`;
    const parsed = markdownReader(() => source, diagnostics)("fixture.md");
    assert.equal(parsed.containerLimitLine, 3);
    assert.equal(diagnostics.listMarkerSteps, 64);
    assert.deepEqual(localRestoreViolations(guide.replace(heading, source)).map(({ detail }) => detail), [
      "local restore command contract: Markdown container limit exceeded",
    ]);
  }
  const diagnostics = {};
  const parsed = markdownReader(() => "- ".repeat(64) + "sample", diagnostics)("fixture.md");
  assert.equal(parsed.containerLimitLine, 0);
  assert.equal(diagnostics.listMarkerSteps, 64);
});

test("the production restore contract sees backslash-prefixed HTML block tags", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const end = "## 3. Upgrade a self-hosted install";
  for (const form of ["<div>\\<pre>sample</pre></div>", "<div>\n\\<pre>sample</pre>\n</div>"]) {
    assert.deepEqual(localRestoreViolations(guide.replace(end, `${form}\n\n${end}`)).map(({ detail }) => detail), [
      "local restore command contract: unapproved raw HTML pre block",
    ]);
  }
  assert.deepEqual(localRestoreViolations(guide.replace(end, `Guidance: \\<pre>sample\\</pre>\n\n${end}`)), []);
});

test("the production restore contract rejects every client in rendered code forms", async (t) => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const end = "## 3. Upgrade a self-hosted install";
  for (const client of ["pg_restore", "dropdb", "psql", "createdb"]) {
    for (const form of [`\`${client} rejected-target\``, ...["code", "textarea", "xmp"].flatMap((tag) => [
      `<${tag}>${client} rejected-target</${tag}>`,
      `<${tag.toUpperCase()} class='sample'>${client} rejected-target</${tag.toUpperCase()}>`,
      `<${tag}>${client} rejected-target`,
      `<div>\n<${tag}>${client} rejected-target</${tag}>\n</div>`,
    ])]) await t.test(`${client} form ${form.split(">")[0]}`, () => {
      for (const prefix of ["", "Recovery: "]) {
        const violations = localRestoreViolations(guide.replace(end, `${prefix}${form}\n\n${end}`));
        assert.equal(violations.length, 1);
        assert.equal(violations[0].detail, prefix === "" && form.startsWith("<textarea>") && !form.includes("</textarea>")
          ? "local restore command contract: expected one bounded local procedure"
          : "local restore command contract: unapproved inline code");
      }
    });
  }
  for (const form of ["`AGENTS.md`", "<code>AGENTS.md</code>", "<textarea>AGENTS.md</textarea>", "<xmp>AGENTS.md</xmp>"]) {
    assert.deepEqual(localRestoreViolations(guide.replace(end, `${form}\n\n${end}`)), []);
  }
});

test("the production restore contract accepts empty list markers with trailing whitespace", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const end = "## 3. Upgrade a self-hosted install";
  for (const marker of ["-      ", "+      ", "*      ", "1.      ", "2)      ", "-\t    ", "- -      "]) {
    assert.equal(markdownReader(() => marker)("fixture.md").states[0].code, false);
    assert.deepEqual(localRestoreViolations(guide.replace(end, `${marker}\n\n${end}`)), []);
    const code = `${marker}sample`;
    assert.equal(markdownReader(() => code)("fixture.md").states[0].code, true);
    assert.equal(localRestoreViolations(guide.replace(end, `${code}\n\n${end}`)).length, 1);
  }
});

function literalRestoreFixture(guide, transform = (blocks) => blocks) {
  const parsed = markdownReader(() => guide)("fixture.md");
  const start = parsed.lines.indexOf("## Upgrade and restore a local install");
  const end = parsed.lines.indexOf("## 3. Upgrade a self-hosted install");
  const blocks = parsed.fences.filter(({ line }) => line > start + 1 && line < end + 1);
  return `${parsed.lines[start]}\n\n${transform(blocks).map(({ lines }) => `\`\`\`bash\n${lines.join("\n")}\n\`\`\``).join("\n\n")}\n\n${parsed.lines[end]}\n`;
}

test("the production restore contract accepts equivalent fence opener indentation", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const fixture = literalRestoreFixture(guide);
  for (const spaces of [0, 1, 2, 3]) {
    const indented = fixture.replace(/^(```.*|(?!(?:##|$)).+)$/gm, " ".repeat(spaces) + "$1");
    assert.deepEqual(localRestoreViolations(indented), [], `indent ${spaces}`);
    assert.equal(localRestoreViolations(indented.replace("pg_restore --exit-on-error", "pg_restore --changed")).length, 1);
    const uneven = `${" ".repeat(spaces)}\`\`\`bash\n${" ".repeat(Math.max(0, spaces - 1))}sample\n${" ".repeat(spaces)}\`\`\``;
    assert.deepEqual(markdownReader(() => uneven)("fixture.md").fences[0].lines, ["sample"]);
    const extra = `${" ".repeat(spaces)}\`\`\`bash\n${" ".repeat(spaces)}\tsample\n${" ".repeat(spaces)}\`\`\``;
    assert.deepEqual(markdownReader(() => extra)("fixture.md").fences[0].lines, ["\tsample"]);
  }
});

test("the production restore contract compares the complete ordered block inventory", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  for (const transform of [
    (blocks) => blocks.slice(0, -1),
    (blocks) => [blocks[1], blocks[0], ...blocks.slice(2)],
    (blocks) => [...blocks, blocks[0]],
    (blocks) => blocks.map((block, index) => index ? block : { ...block, lines: [...block.lines, "changed"] }),
  ]) assert.equal(localRestoreViolations(literalRestoreFixture(guide, transform)).length, 1);
});

test("the production restore contract reports exact fence and rendered code lines", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const fixture = literalRestoreFixture(guide);
  const changed = fixture.replace("pg_dump --format=custom", "pg_dump --changed");
  assert.equal(localRestoreViolations(changed)[0].line, 3);
  for (const form of ["`dropdb rejected-target`", "<code>psql rejected-target</code>", "<textarea>createdb rejected-target</textarea>", "<pre>sample</pre>", "    sample"]) {
    const source = fixture.replace("\n\n", `\n\n${form}\n\n`);
    assert.equal(localRestoreViolations(source)[0].line, 3);
  }
});

test("the reviewed restore block inventory shares the complete environment prelude", async () => {
  const { LOCAL_RESTORE_BLOCKS } = await import("./lib/local-restore-contract.mjs");
  assert.ok(Array.isArray(LOCAL_RESTORE_BLOCKS));
  const prelude = ["unset DATABASE_URL", "set -a", ". ./.env || { set +a; exit 1; }", "set +a", 'test -n "${DATABASE_URL:-}" || exit 1'];
  const recipients = LOCAL_RESTORE_BLOCKS.filter(({ lines }) => lines.includes(prelude[0]));
  assert.deepEqual(recipients.map(({ name }) => name), ["backup", "checkout", "source-check", "restore", "restored-server-check", "recovery"]);
  for (const { lines } of recipients) {
    const start = lines.indexOf(prelude[0]);
    assert.deepEqual(lines.slice(start, start + prelude.length), prelude);
    assert.equal(lines.filter((line) => line === prelude[0]).length, 1);
  }
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const published = markdownReader(() => literalRestoreFixture(guide))("fixture.md").fences;
  assert.deepEqual(published.map(({ lines }) => lines), LOCAL_RESTORE_BLOCKS.map(({ lines }) => lines));
});

test("production anchor analysis uses HTML block state for backslash escapes", () => {
  for (const tag of ["pre", "a href='missing.md'"]) {
    const source = `<div>\\<${tag}>sample</div>`;
    const parsed = markdownReader(() => source)("fixture.md");
    // Exercise the exported analysis on unmasked HTML too: the block state,
    // rather than incidental whitespace masking, owns escape semantics.
    const analysis = markdownAnalysis(source, undefined, source, parsed.records, parsed.states);
    assert.ok(analysis.tags.some(({ text }) => text === `<${tag}>`));
    const inline = `Guidance: \\<${tag}>sample`;
    const paragraph = markdownReader(() => inline)("fixture.md");
    assert.deepEqual(markdownAnalysis(inline, undefined, inline, paragraph.records, paragraph.states).tags, []);
  }
});

test("malformed type 6 openers expose restore fences in every container", async (t) => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const heading = "## Upgrade and restore a local install";
  for (const opener of ["<div/foo>", "<div/", "</div/foo>", "<h2/id>"]) {
    for (const prefix of ["", "  ", "> "]) {
      for (const client of ["dropdb", "pg_restore"]) await t.test(`${opener} ${JSON.stringify(prefix)} ${client}`, () => {
        const block = `${prefix === "  " ? "- item\n" : ""}${[opener, "```bash", `${client} rejected-target`, "```"].map((line) => prefix + line).join("\n")}`;
        const parsed = markdownReader(() => block)("fixture.md");
        assert.deepEqual(parsed.fences, [{ line: prefix === "  " ? 3 : 2, info: "bash", lines: [`${client} rejected-target`], closed: true }]);
        const source = guide.replace(heading, `${heading}\n\n${block}`);
        assert.deepEqual(localRestoreViolations(source).map(({ code, line, detail }) => ({ code, line, detail })), [{
          code: "local-restore-command-contract",
          line: source.split("\n").findIndex((line) => line === `${prefix}\`\`\`bash`) + 1,
          detail: "local restore command contract: unapproved shell fence: syntax, executable spelling or target changed",
        }]);
      });
    }
  }
  for (const opener of ["<div>", "<div/>"]) {
    for (const prefix of ["", "  ", "> "]) {
      const block = `${prefix === "  " ? "- item\n" : ""}${[opener, "```bash", "dropdb rejected-target", "```", "</div>"].map((line) => prefix + line).join("\n")}`;
      assert.deepEqual(markdownReader(() => block)("fixture.md").fences, []);
      assert.deepEqual(localRestoreViolations(guide.replace(heading, `${heading}\n\n${block}\n`)), []);
    }
  }
});

test("the restore contract rejects legacy preformatted HTML containers", async (t) => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const end = "## 3. Upgrade a self-hosted install";
  // pre/listing/plaintext are block preformatted containers; code/kbd/samp/tt
  // and the raw text elements textarea/xmp already have literal checks below.
  for (const tag of ["pre", "listing", "plaintext"]) {
    const forms = [
      `<${tag}>dropdb rejected-target</${tag}>`,
      `<${tag}>\ndropdb rejected-target\n</${tag}>`,
      `<${tag.toUpperCase()} class='sample'>pg_restore rejected-target</${tag.toUpperCase()}>`,
      `<${tag}\tclass="sample">dropdb rejected-target</${tag} >`,
      `<${tag}\n class="sample">dropdb rejected-target</${tag}>`,
      `<${tag}\fclass="sample">dropdb rejected-target</${tag}>`,
      `<${tag}>dropdb rejected-target`,
      `<${tag}/>dropdb rejected-target</${tag}>`,
      `<div><${tag}>dropdb rejected-target</${tag}></div>`,
      `<${tag}>AGENTS.md</${tag}>`,
    ];
    for (const [index, form] of forms.entries()) await t.test(`${tag} form ${index}`, () => {
      const source = guide.replace(end, `Recovery: ${form}\n\n${end}`);
      assert.deepEqual(localRestoreViolations(source).map(({ line, detail }) => ({ line, detail })), [{
        line: source.split("\n").findIndex((line) => line.startsWith("Recovery: ")) + 1,
        detail: `local restore command contract: unapproved raw HTML ${tag} block`,
      }]);
    });
  }
});

test("preformatted HTML rejection respects procedure boundaries and hidden text", async () => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const end = "## 3. Upgrade a self-hosted install";
  for (const tag of ["listing", "plaintext"]) {
    const form = `<${tag}>dropdb rejected-target</${tag}>`;
    for (const hidden of [`<!-- ${form} -->`, `Prose: \\<${tag}>dropdb rejected-target\\</${tag}>`, `</${tag}>`, `<${tag}-example>safe prose</${tag}-example>`]) {
      assert.deepEqual(localRestoreViolations(guide.replace(end, `${hidden}\n\n${end}`)), [], hidden);
    }
    if (tag === "listing") assert.deepEqual(localRestoreViolations(`${form}\n\n${guide}`), []);
    assert.deepEqual(localRestoreViolations(guide.replace(end, `${end}\n\n${form}`)), []);
    assert.deepEqual(localRestoreViolations(guide.replace(end, `Recovery: <${tag}>\n\n${end}\n\n</${tag}>`)).map(({ detail }) => detail),
      [`local restore command contract: unapproved raw HTML ${tag} block`]);
  }
  for (const tag of ["code", "kbd", "samp", "tt", "textarea", "xmp"]) {
    assert.deepEqual(localRestoreViolations(guide.replace(end, `Recovery: <${tag}>dropdb rejected-target</${tag}>\n\n${end}`)).map(({ detail }) => detail),
      ["local restore command contract: unapproved inline code"]);
    assert.deepEqual(localRestoreViolations(guide.replace(end, `Recovery: <${tag}>AGENTS.md</${tag}>\n\n${end}`)), []);
  }
});

test("legacy preformatted blocks fail closed in lists and blockquotes", async (t) => {
  const guide = await readFile(path.join(userDocsRoot, "self-hosting.md"), "utf8");
  const end = "## 3. Upgrade a self-hosted install";
  for (const tag of ["listing", "plaintext"]) {
    for (const prefix of ["", "  ", "> "]) {
      for (const closing of [true, false]) await t.test(`${tag} ${JSON.stringify(prefix)} closing=${closing}`, () => {
        const block = `${prefix === "  " ? "- item\n" : ""}${[`<${tag}>`, "dropdb rejected-target", ...(closing ? [`</${tag}>`] : [])].map((line) => prefix + line).join("\n")}`;
        const source = guide.replace(end, `${block}\n\n${end}`);
        assert.deepEqual(localRestoreViolations(source).map(({ line, detail }) => ({ line, detail })), [{
          line: source.split("\n").findIndex((line) => line === `${prefix}<${tag}>`) + 1,
          detail: `local restore command contract: unapproved raw HTML ${tag} block`,
        }]);
      });
    }
  }
});
