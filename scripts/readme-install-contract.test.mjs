/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");

test("README local bootstrap supplies its complete fictional safety inventory", () => {
  const block = readme.match(/create a private `.env`[\s\S]*?```dotenv\n([\s\S]*?)\n```/)?.[1];
  assert.ok(block, "local .env example is present");
  const entries = Object.fromEntries(block.split("\n").map((line) => line.split(/=(.*)/s).slice(0, 2)));
  assert.deepEqual(Object.keys(entries), [
    "DATABASE_URL", "NEXT_PUBLIC_APP_URL", "CONFERENCEOS_DATABASE_IDENTIFIERS",
  ]);
  const inventory = JSON.parse(entries.CONFERENCEOS_DATABASE_IDENTIFIERS.slice(1, -1));
  const fixture = JSON.parse(readFileSync(new URL("../config/database-identifiers.example.json", import.meta.url)));
  assert.deepEqual(inventory, fixture);
});

test("README product links use the recorded public demo host", () => {
  assert.equal(readme.match(/https:\/\/dev\.conferenceos\.io/g)?.length, 5);
  assert.doesNotMatch(readme, /https:\/\/demo\.conferenceos\.io/);
});
