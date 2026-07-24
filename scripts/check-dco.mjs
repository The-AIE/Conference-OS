/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const TRAILER_PATTERN = /^([A-Za-z0-9-]+):\s*(.+)$/;
const IDENTITY_PATTERN = /^(.+?)\s+<([^<>\s]+@[^<>\s]+)>$/;

// GitHub's Dependabot always commits as the numeric-id noreply address but
// signs off with a fixed support address — same bot, two consistent emails.
// Recognize this one well-known automated identity rather than requiring
// exact author/signoff email equality for it.
const KNOWN_BOT_IDENTITIES = [
  {
    authorEmailPattern: /^\d+\+dependabot\[bot\]@users\.noreply\.github\.com$/i,
    signoffEmail: "support@github.com",
  },
];

function normalizeName(value) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function normalizeEmail(value) {
  return value.trim().toLowerCase();
}

function escapeWorkflowCommand(value) {
  return String(value)
    .replace(/%/g, "%25")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A");
}

export function parseSignoffs(message) {
  const lines = message.replace(/\r\n/g, "\n").trimEnd().split("\n");
  const trailers = [];

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (line.trim() === "") {
      if (trailers.length > 0) {
        break;
      }
      continue;
    }

    const trailer = line.match(TRAILER_PATTERN);
    if (!trailer) {
      break;
    }

    trailers.unshift({ token: trailer[1], value: trailer[2].trim() });
  }

  return trailers
    .filter(({ token }) => token.toLowerCase() === "signed-off-by")
    .map(({ value }) => value.match(IDENTITY_PATTERN))
    .filter(Boolean)
    .map((match) => ({ name: match[1].trim(), email: match[2].trim() }));
}

export function validateCommitSignoff({ message, authorName, authorEmail }) {
  const signoffs = parseSignoffs(message);
  const expectedName = normalizeName(authorName);
  const expectedEmail = normalizeEmail(authorEmail);

  const acceptableEmails = new Set([expectedEmail]);
  const knownBot = KNOWN_BOT_IDENTITIES.find((bot) =>
    bot.authorEmailPattern.test(authorEmail)
  );
  if (knownBot) {
    acceptableEmails.add(normalizeEmail(knownBot.signoffEmail));
  }

  const valid = signoffs.some(
    ({ name, email }) =>
      normalizeName(name) === expectedName &&
      acceptableEmails.has(normalizeEmail(email))
  );

  return { valid, signoffs };
}

function readCommit(sha) {
  const output = execFileSync(
    "git",
    ["show", "-s", "--format=%an%x00%ae%x00%B", sha],
    { encoding: "utf8" }
  );
  const [authorName, authorEmail, ...messageParts] = output.split("\0");

  return {
    authorName,
    authorEmail,
    message: messageParts.join("\0"),
  };
}

function main() {
  const [baseSha, headSha] = process.argv.slice(2);
  if (!SHA_PATTERN.test(baseSha ?? "") || !SHA_PATTERN.test(headSha ?? "")) {
    console.error("Usage: node scripts/check-dco.mjs <base-sha> <head-sha>");
    process.exitCode = 2;
    return;
  }

  const range = `${baseSha}..${headSha}`;
  const output = execFileSync("git", ["rev-list", "--reverse", range], {
    encoding: "utf8",
  }).trim();
  const commits = output ? output.split("\n") : [];

  if (commits.length === 0) {
    console.error(`No pull-request commits found in ${range}.`);
    process.exitCode = 2;
    return;
  }

  let invalid = 0;
  for (const sha of commits) {
    const commit = readCommit(sha);
    const result = validateCommitSignoff(commit);
    if (result.valid) {
      console.log(`✓ ${sha.slice(0, 12)} signed off by ${commit.authorName}`);
      continue;
    }

    invalid += 1;
    const detail = `${sha.slice(0, 12)} by ${commit.authorName} <${commit.authorEmail}> needs a matching Signed-off-by trailer. Amend it with git commit -s.`;
    console.error(
      `::error title=DCO sign-off required::${escapeWorkflowCommand(detail)}`
    );
  }

  if (invalid > 0) {
    console.error(
      `${invalid} of ${commits.length} pull-request commit(s) failed DCO validation.`
    );
    process.exitCode = 1;
    return;
  }

  console.log(`All ${commits.length} pull-request commit(s) passed DCO validation.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
