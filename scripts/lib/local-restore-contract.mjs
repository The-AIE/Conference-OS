/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// A literal contract, not a shell recognizer. These complete reviewed blocks
// preserve the existing guarded .env loads, identity-query substitutions and
// quoted SQL as indivisible literals. They do not authorize variants of that
// syntax. Do not decode escapes, join lines/quotes or discard shell comments.
// Every new or changed statement requires explicit review of this contract.
const LOCAL_ENV_PRELUDE = [
  "unset DATABASE_URL",
  "set -a",
  ". ./.env || { set +a; exit 1; }",
  "set +a",
  "test -n \"${DATABASE_URL:-}\" || exit 1",
];

const LOCAL_LIBPQ_TARGET = [
  "LOCAL_LIBPQ_URL=\"postgresql://conference_os@127.0.0.1:55432/conference_os_local\"",
];

const RESTORE_LIBPQ_TARGET = [
  "LOCAL_RESTORE_LIBPQ_URL=\"postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test\"",
];

const LOCAL_PGPASS_CHECK = [
  "test -r \"$PGPASSFILE\" || exit 1",
];

export const LOCAL_RESTORE_BLOCKS = [
  { name: "backup", lines: [
    ...LOCAL_ENV_PRELUDE,
    ...LOCAL_LIBPQ_TARGET,
    ...RESTORE_LIBPQ_TARGET,
    ...LOCAL_PGPASS_CHECK,
    "install -d -m 700 ../conference-os-local-backup || exit 1",
    "pg_dump --format=custom --dbname=\"$LOCAL_LIBPQ_URL\" --file=../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1",
  ] },
  { name: "checkout", lines: [
    "git diff --quiet -- AGENTS.md || git stash push -- AGENTS.md || exit 1",
    "git fetch origin || exit 1",
    "git checkout --detach TARGET_COMMIT || exit 1",
    "npm ci || exit 1",
    ...LOCAL_ENV_PRELUDE,
  ] },
  { name: "upgrade", lines: [
    "DATABASE_URL=\"$DATABASE_URL\" node --input-type=module -e 'import { connectAndApplyLedgerRenames } from \"./scripts/migration-ledger-renames.mjs\"; await connectAndApplyLedgerRenames(process.env.DATABASE_URL);' || exit 1",
    "npx prisma migrate deploy || exit 1",
    "EXPECTED_COMMIT=\"$(git rev-parse HEAD)\" || exit 1",
    "SOURCE_COMMIT=\"$EXPECTED_COMMIT\" npm run dev -- --hostname 127.0.0.1",
  ] },
  { name: "source-check", lines: [
    ...LOCAL_ENV_PRELUDE,
    ...LOCAL_LIBPQ_TARGET,
    ...LOCAL_PGPASS_CHECK,
    "EXPECTED_COMMIT=\"$(git rev-parse HEAD)\" || exit 1",
    "STATUS_JSON=\"$(curl --fail --silent --show-error http://127.0.0.1:3111/api/status)\" || exit 1",
    "printf '%s\\n' \"$STATUS_JSON\" | jq -e --arg expected \"$EXPECTED_COMMIT\" '.commitSha == $expected' || exit 1",
    "test \"$(psql --dbname=\"$LOCAL_LIBPQ_URL\" --tuples-only --no-align --command=\"SELECT \\\"firstName\\\" || ' ' || \\\"lastName\\\" FROM \\\"Registration\\\" WHERE \\\"firstName\\\" = 'Ada' AND \\\"lastName\\\" = 'Attendee' LIMIT 1;\")\" = 'Ada Attendee' || exit 1",
  ] },
  { name: "restore", lines: [
    ...LOCAL_ENV_PRELUDE,
    ...LOCAL_LIBPQ_TARGET,
    ...RESTORE_LIBPQ_TARGET,
    ...LOCAL_PGPASS_CHECK,
    "if test \"$(psql --dbname=\"$LOCAL_LIBPQ_URL\" --tuples-only --no-align --command=\"SELECT 1 FROM pg_database WHERE datname = 'conference_os_restore_test';\")\" = 1; then echo \"Restore database already exists; inspect it or run the recovery block before retrying.\" >&2; exit 1; fi",
    "createdb --maintenance-db=\"$LOCAL_LIBPQ_URL\" conference_os_restore_test || exit 1",
    "LOCAL_RESTORE_URL=\"${DATABASE_URL%conference_os_local}conference_os_restore_test\"",
    "test \"$(psql --dbname=\"$LOCAL_RESTORE_LIBPQ_URL\" --tuples-only --no-align --command='SELECT current_database();')\" = 'conference_os_restore_test' || exit 1",
    "pg_restore --exit-on-error --no-owner --no-privileges --dbname=\"$LOCAL_RESTORE_LIBPQ_URL\" ../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1",
    "SOURCE_COMMIT=\"$EXPECTED_COMMIT\" DATABASE_URL=\"$LOCAL_RESTORE_URL\" npx next dev -p 3112 --hostname 127.0.0.1",
  ] },
  { name: "restored-server-check", lines: [
    ...LOCAL_ENV_PRELUDE,
    ...RESTORE_LIBPQ_TARGET,
    ...LOCAL_PGPASS_CHECK,
    "EXPECTED_COMMIT=\"$(git rev-parse HEAD)\" || exit 1",
    "STATUS_JSON=\"$(curl --fail --silent --show-error http://127.0.0.1:3112/api/status)\" || exit 1",
    "printf '%s\\n' \"$STATUS_JSON\" | jq -e --arg expected \"$EXPECTED_COMMIT\" '.commitSha == $expected' || exit 1",
    "test \"$(psql --dbname=\"$LOCAL_RESTORE_LIBPQ_URL\" --tuples-only --no-align --command=\"SELECT \\\"firstName\\\" || ' ' || \\\"lastName\\\" FROM \\\"Registration\\\" WHERE \\\"firstName\\\" = 'Ada' AND \\\"lastName\\\" = 'Attendee' LIMIT 1;\")\" = 'Ada Attendee' || exit 1",
  ] },
  { name: "recovery", lines: [
    "node --input-type=module -e 'import { connect } from \"node:net\"; const socket = connect(3112, \"127.0.0.1\").once(\"connect\", () => process.exit(1)).once(\"error\", () => process.exit(0)); socket.setTimeout(2000, () => process.exit(1));' || exit 1",
    ...LOCAL_ENV_PRELUDE,
    ...LOCAL_LIBPQ_TARGET,
    ...LOCAL_PGPASS_CHECK,
    "test \"$(psql --dbname=\"$LOCAL_LIBPQ_URL\" --tuples-only --no-align --command='SELECT current_database();')\" = 'conference_os_local' || exit 1",
    "dropdb --maintenance-db=\"$LOCAL_LIBPQ_URL\" conference_os_restore_test || exit 1",
  ] },
];

// Published inline literals only. No executable-text pattern is authorized.
const LOCAL_RESTORE_INLINE = new Set([
  "AGENTS.md", "npm run seed", "npm run bootstrap", ".env", "/api/status",
  "SOURCE_COMMIT", "3112", "*", "conference_os_local",
]);

/** Consume the same parsed fences as the production Markdown integrity gate. */
export function checkLocalRestoreContract(markdown) {
  const fail = (reason, line = 1) => ({ line, detail: `local restore command contract: ${reason}` });
  if (markdown.containerLimitLine) return fail("Markdown container limit exceeded", markdown.containerLimitLine);
  const headings = markdown.masked.split(/\r?\n/);
  const starts = headings.flatMap((line, index) => /^##[ \t]+Upgrade and restore a local install(?:[ \t]+#+)?[ \t]*$/.test(line) ? [index] : []);
  const ends = headings.flatMap((line, index) => /^##[ \t]+3\. Upgrade a self-hosted install(?:[ \t]+#+)?[ \t]*$/.test(line) ? [index] : []);
  const start = starts[0] ?? -1, end = ends[0] ?? -1;
  if (starts.length !== 1 || ends.length !== 1 || end <= start)
    return fail("expected one bounded local procedure", Math.max(1, start + 1));
  const fences = markdown.fences.filter(({ line }) => line > start + 1 && line < end + 1);
  const codeLine = markdown.states.findIndex(({ code }, index) => index >= start && index < end && code);
  if (markdown.unclosedFence || codeLine >= 0)
    return fail("unclosed fence or unapproved indented code", markdown.unclosedFence || codeLine + 1);

  const { tags, codeSpans } = markdown.anchorAnalysis;
  const inside = (index) => index >= markdown.records[start].start && index < markdown.records[end].start;
  const sourceLine = (index) => markdown.records.findIndex(({ end }) => index < end) + 1;
  // These containers preformat whole blocks; plaintext even ignores its closing
  // tag in HTML. Reject their openers rather than authorizing a literal interior.
  const pre = tags.find(({ text, index }) => inside(index) && /^<(?:pre|listing|plaintext)(?=[\s/>])/i.test(text));
  if (pre) return fail(`unapproved raw HTML ${/^<([a-z]+)/i.exec(pre.text)[1].toLowerCase()} block`, sourceLine(pre.index));

  const span = codeSpans.find(({ index, text }) => inside(index) && !LOCAL_RESTORE_INLINE.has(text));
  if (span) return fail("unapproved inline code", sourceLine(span.index));
  const source = markdown.lines.join("\n");
  for (const [position, tag] of tags.entries()) {
    if (!inside(tag.index)) continue;
    const name = /^<(code|kbd|samp|tt|textarea|xmp)(?=[\s/>])/i.exec(tag.text)?.[1];
    if (!name) continue;
    const close = tags[position + 1];
    if (!close || !inside(close.index) || !new RegExp(`^<\\/${name}\\s*>$`, "i").test(close.text) ||
      !LOCAL_RESTORE_INLINE.has(source.slice(tag.index + tag.text.length, close.index)))
      return fail("unapproved inline code", sourceLine(tag.index));
  }

  // Compare the entire ordered inventory once. Exact bodies bind target,
  // identity/port checks and cleanup without interpreting any shell syntax.
  for (let index = 0; index < Math.max(fences.length, LOCAL_RESTORE_BLOCKS.length); index += 1) {
    const fence = fences[index], approved = LOCAL_RESTORE_BLOCKS[index];
    if (!fence || !approved || !fence.closed || fence.info !== "bash" || fence.lines.join("\n") !== approved.lines.join("\n"))
      return fail("unapproved shell fence: syntax, executable spelling or target changed", fence?.line ?? end + 1);
  }
  return null;
}
