/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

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

test("the self-hosting rehearsal pins database identity and operator safety", async () => {
  const guide = await readFile(
    path.join(userDocsRoot, "self-hosting.md"),
    "utf8",
  );

  const requiredClaims = [
    "Production baseline is PostgreSQL 16; PostgreSQL 15+ is supported only for local development.",
    "only when the origin is reachable only through that complete trusted proxy chain. A bypass or shorter path lets a caller supply the `X-Forwarded-For` value used for rate limits and request attribution.",
    "Install the revision's locked dependencies before invoking Prisma or `tsx` scripts.",
    "DATABASE_URL='postgresql://127.0.0.1:55432/conference_os_local' npm run seed:demo",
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
    "The complete URL includes the exact database path and percent-encoded username and password",
    "DATABASE_URL=\"$PRODUCTION_DATABASE_URL\" node --input-type=module -e 'import { connectAndApplyLedgerRenames } from \"./scripts/migration-ledger-renames.mjs\"; await connectAndApplyLedgerRenames(process.env.DATABASE_URL);'",
    "DATABASE_URL=\"$PRODUCTION_DATABASE_URL\" npx prisma migrate deploy",
    "systemctl --user restart conference-os",
    "VERCEL_GIT_COMMIT_SHA takes precedence over SOURCE_COMMIT",
    "does not prove which database the service uses",
    "SOURCE_EVENT_COUNT=",
    "env -u VERCEL_GIT_COMMIT_SHA DATABASE_URL=\"$RESTORE_DATABASE_URL\" SOURCE_COMMIT=\"$EXPECTED_COMMIT\" npm start -- -p 3101",
    "dropdb --maintenance-db=\"$PRODUCTION_DATABASE_URL\" conference_os_restore_test",
    "Do not edit `.env`, `.env.local`, `.env.production`, or the managed service's protected environment file.",
    "SECRETS_ENCRYPTION_KEY",
    "COMM_PREFERENCE_TOKEN_SECRET",
    "TEST_MODE_SECRET",
  ];

  for (const claim of requiredClaims) {
    assert.ok(guide.includes(claim), `self-hosting guide must pin: ${claim}`);
  }

  assert.ok(
    guide.indexOf("npm ci") < guide.indexOf("npx prisma migrate deploy"),
    "locked dependencies must be installed before Prisma runs",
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
