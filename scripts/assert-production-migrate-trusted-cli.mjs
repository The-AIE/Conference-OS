/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1375 trusted-script gate for production-migrate.yml (#1505): fails
 * closed unless the default-branch apply-production-migrations.mjs exports
 * the CLI functions #1375 introduced. A pre-#1375 script ignores argv and
 * would enter main() / apply, so this must run before anything else in the
 * workflow. Previously inlined as `node --input-type=module -e '...'`; the
 * JS template literals inside that single-quoted bash string tripped
 * shellcheck's SC2016 ("expressions don't expand in single quotes") even
 * though the quoting was correct. A committed .mjs file has no bash
 * string to misparse.
 */

const REQUIRED_EXPORTS = [
  "dispatchTrustedCli",
  "assertPinnedMigrationsAreTrustedPrefix",
  "stagePinnedMigrationSql",
  "assertCommittedWorkflowInstallChoices",
];

const mod = await import("./apply-production-migrations.mjs");

for (const sym of REQUIRED_EXPORTS) {
  if (typeof mod[sym] !== "function") {
    console.error(
      `::error::Trusted default-branch script is missing ${sym}. The default branch must contain #1375 before this workflow can run; a pre-redesign script would ignore CLI flags and apply.`
    );
    process.exit(1);
  }
}

console.log("Trusted script exports the #1375 control-plane CLI.");
