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

import { prismaDatabaseUrl } from "./lib/maintenance-database-policy.mjs";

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

function localUpgradeProcedure(markdown) {
  return markdown.match(
    /## Upgrade and restore a local install([\s\S]*?)## 3\. Upgrade a self-hosted install/,
  )?.[1];
}

function documentedDatabaseTargets(procedure, variableName) {
  const assignment = new RegExp(
    `^\\s*${variableName}="([^"]+)"$`,
    "gm",
  );
  return [...procedure.matchAll(assignment)].map(
    (match) => new URL(match[1]).pathname.slice(1),
  );
}

function fencedCodeBlocks(markdown, language) {
  const blocks = [];
  let openFence;

  for (const line of markdown.split("\n")) {
    if (!openFence) {
      const opener = line.match(/^( {0,3})(`{3,}|~{3,})(.*)$/);
      if (!opener || (opener[2][0] === "`" && opener[3].includes("`"))) {
        continue;
      }
      openFence = {
        marker: opener[2][0],
        length: opener[2].length,
        language: opener[3].trim(),
        lines: [],
      };
      continue;
    }

    const closer = line.match(/^( {0,3})(`+|~+)[ \t]*$/);
    if (
      closer?.[2][0] === openFence.marker &&
      closer[2].length >= openFence.length
    ) {
      if (openFence.language === language) {
        blocks.push(openFence.lines.join("\n"));
      }
      openFence = undefined;
      continue;
    }
    openFence.lines.push(line);
  }

  return blocks;
}

function straightLineCommands(block) {
  return block.split("\n").map((line) => line.trim());
}

function assertLocalRestoreTargets(procedure) {
  const localTargetError = "local pg_restore target must be conference_os_restore_test";
  const bashBlocks = fencedCodeBlocks(procedure, "bash");
  const databaseClientOccurrences = (client) =>
    procedure.match(new RegExp(`\\b${client}\\b`, "g")) ?? [];
  assert.equal(
    databaseClientOccurrences("pg_restore").length,
    1,
    "the local procedure must contain exactly one pg_restore command",
  );
  assert.equal(
    databaseClientOccurrences("dropdb").length,
    1,
    "the local procedure must contain exactly one dropdb command",
  );

  const documentedRestoreCommand =
    'pg_restore --exit-on-error --no-owner --no-privileges --dbname="$LOCAL_RESTORE_LIBPQ_URL" ../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1';
  const restoreCommandLines = procedure
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /\bpg_restore\b/.test(line));
  assert.equal(
    restoreCommandLines[0],
    documentedRestoreCommand,
    "the local pg_restore command must remain fail closed",
  );

  const restoreBlocks = bashBlocks.filter((block) => /\bpg_restore\b/.test(block));
  assert.equal(
    restoreBlocks.length,
    1,
    "the local procedure must contain one pg_restore fenced block",
  );
  const restoreBlock = restoreBlocks[0];
  assert.doesNotMatch(
    restoreBlock,
    /^ {0,3}(?:`{3,}|~{3,})/m,
    "the local pg_restore fenced block must close at its intended boundary",
  );
  const restoreAssignments = restoreBlock
    .split("\n")
    .map((line) => line.trimStart())
    .filter((line) => /\bLOCAL_RESTORE_LIBPQ_URL\s*=/.test(line));
  assert.ok(
    restoreAssignments.length > 0,
    "the pg_restore block must assign its restore URL",
  );
  const documentedRestoreAssignment =
    'LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test"';
  const restoreAssignment = restoreAssignments.at(-1);
  const restoreAssignmentMatch = restoreAssignment.match(
    /^LOCAL_RESTORE_LIBPQ_URL="([^"]+)"$/,
  );
  let restoreUrl;
  try {
    restoreUrl = new URL(restoreAssignmentMatch?.[1]);
  } catch {
    assert.fail(localTargetError);
  }
  const effectiveDatabase = restoreUrl.searchParams.has("dbname")
    ? restoreUrl.searchParams.get("dbname")
    : restoreUrl.pathname.slice(1);
  assert.equal(effectiveDatabase, "conference_os_restore_test", localTargetError);
  assert.equal(restoreAssignment, documentedRestoreAssignment, localTargetError);
  const restoreIdentityCheck =
    'test "$(psql --dbname="$LOCAL_RESTORE_LIBPQ_URL" --tuples-only --no-align --command=\'SELECT current_database();\')" = \'conference_os_restore_test\' || exit 1';
  const restoreBlockLines = straightLineCommands(restoreBlock);
  const assignmentOffset = restoreBlockLines.indexOf(documentedRestoreAssignment);
  const identityOffset = restoreBlockLines.indexOf(restoreIdentityCheck);
  const restoreOffset = restoreBlockLines.indexOf(documentedRestoreCommand);
  assert.notEqual(
    identityOffset,
    -1,
    "the local restore identity expectation must be conference_os_restore_test",
  );
  assert.ok(
    assignmentOffset < identityOffset && identityOffset < restoreOffset,
    "the restore URL assignment must precede identity validation and pg_restore",
  );
  assert.equal(
    restoreBlockLines
      .slice(assignmentOffset + 1, restoreOffset)
      .filter((line) => /\bLOCAL_RESTORE_LIBPQ_URL\s*=/.test(line)).length,
    0,
    "the restore URL must not be reassigned before pg_restore",
  );
  assert.deepEqual(
    restoreBlockLines,
    [
      "unset DATABASE_URL",
      "set -a",
      ". ./.env || { set +a; exit 1; }",
      "set +a",
      'test -n "${DATABASE_URL:-}" || exit 1',
      'LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"',
      documentedRestoreAssignment,
      'test -r "$PGPASSFILE" || exit 1',
      'if test "$(psql --dbname="$LOCAL_LIBPQ_URL" --tuples-only --no-align --command="SELECT 1 FROM pg_database WHERE datname = \'conference_os_restore_test\';")" = 1; then echo "Restore database already exists; inspect it or run the recovery block before retrying." >&2; exit 1; fi',
      'createdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1',
      'LOCAL_RESTORE_URL="${DATABASE_URL%conference_os_local}conference_os_restore_test"',
      restoreIdentityCheck,
      documentedRestoreCommand,
      'SOURCE_COMMIT="$EXPECTED_COMMIT" DATABASE_URL="$LOCAL_RESTORE_URL" npx next dev -p 3112 --hostname 127.0.0.1',
    ],
    "the local restore fence must match the documented straight-line command contract",
  );
  const restoreTargets = documentedDatabaseTargets(
    procedure,
    "LOCAL_RESTORE_LIBPQ_URL",
  );
  assert.ok(
    restoreTargets.length > 0,
    "the local restore URL variable must be documented",
  );
  for (const target of restoreTargets) {
    assert.equal(
      target,
      "conference_os_restore_test",
      localTargetError,
    );
  }

  const restoreCommands = procedure
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("pg_restore "));
  assert.equal(
    restoreCommands.length,
    1,
    "the local procedure must contain exactly one pg_restore command",
  );
  const restoreVariable = restoreCommands[0].match(
    /(?:^|\s)--dbname="\$([A-Z][A-Z0-9_]*)"(?:\s|$)/,
  )?.[1];
  assert.equal(
    restoreVariable,
    "LOCAL_RESTORE_LIBPQ_URL",
    "local pg_restore must use its disposable restore URL variable",
  );

  const maintenanceTargets = documentedDatabaseTargets(
    procedure,
    "LOCAL_LIBPQ_URL",
  );
  assert.ok(
    maintenanceTargets.length > 0,
    "the local maintenance URL variable must be documented",
  );
  for (const target of maintenanceTargets) {
    assert.equal(
      target,
      "conference_os_local",
      "local cleanup maintenance URL must remain conference_os_local",
    );
  }

  const recoveryPortCheck =
    'node --input-type=module -e \'import { connect } from "node:net"; const socket = connect(3112, "127.0.0.1").once("connect", () => process.exit(1)).once("error", () => process.exit(0)); socket.setTimeout(2000, () => process.exit(1));\' || exit 1';
  const recoveryBlocks = bashBlocks.filter((block) =>
    straightLineCommands(block).includes(recoveryPortCheck),
  );
  assert.equal(
    recoveryBlocks.length,
    1,
    "the local procedure must contain one fenced recovery block",
  );
  const recoveryBlock = recoveryBlocks[0];
  const cleanupBlocks = bashBlocks.filter((block) => /\bdropdb\b/.test(block));
  assert.equal(
    cleanupBlocks.length,
    1,
    "the local cleanup command must remain inside its fenced recovery block",
  );
  assert.equal(
    cleanupBlocks[0],
    recoveryBlock,
    "the local cleanup command must remain inside its fenced recovery block",
  );
  const recoveryBlockLines = straightLineCommands(recoveryBlock);
  const cleanupMaintenanceAssignments = recoveryBlockLines
    .filter((line) => line.startsWith("LOCAL_LIBPQ_URL="));
  assert.deepEqual(
    cleanupMaintenanceAssignments,
    [
      'LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"',
    ],
    "local cleanup maintenance URL must use the documented loopback endpoint",
  );
  const cleanupCommands = procedure
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("dropdb "));
  assert.equal(
    cleanupCommands.length,
    1,
    "the local procedure must contain exactly one dropdb command",
  );
  const cleanup = cleanupCommands[0].match(
    /^dropdb --maintenance-db="\$([A-Z][A-Z0-9_]*)" ([a-z0-9_]+) \|\| exit 1$/,
  );
  assert.ok(cleanup, "the local cleanup command must remain fail closed");
  assert.equal(
    cleanup[1],
    "LOCAL_LIBPQ_URL",
    "local cleanup must use the intended maintenance URL",
  );
  assert.equal(
    cleanup[2],
    "conference_os_restore_test",
    "local cleanup target must be conference_os_restore_test",
  );
  assert.deepEqual(
    recoveryBlockLines,
    [
      recoveryPortCheck,
      "unset DATABASE_URL",
      "set -a",
      ". ./.env || { set +a; exit 1; }",
      "set +a",
      'test -n "${DATABASE_URL:-}" || exit 1',
      'LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"',
      'test -r "$PGPASSFILE" || exit 1',
      'test "$(psql --dbname="$LOCAL_LIBPQ_URL" --tuples-only --no-align --command=\'SELECT current_database();\')" = \'conference_os_local\' || exit 1',
      'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1',
    ],
    "the local recovery fence must match the documented straight-line command contract",
  );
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

test("the local restore rehearsal targets only the disposable restore database", async () => {
  const guide = await readFile(
    path.join(userDocsRoot, "self-hosting.md"),
    "utf8",
  );
  const procedure = localUpgradeProcedure(guide);
  assert.ok(procedure, "the local upgrade procedure must exist");
  assertLocalRestoreTargets(procedure);
});

test("the local restore rehearsal rejects source database target mutations", async (t) => {
  const guide = await readFile(
    path.join(userDocsRoot, "self-hosting.md"),
    "utf8",
  );
  const procedure = localUpgradeProcedure(guide);
  assert.ok(procedure, "the local upgrade procedure must exist");

  const documentedRestoreCommand =
    'pg_restore --exit-on-error --no-owner --no-privileges --dbname="$LOCAL_RESTORE_LIBPQ_URL" ../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1';
  const restoreBlock = fencedCodeBlocks(procedure, "bash")
    .find((block) => block.includes(documentedRestoreCommand));
  assert.ok(restoreBlock, "the mutation fixture must find the restore block");
  const documentedRestoreAssignment =
    'LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test"';
  const restoreBlockAssignmentWith = (assignment) =>
    procedure.replace(
      restoreBlock,
      restoreBlock.replace(documentedRestoreAssignment, assignment),
    );
  const restoreIdentityCheck =
    'test "$(psql --dbname="$LOCAL_RESTORE_LIBPQ_URL" --tuples-only --no-align --command=\'SELECT current_database();\')" = \'conference_os_restore_test\' || exit 1';
  const restoreAfterIdentityWith = (command) =>
    procedure.replace(restoreIdentityCheck, `${restoreIdentityCheck}\n${command}`);
  const cleanupIdentityCheck =
    'test "$(psql --dbname="$LOCAL_LIBPQ_URL" --tuples-only --no-align --command=\'SELECT current_database();\')" = \'conference_os_local\' || exit 1';
  const cleanupAfterIdentityWith = (command) =>
    procedure.replace(cleanupIdentityCheck, `${cleanupIdentityCheck}\n${command}`);

  await t.test("the restore block requires a valid Markdown closing fence", () => {
    const mutation = procedure.replace(
      '   SOURCE_COMMIT="$EXPECTED_COMMIT" DATABASE_URL="$LOCAL_RESTORE_URL" npx next dev -p 3112 --hostname 127.0.0.1\n   ```\n\n   In a second terminal',
      '   SOURCE_COMMIT="$EXPECTED_COMMIT" DATABASE_URL="$LOCAL_RESTORE_URL" npx next dev -p 3112 --hostname 127.0.0.1\n   ``` trailing text\n\n   In a second terminal',
    );
    assert.notEqual(mutation, procedure, "the closing-fence mutation must apply");
    assert.throws(
      () => assertLocalRestoreTargets(mutation),
      /the local pg_restore fenced block must close at its intended boundary/,
    );
  });

  await t.test("the restore URL assignment must precede its uses", () => {
    const mutation = restoreBlockAssignmentWith("").replace(
      documentedRestoreCommand,
      `${documentedRestoreCommand}\n${documentedRestoreAssignment}`,
    );
    assert.notEqual(mutation, procedure, "the assignment-order mutation must apply");
    assert.throws(
      () => assertLocalRestoreTargets(mutation),
      /the restore URL assignment must precede identity validation and pg_restore/,
    );
  });

  for (const [name, command] of [
    [
      "an appended dbname query override",
      'LOCAL_RESTORE_LIBPQ_URL+="?dbname=conference_os_local"',
    ],
    [
      "a subscript assignment",
      'LOCAL_RESTORE_LIBPQ_URL[0]="postgresql://conference_os@127.0.0.1:55432/conference_os_local"',
    ],
    [
      "printf -v",
      'printf -v LOCAL_RESTORE_LIBPQ_URL %s "postgresql://conference_os@127.0.0.1:55432/conference_os_local"',
    ],
    [
      "read",
      'read -r LOCAL_RESTORE_LIBPQ_URL <<< "postgresql://conference_os@127.0.0.1:55432/conference_os_local"',
    ],
    [
      "a nameref",
      'declare -n RESTORE_URL_ALIAS=LOCAL_RESTORE_LIBPQ_URL; RESTORE_URL_ALIAS="postgresql://conference_os@127.0.0.1:55432/conference_os_local"',
    ],
    [
      "declare",
      'declare LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"',
    ],
    [
      "export",
      'export LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"',
    ],
    ["sourced code", ". ./unsafe-restore-env"],
  ]) {
    await t.test(`the restore fence rejects ${name} after identity validation`, () => {
      const mutation = restoreAfterIdentityWith(command);
      assert.notEqual(mutation, procedure, `the ${name} mutation must apply`);
      assert.throws(
        () => assertLocalRestoreTargets(mutation),
        /the local restore fence must match the documented straight-line command contract|local pg_restore target must be conference_os_restore_test/,
      );
    });
  }

  await t.test("cleanup must use the documented maintenance endpoint", () => {
    const mutation = procedure.replace(
      'LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"\n   test -r "$PGPASSFILE" || exit 1\n   test "$(psql --dbname="$LOCAL_LIBPQ_URL"',
      'LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55433/conference_os_local"\n   test -r "$PGPASSFILE" || exit 1\n   test "$(psql --dbname="$LOCAL_LIBPQ_URL"',
    );
    assert.notEqual(mutation, procedure, "the cleanup-port mutation must apply");
    assert.throws(
      () => assertLocalRestoreTargets(mutation),
      /local cleanup maintenance URL must use the documented loopback endpoint/,
    );
  });

  for (const [name, command] of [
    [
      "a declare port override",
      'declare LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55433/conference_os_local"',
    ],
    ["an appended port override", 'LOCAL_LIBPQ_URL+=":55433"'],
    [
      "a subscript assignment",
      'LOCAL_LIBPQ_URL[0]="postgresql://conference_os@127.0.0.1:55433/conference_os_local"',
    ],
    [
      "printf -v",
      'printf -v LOCAL_LIBPQ_URL %s "postgresql://conference_os@127.0.0.1:55433/conference_os_local"',
    ],
    [
      "read",
      'read -r LOCAL_LIBPQ_URL <<< "postgresql://conference_os@127.0.0.1:55433/conference_os_local"',
    ],
    [
      "a nameref",
      'declare -n CLEANUP_URL_ALIAS=LOCAL_LIBPQ_URL; CLEANUP_URL_ALIAS="postgresql://conference_os@127.0.0.1:55433/conference_os_local"',
    ],
    [
      "export",
      'export LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55433/conference_os_local"',
    ],
    ["sourced code", ". ./unsafe-cleanup-env"],
  ]) {
    await t.test(`the recovery fence rejects ${name} after identity validation`, () => {
      const mutation = cleanupAfterIdentityWith(command);
      assert.notEqual(mutation, procedure, `the ${name} mutation must apply`);
      assert.throws(
        () => assertLocalRestoreTargets(mutation),
        /the local recovery fence must match the documented straight-line command contract/,
      );
    });
  }

  await t.test("dropdb must remain inside the fenced recovery block", () => {
    const documentedCleanupCommand =
      'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1';
    const recoveryBlock = fencedCodeBlocks(procedure, "bash").find((block) =>
      block.includes(documentedCleanupCommand),
    );
    assert.ok(recoveryBlock, "the mutation fixture must find the recovery block");
    const mutation = procedure.replace(
      `${recoveryBlock}\n   \`\`\``,
      `${recoveryBlock.replace(`\n   ${documentedCleanupCommand}`, "")}\n   \`\`\`\n${documentedCleanupCommand}`,
    );
    assert.notEqual(mutation, procedure, "the cleanup-scope mutation must apply");
    assert.throws(
      () => assertLocalRestoreTargets(mutation),
      /the local cleanup command must remain inside its fenced recovery block/,
    );
  });

  await t.test("dropdb cannot move into the backup fence", () => {
    const documentedCleanupCommand =
      'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1';
    const backupBlock = fencedCodeBlocks(procedure, "bash").find((block) =>
      block.includes("pg_dump --format=custom"),
    );
    const recoveryBlock = fencedCodeBlocks(procedure, "bash").find((block) =>
      block.includes(documentedCleanupCommand),
    );
    assert.ok(backupBlock, "the mutation fixture must find the backup block");
    assert.ok(recoveryBlock, "the mutation fixture must find the recovery block");
    const mutation = procedure
      .replace(
        recoveryBlock,
        recoveryBlock.replace(`\n   ${documentedCleanupCommand}`, ""),
      )
      .replace(backupBlock, `${backupBlock}\n${documentedCleanupCommand}`);
    assert.notEqual(mutation, procedure, "the backup-scope mutation must apply");
    assert.throws(
      () => assertLocalRestoreTargets(mutation),
      /the local cleanup command must remain inside its fenced recovery block/,
    );
  });

  await t.test("pg_restore cannot target the source database", () => {
    const mutation = procedure.replace(
      'LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test"',
      'LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"',
    );
    assert.notEqual(mutation, procedure, "the restore mutation must apply");
    assert.throws(
      () => assertLocalRestoreTargets(mutation),
      /local pg_restore target must be conference_os_restore_test/,
    );
  });

  await t.test("the restore-block URL cannot use a commented source target", () => {
    const mutation = restoreBlockAssignmentWith(
      'LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local" # unsafe override',
    );
    assert.notEqual(mutation, procedure, "the commented URL mutation must apply");
    assert.throws(
      () => assertLocalRestoreTargets(mutation),
      /local pg_restore target must be conference_os_restore_test/,
    );
  });

  await t.test("the restore-block URL cannot use a dbname query override", () => {
    const mutation = restoreBlockAssignmentWith(
      'LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test?dbname=conference_os_local"',
    );
    assert.notEqual(mutation, procedure, "the query override mutation must apply");
    assert.throws(
      () => assertLocalRestoreTargets(mutation),
      /local pg_restore target must be conference_os_restore_test/,
    );
  });

  for (const [name, assignment] of [
    ["trailing whitespace", `${documentedRestoreAssignment} `],
    [
      "single quotes",
      "LOCAL_RESTORE_LIBPQ_URL='postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test'",
    ],
  ]) {
    await t.test(`the restore-block URL rejects ${name}`, () => {
      const mutation = restoreBlockAssignmentWith(assignment);
      assert.notEqual(mutation, procedure, `the ${name} mutation must apply`);
      assert.throws(
        () => assertLocalRestoreTargets(mutation),
        /local pg_restore target must be conference_os_restore_test/,
      );
    });
  }

  for (const [name, replacement] of [
    [
      "a later short destination flag cannot override pg_restore",
      'pg_restore --exit-on-error --no-owner --no-privileges --dbname="$LOCAL_RESTORE_LIBPQ_URL" ../conference-os-local-backup/conference-os-before-upgrade.dump -d conference_os_local || exit 1',
    ],
    [
      "pg_restore cannot recreate the archive source database",
      'pg_restore --clean --create --exit-on-error --no-owner --no-privileges --dbname="$LOCAL_RESTORE_LIBPQ_URL" ../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1',
    ],
  ]) {
    await t.test(name, () => {
      const mutation = procedure.replace(
        'pg_restore --exit-on-error --no-owner --no-privileges --dbname="$LOCAL_RESTORE_LIBPQ_URL" ../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1',
        replacement,
      );
      assert.notEqual(mutation, procedure, "the pg_restore mutation must apply");
      assert.throws(
        () => assertLocalRestoreTargets(mutation),
        /the local pg_restore command must remain fail closed/,
      );
    });
  }

  await t.test("a semicolon cannot append another database client", () => {
    const mutation = procedure.replace(
      'pg_restore --exit-on-error --no-owner --no-privileges --dbname="$LOCAL_RESTORE_LIBPQ_URL" ../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1',
      'pg_restore --exit-on-error --no-owner --no-privileges --dbname="$LOCAL_RESTORE_LIBPQ_URL" ../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1; dropdb --maintenance-db=postgres conference_os_local',
    );
    assert.notEqual(mutation, procedure, "the appended dropdb mutation must apply");
    assert.throws(
      () => assertLocalRestoreTargets(mutation),
      /the local procedure must contain exactly one dropdb command/,
    );
  });

  await t.test("the restore identity expectation cannot name the source", () => {
    const mutation = procedure.replace(
      'test "$(psql --dbname="$LOCAL_RESTORE_LIBPQ_URL" --tuples-only --no-align --command=\'SELECT current_database();\')" = \'conference_os_restore_test\' || exit 1',
      'test "$(psql --dbname="$LOCAL_RESTORE_LIBPQ_URL" --tuples-only --no-align --command=\'SELECT current_database();\')" = \'conference_os_local\' || exit 1',
    );
    assert.notEqual(mutation, procedure, "the restore identity mutation must apply");
    assert.throws(
      () => assertLocalRestoreTargets(mutation),
      /the local restore identity expectation must be conference_os_restore_test/,
    );
  });

  for (const client of ["pg_restore", "dropdb"]) {
    await t.test(`command cannot hide an extra ${client} invocation`, () => {
      const mutation = `${procedure}\n\n   \`\`\`bash\n   command ${client} --help\n   \`\`\``;
      assert.throws(
        () => assertLocalRestoreTargets(mutation),
        new RegExp(`the local procedure must contain exactly one ${client} command`),
      );
    });
  }

  for (const [name, command] of [
    ["an indented command", "   command pg_restore --help"],
    ["an alternate shell fence", "```sh\ncommand dropdb --help\n```"],
  ]) {
    await t.test(`${name} cannot hide an extra database client`, () => {
      const mutation = `${procedure}\n\n${command}`;
      assert.throws(
        () => assertLocalRestoreTargets(mutation),
        /the local procedure must contain exactly one (?:pg_restore|dropdb) command/,
      );
    });
  }

  await t.test("dropdb cannot target the source database", () => {
    const mutation = procedure.replace(
      'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1',
      'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_local || exit 1',
    );
    assert.notEqual(mutation, procedure, "the cleanup mutation must apply");
    assert.throws(
      () => assertLocalRestoreTargets(mutation),
      /local cleanup target must be conference_os_restore_test/,
    );
  });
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
