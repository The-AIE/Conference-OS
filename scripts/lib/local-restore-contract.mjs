/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { parse } from "dotenv";
import { MAX_SEMANTIC_INPUT_BYTES } from "./input-bounds.mjs";
import { parseMarkdown } from "./markdown-surfaces.mjs";

export const LOCAL_RESTORE_GUIDE = "docs/user/self-hosting.md";
export const LOCAL_RESTORE_REVIEWED_COPY = "scripts/fixtures/self-hosting.reviewed.md";

const REVIEW_REQUIRED = "any edit to the guide requires reviewing and updating the committed copy in the same PR";
const LOCAL_SECTION = "## Upgrade and restore a local install";
const NEXT_SECTION = "## 3. Upgrade a self-hosted install";
const SOURCE_DATABASE = "conference_os_local";
const RESTORE_DATABASE = "conference_os_restore_test";
// https://www.postgresql.org/docs/current/libpq-envars.html (PG16–18).
// PGPASSFILE is the
// explicitly selected private password file, never cleared or replaced here.
export const LIBPQ_SELECTORS = Object.freeze((
  "PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGSERVICE PGSERVICEFILE PGOPTIONS PGSSLMODE PGTARGETSESSIONATTRS PGSSLROOTCERT " +
  "PGSSLCERTMODE PGGSSDELEGATION PGSSLCERT PGSSLKEY PGSSLCRL PGSSLCRLDIR PGREQUIRESSL PGGSSENCMODE PGSSLNEGOTIATION PGCHANNELBINDING PGREQUIREAUTH PGSYSCONFDIR PGCONNECT_TIMEOUT " +
  "PGAPPNAME PGSSLCOMPRESSION PGSSLSNI PGSSLMINPROTOCOLVERSION PGSSLMAXPROTOCOLVERSION PGGSSLIB PGKRBSRVNAME PGREQUIREPEER PGCLIENTENCODING PGDATESTYLE PGTZ PGGEQO PGLOCALEDIR PGLOADBALANCEHOSTS PGOAUTHISSUER PGOAUTHCLIENTID PGOAUTHCLIENTSECRET PGOAUTHSCOPE"
).split(" "));
const LIBPQ_SELECTOR_SET = new Set(LIBPQ_SELECTORS);
export const CLEAR_LIBPQ_SELECTORS = `unset ${LIBPQ_SELECTORS.join(" ")}`;
export function assertLocalEnvironmentText(text) {
  if (Buffer.byteLength(text) > MAX_SEMANTIC_INPUT_BYTES) throw new Error("environment input exceeds 2 MiB");
  // Fail closed for inventoried selectors even when their value is empty. The
  // password file is retained by the shell and dotenv's non-overriding
  // assignment semantics.
  assertLocalEnvironment(parse(text));
}
export function assertLocalEnvironment(environment) {
  const selectors = Object.keys(environment).filter((key) => LIBPQ_SELECTOR_SET.has(key)).sort();
  if (selectors.length > 0) throw new Error(`local environment contains libpq selectors: ${selectors.join(", ")}`);
  if (environment.NODE_ENV && !["development", "production", "test"].includes(environment.NODE_ENV)) throw new Error("unsupported environment mode");
  for (const key of Object.keys(environment)) {
    if (key.startsWith("DOTENV_CONFIG_")) throw new Error("environment loader overrides are unsupported");
  }
}
export const CHECK_ENV_FILES = 'node --input-type=module -e \'import { readFileSync } from "node:fs"; import { assertLocalEnvironment, assertLocalEnvironmentText } from "./scripts/lib/local-restore-contract.mjs"; assertLocalEnvironment(process.env); for (const mode of ["", ".development", ".production", ".test"]) for (const local of ["", ".local"]) { try { assertLocalEnvironmentText(readFileSync(`.env${mode}${local}`, "utf8")); } catch (error) { if (error.code !== "ENOENT") process.exit(1); } }\' || exit 1';
export const DRIVER_URL_ASSIGNMENT = 'LOCAL_RESTORE_URL="$(node --input-type=module -e \'import { resolveLocalRestoreUrl } from "./scripts/lib/local-restore-contract.mjs"; try { process.stdout.write(resolveLocalRestoreUrl(process.env.DATABASE_URL)); } catch { process.exit(1); }\')" || exit 1';
// Validate the source with the same identity policy used to derive the restore
// URL. Discard that derived URL: ledger and migration work stays on the source.
export const CHECK_LOCAL_SOURCE = 'node --input-type=module -e \'import { resolveLocalRestoreUrl } from "./scripts/lib/local-restore-contract.mjs"; try { resolveLocalRestoreUrl(process.env.DATABASE_URL); } catch { process.exit(1); }\' || exit 1';

// This is an outline of semantic roles, not a second copy of the reviewed commands.
const COMMAND_ROLES = [
  ["unset-database-url", "export-env", "load-env", "stop-export", "clear-libpq", "environment-files", "require-database-url", "source-url", "restore-url", "require-pgpass", "backup-directory", "dump"],
  ["preserve-agents", "fetch", "checkout", "install", "unset-database-url", "export-env", "load-env", "stop-export", "clear-libpq", "environment-files", "require-database-url"],
  ["clear-libpq", "environment-files", "unset-database-url", "export-env", "load-env", "stop-export", "clear-libpq", "environment-files", "require-database-url", "local-source-binding", "ledger-preflight", "migrate", "expected-commit", "start-source"],
  ["unset-database-url", "export-env", "load-env", "stop-export", "clear-libpq", "environment-files", "require-database-url", "source-url", "require-pgpass", "expected-commit", "source-status", "status-check", "source-registration"],
  ["unset-database-url", "export-env", "load-env", "stop-export", "clear-libpq", "environment-files", "require-database-url", "source-url", "restore-url", "require-pgpass", "restore-absence", "create-restore", "driver-url", "driver-identity", "libpq-identity", "restore", "start-restore"],
  ["unset-database-url", "export-env", "load-env", "stop-export", "clear-libpq", "environment-files", "require-database-url", "restore-url", "require-pgpass", "expected-commit", "restore-status", "status-check", "restore-registration"],
  ["closed-port", "unset-database-url", "export-env", "load-env", "stop-export", "clear-libpq", "environment-files", "require-database-url", "source-url", "require-pgpass", "source-identity", "drop-restore"],
];

function semanticFailure(line, detail) {
  return { line, detail: `local restore command contract: ${detail}` };
}

function semanticLines(source) {
  if (source.includes("\r\n")) {
    const withoutCrlf = source.replaceAll("\r\n", "");
    if (withoutCrlf.includes("\r") || withoutCrlf.includes("\n")) {
      throw new Error("mixed or bare carriage-return line endings are unsupported");
    }
    return source.replaceAll("\r\n", "\n").split("\n");
  }
  if (source.includes("\r")) throw new Error("bare carriage return is unsupported");
  return source.split("\n");
}

function localSectionLines(source) {
  const lines = semanticLines(source);
  const rendered = parseMarkdown(lines.join("\n"));
  if (rendered.unclosedFence) throw new Error("local upgrade section has an unclosed code fence");
  const starts = rendered.headings.filter(({ text }) => text === LOCAL_SECTION.slice(3)).map(({ index }) => index);
  const ends = rendered.headings.filter(({ text }) => text === NEXT_SECTION.slice(3)).map(({ index }) => index);
  if (starts.length !== 1 || ends.length !== 1 || ends[0] <= starts[0]) return null;
  return {
    lines,
    start: starts[0] + 1,
    end: ends[0],
    blocks: rendered.blocks.filter(({ start }) => start > starts[0] + 1 && start <= ends[0]),
  };
}

function commandLineValue(value) {
  const trimmed = value.replace(/^[ \t]*/, "").replace(/[ \t]*$/, "");
  if (/^\s|\s$/u.test(trimmed)) {
    throw new Error("non-ASCII leading or trailing command whitespace is unsupported");
  }
  return trimmed;
}

function urlAssignment(line, variable, expectedDatabase) {
  const match = new RegExp(`^${variable}="([^"]+)"$`).exec(line);
  if (!match) return false;
  try {
    return databaseName(match[1]) === expectedDatabase;
  } catch {
    return false;
  }
}

function roleMatches(role, line) {
  const exact = {
    "unset-database-url": "unset DATABASE_URL",
    "export-env": "set -a",
    "load-env": ". ./.env || { set +a; exit 1; }",
    "stop-export": "set +a",
    "clear-libpq": CLEAR_LIBPQ_SELECTORS,
    "environment-files": CHECK_ENV_FILES,
    "driver-url": DRIVER_URL_ASSIGNMENT,
    "local-source-binding": CHECK_LOCAL_SOURCE,
    "require-database-url": 'test -n "${DATABASE_URL:-}" || exit 1',
    "require-pgpass": 'test -r "$PGPASSFILE" || exit 1',
    "backup-directory": "install -d -m 700 ../conference-os-local-backup || exit 1",
    dump: 'pg_dump --format=custom --dbname="$LOCAL_LIBPQ_URL" --file=../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1',
    "preserve-agents": "git diff --quiet -- AGENTS.md || git stash push -- AGENTS.md || exit 1",
    fetch: "git fetch origin || exit 1",
    checkout: "git checkout --detach TARGET_COMMIT || exit 1",
    install: "npm ci || exit 1",
    "ledger-preflight": 'DATABASE_URL="$DATABASE_URL" node --input-type=module -e \'import { connectAndApplyLedgerRenames } from "./scripts/migration-ledger-renames.mjs"; await connectAndApplyLedgerRenames(process.env.DATABASE_URL);\' || exit 1',
    migrate: "npx prisma migrate deploy || exit 1",
    "expected-commit": 'EXPECTED_COMMIT="$(git rev-parse HEAD)" || exit 1',
    "start-source": 'SOURCE_COMMIT="$EXPECTED_COMMIT" npm run dev -- --hostname 127.0.0.1',
    "source-status": 'STATUS_JSON="$(curl --fail --silent --show-error http://127.0.0.1:3111/api/status)" || exit 1',
    "restore-status": 'STATUS_JSON="$(curl --fail --silent --show-error http://127.0.0.1:3112/api/status)" || exit 1',
    "status-check": "printf '%s\\n' \"$STATUS_JSON\" | jq -e --arg expected \"$EXPECTED_COMMIT\" '.commitSha == $expected' || exit 1",
    "create-restore": 'createdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1',
    "libpq-identity": `test "$(psql --no-psqlrc --dbname="$LOCAL_RESTORE_LIBPQ_URL" --tuples-only --no-align --command='SELECT current_database(), current_user, host(inet_server_addr()), inet_server_port();')" = 'conference_os_restore_test|conference_os|127.0.0.1|55432' || exit 1`,
    restore: 'pg_restore --exit-on-error --no-owner --no-privileges --dbname="$LOCAL_RESTORE_LIBPQ_URL" ../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1',
    "start-restore": 'SOURCE_COMMIT="$EXPECTED_COMMIT" DATABASE_URL="$LOCAL_RESTORE_URL" npx next dev -p 3112 --hostname 127.0.0.1',
    "closed-port": 'node --input-type=module -e \'import { connect } from "node:net"; const socket = connect(3112, "127.0.0.1").once("connect", () => process.exit(1)).once("error", () => process.exit(0)); socket.setTimeout(2000, () => process.exit(1));\' || exit 1',
    "source-identity": 'test "$(psql --no-psqlrc --dbname="$LOCAL_LIBPQ_URL" --tuples-only --no-align --command=\'SELECT current_database();\')" = \'conference_os_local\' || exit 1',
    "drop-restore": 'dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1',
  };
  if (Object.hasOwn(exact, role)) return line === exact[role];
  if (role === "source-url") return urlAssignment(line, "LOCAL_LIBPQ_URL", SOURCE_DATABASE);
  if (role === "restore-url") {
    return urlAssignment(line, "LOCAL_RESTORE_LIBPQ_URL", RESTORE_DATABASE);
  }
  if (role === "restore-absence") {
    return /^if test "\$\(psql --no-psqlrc --dbname="\$LOCAL_LIBPQ_URL" --tuples-only --no-align --command="SELECT 1 FROM pg_database WHERE datname = 'conference_os_restore_test';"\)" = 1; then echo "Restore database already exists; inspect it or run the recovery block before retrying\." >&2; exit 1; fi$/.test(
      line,
    );
  }
  if (role === "driver-identity") {
    return /^DATABASE_URL="\$LOCAL_RESTORE_URL" node --input-type=module -e 'import \{ createPrismaClient \} from "\.\/scripts\/lib\/prisma-client\.mjs"; const db = createPrismaClient\(process\.env\.DATABASE_URL\); try \{ const \[target\] = await db\.\$queryRawUnsafe\("SELECT current_database\(\) AS database, current_user AS username, host\(inet_server_addr\(\)\) AS hostname, inet_server_port\(\)::text AS port"\); if \(target\?\.hostname !== "127\.0\.0\.1" \|\| target\?\.port !== "55432" \|\| target\?\.username !== "conference_os" \|\| target\?\.database !== "conference_os_restore_test"\) process\.exitCode = 1; \} finally \{ await db\.\$disconnect\(\); \}' \|\| exit 1$/.test(
      line,
    );
  }
  if (role === "source-registration" || role === "restore-registration") {
    const variable = role === "source-registration" ? "LOCAL_LIBPQ_URL" : "LOCAL_RESTORE_LIBPQ_URL";
    return line ===
      `test "$(psql --no-psqlrc --dbname="$${variable}" --tuples-only --no-align --command="SELECT \\"firstName\\" || ' ' || \\"lastName\\" FROM \\"Registration\\" WHERE \\"firstName\\" = 'Ada' AND \\"lastName\\" = 'Attendee' LIMIT 1;")" = 'Ada Attendee' || exit 1`;
  }
  return false;
}

function blockMatchesRoleOutline(block, roles) {
  return Boolean(roles) &&
    block.kind === "fenced" &&
    block.marker === "```" &&
    block.info === "bash" &&
    block.lines.length === roles.length &&
    block.lines.every((line, index) => roleMatches(roles[index], line.value));
}

function validateCodeSurfaces(blocks) {
  if (blocks.length !== COMMAND_ROLES.length) {
    const mismatchIndex = blocks.findIndex(
      (block, index) => !blockMatchesRoleOutline(block, COMMAND_ROLES[index]),
    );
    const extra = blocks[mismatchIndex === -1 ? COMMAND_ROLES.length : mismatchIndex] ?? blocks.at(-1);
    throw Object.assign(new Error("local procedure must contain exactly the documented code surfaces"), {
      line: extra?.start ?? 1,
    });
  }

  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    const block = blocks[blockIndex];
    const roles = COMMAND_ROLES[blockIndex];
    if (block.kind !== "fenced" || block.marker !== "```" || block.info !== "bash") {
      throw Object.assign(new Error("unsupported executable code surface"), { line: block.start });
    }
    if (block.lines.length !== roles.length) {
      const extra = block.lines[roles.length] ?? block.lines.at(-1);
      throw Object.assign(new Error("restore block must contain exactly the documented commands"), {
        line: extra?.line ?? block.start,
      });
    }
    for (let lineIndex = 0; lineIndex < roles.length; lineIndex += 1) {
      const actual = block.lines[lineIndex];
      const role = roles[lineIndex];
      if (!roleMatches(role, actual.value)) {
        throw Object.assign(new Error(`documented ${role} command is missing or malformed`), {
          line: actual.line,
        });
      }
    }
  }
}

function databaseName(urlValue) {
  // libpq does not apply WHATWG dot-segment or empty-fragment normalization.
  const raw = /^postgresql:\/\/([^/?#]+)(\/[^?#]*)(\?[^#]*)?(#.*)?$/.exec(urlValue);
  if (!raw || /[\s\\]/.test(urlValue) ||
      raw[1] !== "conference_os@127.0.0.1:55432" || raw[3] !== undefined || raw[4] !== undefined) {
    throw new Error("database URL must use the exact loopback PostgreSQL connection fields");
  }
  const pathname = raw[2];
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new Error("database URL path has invalid encoding");
  }
  if (decoded !== pathname || !/^\/[a-z_]+$/.test(decoded)) {
    throw new Error("database URL must use an unambiguous literal database path");
  }
  return decoded.slice(1);
}

export function resolveLocalRestoreUrl(urlValue) {
  if (typeof urlValue !== "string" || Buffer.byteLength(urlValue) > 8192) throw new Error("restore URL exceeds input bounds");
  let url;
  try {
    url = new URL(urlValue);
  } catch {
    throw new Error("restore server URL must be a valid URL");
  }
  if (
    !/^postgresql:\/\/conference_os(?::[^@/?#]*)?@127\.0\.0\.1:55432\/conference_os_local(?:\?schema=public)?$/.test(
      urlValue,
    ) ||
    url.protocol !== "postgresql:" ||
    url.username !== "conference_os" ||
    url.hostname !== "127.0.0.1" ||
    url.port !== "55432" ||
    url.pathname !== `/${SOURCE_DATABASE}` ||
    (url.search !== "" && url.search !== "?schema=public") ||
    url.hash !== ""
  ) {
    throw new Error("restore server URL must use the exact approved local driver target");
  }
  url.pathname = `/${RESTORE_DATABASE}`;
  return url.href;
}

/** Check every executable code surface in the bounded local restore procedure. */
export function checkLocalRestoreSemantics(value) {
  if (!Buffer.isBuffer(value)) {
    throw new TypeError("local restore semantic contract input must be a raw byte buffer");
  }
  if (value.length > MAX_SEMANTIC_INPUT_BYTES) {
    return semanticFailure(1, "guide exceeds the 2 MiB semantic-input limit");
  }
  let source;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(value);
  } catch {
    return semanticFailure(1, "guide is not valid UTF-8");
  }
  let section;
  try {
    section = localSectionLines(source);
  } catch (error) {
    return semanticFailure(
      1,
      `cannot safely model local command: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!section) return semanticFailure(1, "local upgrade section boundaries must be unique and ordered");

  try {
    validateCodeSurfaces(section.blocks.map((block) => ({ ...block, lines: block.lines.map((line) => ({ ...line, value: commandLineValue(line.value) })) })));
  } catch (error) {
    return semanticFailure(
      error?.line ?? section.start + 1,
      `cannot safely model local command: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return null;
}

function lineForByte(source, end) {
  let line = 1;
  for (let index = 0; index < end; index += 1) {
    if (source[index] === 0x0a) line += 1;
  }
  return line;
}

/** Compare the complete files as raw bytes. No text or Markdown normalization is permitted. */
export function compareLocalRestoreBytes(liveValue, reviewedValue) {
  if (!Buffer.isBuffer(liveValue) || !Buffer.isBuffer(reviewedValue)) {
    throw new TypeError("local restore contract inputs must be raw byte buffers");
  }
  const live = liveValue;
  const reviewed = reviewedValue;
  const sharedLength = Math.min(live.length, reviewed.length);
  let index = 0;
  while (index < sharedLength && live[index] === reviewed[index]) index += 1;
  if (index === live.length && index === reviewed.length) return null;

  const line = lineForByte(live, index);
  let reason = `raw bytes first differ at line ${line}`;
  if (index === live.length) reason = `live guide ends before the reviewed copy at line ${line}`;
  else if (index === reviewed.length) reason = `live guide has added bytes beginning at line ${line}`;
  return {
    line,
    detail: `local restore whole-guide raw-byte contract: ${reason}; ${REVIEW_REQUIRED}`,
  };
}

export function checkLocalRestoreContract(liveValue, reviewedValue) {
  return compareLocalRestoreBytes(liveValue, reviewedValue) ?? checkLocalRestoreSemantics(liveValue);
}
