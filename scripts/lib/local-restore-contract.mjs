/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { markdownAnalysis } from '../markdown-anchor-contracts.mjs';

// A literal contract, not a shell recognizer. These complete reviewed blocks
// preserve the existing guarded .env loads, identity-query substitutions and
// quoted SQL as indivisible literals. They do not authorize variants of that
// syntax. Do not decode escapes, join lines/quotes or discard shell comments.
// Every new or changed statement requires explicit review of this contract.
const LOCAL_RESTORE_BLOCKS = [
  { name: "backup", lines: [
    "unset DATABASE_URL",
    "set -a",
    ". ./.env || { set +a; exit 1; }",
    "set +a",
    "test -n \"${DATABASE_URL:-}\" || exit 1",
    "LOCAL_LIBPQ_URL=\"postgresql://conference_os@127.0.0.1:55432/conference_os_local\"",
    "LOCAL_RESTORE_LIBPQ_URL=\"postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test\"",
    "test -r \"$PGPASSFILE\" || exit 1",
    "install -d -m 700 ../conference-os-local-backup || exit 1",
    "pg_dump --format=custom --dbname=\"$LOCAL_LIBPQ_URL\" --file=../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1",
  ] },
  { name: "checkout", lines: [
    "git diff --quiet -- AGENTS.md || git stash push -- AGENTS.md || exit 1",
    "git fetch origin || exit 1",
    "git checkout --detach TARGET_COMMIT || exit 1",
    "npm ci || exit 1",
    "unset DATABASE_URL",
    "set -a",
    ". ./.env || { set +a; exit 1; }",
    "set +a",
    "test -n \"${DATABASE_URL:-}\" || exit 1",
  ] },
  { name: "upgrade", lines: [
    "DATABASE_URL=\"$DATABASE_URL\" node --input-type=module -e 'import { connectAndApplyLedgerRenames } from \"./scripts/migration-ledger-renames.mjs\"; await connectAndApplyLedgerRenames(process.env.DATABASE_URL);' || exit 1",
    "npx prisma migrate deploy || exit 1",
    "EXPECTED_COMMIT=\"$(git rev-parse HEAD)\" || exit 1",
    "SOURCE_COMMIT=\"$EXPECTED_COMMIT\" npm run dev -- --hostname 127.0.0.1",
  ] },
  { name: "source-check", lines: [
    "unset DATABASE_URL",
    "set -a",
    ". ./.env || { set +a; exit 1; }",
    "set +a",
    "test -n \"${DATABASE_URL:-}\" || exit 1",
    "LOCAL_LIBPQ_URL=\"postgresql://conference_os@127.0.0.1:55432/conference_os_local\"",
    "test -r \"$PGPASSFILE\" || exit 1",
    "EXPECTED_COMMIT=\"$(git rev-parse HEAD)\" || exit 1",
    "STATUS_JSON=\"$(curl --fail --silent --show-error http://127.0.0.1:3111/api/status)\" || exit 1",
    "printf '%s\\n' \"$STATUS_JSON\" | jq -e --arg expected \"$EXPECTED_COMMIT\" '.commitSha == $expected' || exit 1",
    "test \"$(psql --dbname=\"$LOCAL_LIBPQ_URL\" --tuples-only --no-align --command=\"SELECT \\\"firstName\\\" || ' ' || \\\"lastName\\\" FROM \\\"Registration\\\" WHERE \\\"firstName\\\" = 'Ada' AND \\\"lastName\\\" = 'Attendee' LIMIT 1;\")\" = 'Ada Attendee' || exit 1",
  ] },
  { name: "restore", lines: [
    "unset DATABASE_URL",
    "set -a",
    ". ./.env || { set +a; exit 1; }",
    "set +a",
    "test -n \"${DATABASE_URL:-}\" || exit 1",
    "LOCAL_LIBPQ_URL=\"postgresql://conference_os@127.0.0.1:55432/conference_os_local\"",
    "LOCAL_RESTORE_LIBPQ_URL=\"postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test\"",
    "test -r \"$PGPASSFILE\" || exit 1",
    "if test \"$(psql --dbname=\"$LOCAL_LIBPQ_URL\" --tuples-only --no-align --command=\"SELECT 1 FROM pg_database WHERE datname = 'conference_os_restore_test';\")\" = 1; then echo \"Restore database already exists; inspect it or run the recovery block before retrying.\" >&2; exit 1; fi",
    "createdb --maintenance-db=\"$LOCAL_LIBPQ_URL\" conference_os_restore_test || exit 1",
    "LOCAL_RESTORE_URL=\"${DATABASE_URL%conference_os_local}conference_os_restore_test\"",
    "test \"$(psql --dbname=\"$LOCAL_RESTORE_LIBPQ_URL\" --tuples-only --no-align --command='SELECT current_database();')\" = 'conference_os_restore_test' || exit 1",
    "pg_restore --exit-on-error --no-owner --no-privileges --dbname=\"$LOCAL_RESTORE_LIBPQ_URL\" ../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1",
    "SOURCE_COMMIT=\"$EXPECTED_COMMIT\" DATABASE_URL=\"$LOCAL_RESTORE_URL\" npx next dev -p 3112 --hostname 127.0.0.1",
  ] },
  { name: "restored-server-check", lines: [
    "unset DATABASE_URL",
    "set -a",
    ". ./.env || { set +a; exit 1; }",
    "set +a",
    "test -n \"${DATABASE_URL:-}\" || exit 1",
    "LOCAL_RESTORE_LIBPQ_URL=\"postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test\"",
    "test -r \"$PGPASSFILE\" || exit 1",
    "EXPECTED_COMMIT=\"$(git rev-parse HEAD)\" || exit 1",
    "STATUS_JSON=\"$(curl --fail --silent --show-error http://127.0.0.1:3112/api/status)\" || exit 1",
    "printf '%s\\n' \"$STATUS_JSON\" | jq -e --arg expected \"$EXPECTED_COMMIT\" '.commitSha == $expected' || exit 1",
    "test \"$(psql --dbname=\"$LOCAL_RESTORE_LIBPQ_URL\" --tuples-only --no-align --command=\"SELECT \\\"firstName\\\" || ' ' || \\\"lastName\\\" FROM \\\"Registration\\\" WHERE \\\"firstName\\\" = 'Ada' AND \\\"lastName\\\" = 'Attendee' LIMIT 1;\")\" = 'Ada Attendee' || exit 1",
  ] },
  { name: "recovery", lines: [
    "node --input-type=module -e 'import { connect } from \"node:net\"; const socket = connect(3112, \"127.0.0.1\").once(\"connect\", () => process.exit(1)).once(\"error\", () => process.exit(0)); socket.setTimeout(2000, () => process.exit(1));' || exit 1",
    "unset DATABASE_URL",
    "set -a",
    ". ./.env || { set +a; exit 1; }",
    "set +a",
    "test -n \"${DATABASE_URL:-}\" || exit 1",
    "LOCAL_LIBPQ_URL=\"postgresql://conference_os@127.0.0.1:55432/conference_os_local\"",
    "test -r \"$PGPASSFILE\" || exit 1",
    "test \"$(psql --dbname=\"$LOCAL_LIBPQ_URL\" --tuples-only --no-align --command='SELECT current_database();')\" = 'conference_os_local' || exit 1",
    "dropdb --maintenance-db=\"$LOCAL_LIBPQ_URL\" conference_os_restore_test || exit 1",
  ] },
];

// Published inline literals, plus the exact harmless markup example pinned by
// the earlier literal-pre regression. No executable-text pattern is authorized.
const LOCAL_RESTORE_INLINE = new Set([
  "AGENTS.md", "npm run seed", "npm run bootstrap", ".env", "/api/status",
  "SOURCE_COMMIT", "3112", "*", "conference_os_local",
  '<PrE class="sample"><code>example</code></PrE>',
]);

/** Consume the same parsed fences as the production Markdown integrity gate. */
export function checkLocalRestoreContract(markdown) {
  const fail = (reason) => `local restore command contract: ${reason}`;
  if (markdown.containerLimitLine) return fail("Markdown container limit exceeded");
  const headings = markdown.masked.split(/\r?\n/);
  const startHeading = "## Upgrade and restore a local install";
  const endHeading = "## 3. Upgrade a self-hosted install";
  const start = headings.indexOf(startHeading), end = headings.indexOf(endHeading);
  if (start < 0 || end <= start || headings.lastIndexOf(startHeading) !== start || headings.lastIndexOf(endHeading) !== end)
    return fail("expected one bounded local procedure");
  const fences = markdown.fences.filter(({ line }) => line > start + 1 && line < end + 1);
  if (markdown.unclosedFence || markdown.states.slice(start, end).some(({ code }) => code))
    return fail("unclosed fence or unapproved indented code");

  const { tags, codeSpans } = markdownAnalysis(markdown.masked, undefined, markdown.html, markdown.records);
  if (tags.some(({ text, index }) => index >= markdown.records[start].start && index < markdown.records[end].start && /^<pre(?=[ \t\r\n/>])/i.test(text)))
    return fail("unapproved raw HTML pre block");

  const inside = (index) => index >= markdown.records[start].start && index < markdown.records[end].start;
  if (codeSpans.some(({ index, text }) => inside(index) && !LOCAL_RESTORE_INLINE.has(text)))
    return fail("unapproved inline code");
  const source = markdown.lines.join("\n");
  for (const [position, tag] of tags.entries()) {
    if (!inside(tag.index)) continue;
    const name = /^<(code|kbd|samp|tt)(?=[\s/>])/i.exec(tag.text)?.[1];
    if (!name) continue;
    const close = tags[position + 1];
    if (!close || !inside(close.index) || !new RegExp(`^<\\/${name}\\s*>$`, "i").test(close.text) ||
      !LOCAL_RESTORE_INLINE.has(source.slice(tag.index + tag.text.length, close.index)))
      return fail("unapproved inline code");
  }

  // Preflight all fences, including nested lists and unknown language tags.
  // Whole-body equality rejects uncertain syntax BEFORE any client matching:
  // escape/continuation spellings, adjacent quotes, substitutions, eval,
  // command-position expansion, sourcing and target mutations cannot be added.
  const approved = LOCAL_RESTORE_BLOCKS.map(({ lines }) => lines.join("\n"));
  for (const fence of fences) {
    if (!fence.closed || fence.info !== "bash" || !approved.includes(fence.lines.join("\n")))
      return fail("unapproved shell fence: syntax, executable spelling or target changed");
  }
  if (fences.length !== approved.length)
    return fail("expected exactly the seven reviewed shell fences");
  for (const [index, fence] of fences.entries()) {
    if (fence.lines.join("\n") !== approved[index])
      return fail(`expected ${LOCAL_RESTORE_BLOCKS[index].name} fence in procedure order`);
  }

  // Matching is safe only after the full sequence is proven literal. Pin each
  // client's complete argv and fence; the preceding identity/port checks and
  // the earlier dump are already bound by the ordered block contract above.
  for (const [client, blockIndex, command] of [
    ["pg_restore", 4, 'pg_restore --exit-on-error --no-owner --no-privileges --dbname="$LOCAL_RESTORE_LIBPQ_URL" ../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1'],
    ["dropdb", 6, 'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1'],
  ]) {
    const occurrences = fences.flatMap((fence, index) => fence.lines
      .filter((line) => line.startsWith(`${client} `)).map((line) => ({ index, line })));
    if (occurrences.length !== 1 || occurrences[0].index !== blockIndex || occurrences[0].line !== command)
      return fail(`expected exactly one approved ${client} command in its intended fence`);
  }
  return null;
}
