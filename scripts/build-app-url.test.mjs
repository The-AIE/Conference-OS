/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assignNextPublicAppUrl,
  vercelSuppliesPublicAppUrl,
} from "./build-app-url.mjs";

test("production assigns https://VERCEL_PROJECT_PRODUCTION_URL and logs the source", () => {
  const env = {
    VERCEL_ENV: "production",
    VERCEL_PROJECT_PRODUCTION_URL: "conference-os.vercel.app",
    VERCEL_URL: "conference-os-abc123.vercel.app",
  };
  const lines = [];
  const result = assignNextPublicAppUrl(env, (line) => lines.push(line));
  assert.equal(result.assigned, true);
  assert.equal(result.source, "VERCEL_PROJECT_PRODUCTION_URL");
  assert.equal(env.NEXT_PUBLIC_APP_URL, "https://conference-os.vercel.app");
  assert.deepEqual(lines, [
    "[app-url] NEXT_PUBLIC_APP_URL unset; using VERCEL_PROJECT_PRODUCTION_URL",
  ]);
});

test("preview assigns https://VERCEL_PROJECT_PRODUCTION_URL and ignores VERCEL_URL", () => {
  const env = {
    VERCEL_ENV: "preview",
    VERCEL_URL: "feat-2445.vercel.app",
    VERCEL_PROJECT_PRODUCTION_URL: "conference-os.vercel.app",
  };
  const lines = [];
  const result = assignNextPublicAppUrl(env, (line) => lines.push(line));
  assert.equal(result.assigned, true);
  assert.equal(result.source, "VERCEL_PROJECT_PRODUCTION_URL");
  assert.equal(env.NEXT_PUBLIC_APP_URL, "https://conference-os.vercel.app");
  assert.deepEqual(lines, [
    "[app-url] NEXT_PUBLIC_APP_URL unset; using VERCEL_PROJECT_PRODUCTION_URL",
  ]);
});

test("preview with only VERCEL_URL does not assign and does not satisfy bootstrap", () => {
  const env = {
    VERCEL: "1",
    VERCEL_ENV: "preview",
    VERCEL_URL: "feat-2445.vercel.app",
  };
  const lines = [];
  const result = assignNextPublicAppUrl(env, (line) => lines.push(line));
  assert.equal(result.assigned, false);
  assert.equal(env.NEXT_PUBLIC_APP_URL, undefined);
  assert.deepEqual(lines, []);
  assert.deepEqual(vercelSuppliesPublicAppUrl(env), {
    satisfied: false,
    source: null,
  });
});

test("off Vercel assigns nothing and logs nothing", () => {
  for (const env of [
    {},
    { VERCEL_ENV: "development", VERCEL_URL: "localhost:3000" },
    {
      VERCEL_ENV: "development",
      VERCEL_PROJECT_PRODUCTION_URL: "conference-os.vercel.app",
    },
    { VERCEL: "1" },
    { VERCEL_URL: "feat-2445.vercel.app" },
    { VERCEL_PROJECT_PRODUCTION_URL: "conference-os.vercel.app" },
  ]) {
    const lines = [];
    const before = env.NEXT_PUBLIC_APP_URL;
    const result = assignNextPublicAppUrl(env, (line) => lines.push(line));
    assert.equal(result.assigned, false);
    assert.equal(env.NEXT_PUBLIC_APP_URL, before);
    assert.deepEqual(lines, []);
  }
});

test("an explicit NEXT_PUBLIC_APP_URL is left alone", () => {
  const env = {
    VERCEL_ENV: "production",
    VERCEL_PROJECT_PRODUCTION_URL: "conference-os.vercel.app",
    NEXT_PUBLIC_APP_URL: "https://events.example.com",
  };
  const lines = [];
  const result = assignNextPublicAppUrl(env, (line) => lines.push(line));
  assert.equal(result.assigned, false);
  assert.equal(env.NEXT_PUBLIC_APP_URL, "https://events.example.com");
  assert.deepEqual(lines, []);
});

test("whitespace NEXT_PUBLIC_APP_URL is unset and gets assigned", () => {
  const env = {
    VERCEL_ENV: "preview",
    VERCEL_URL: "feat-2445.vercel.app",
    VERCEL_PROJECT_PRODUCTION_URL: "  conference-os.vercel.app  ",
    NEXT_PUBLIC_APP_URL: "   ",
  };
  assignNextPublicAppUrl(env, () => {});
  assert.equal(env.NEXT_PUBLIC_APP_URL, "https://conference-os.vercel.app");
});

test("a missing production host does not invent an origin from VERCEL_URL", () => {
  const production = { VERCEL_ENV: "production", VERCEL_URL: "ignored.vercel.app" };
  const preview = {
    VERCEL_ENV: "preview",
    VERCEL_URL: "feat-2445.vercel.app",
  };
  const lines = [];
  assert.equal(assignNextPublicAppUrl(production, (line) => lines.push(line)).assigned, false);
  assert.equal(assignNextPublicAppUrl(preview, (line) => lines.push(line)).assigned, false);
  assert.equal(production.NEXT_PUBLIC_APP_URL, undefined);
  assert.equal(preview.NEXT_PUBLIC_APP_URL, undefined);
  assert.deepEqual(lines, []);
});

test("a host that already includes a scheme is not double-prefixed", () => {
  const env = {
    VERCEL_ENV: "preview",
    VERCEL_PROJECT_PRODUCTION_URL: "https://conference-os.vercel.app/",
  };
  assignNextPublicAppUrl(env, () => {});
  assert.equal(env.NEXT_PUBLIC_APP_URL, "https://conference-os.vercel.app");
});

test("off Vercel, a missing NEXT_PUBLIC_APP_URL does not satisfy bootstrap", () => {
  assert.deepEqual(vercelSuppliesPublicAppUrl({}), {
    satisfied: false,
    source: null,
  });
  assert.equal(
    vercelSuppliesPublicAppUrl({
      VERCEL_ENV: "preview",
      VERCEL_URL: "feat-2445.vercel.app",
    }).satisfied,
    false
  );
  assert.equal(
    vercelSuppliesPublicAppUrl({
      VERCEL: "true",
      VERCEL_ENV: "preview",
      VERCEL_URL: "feat-2445.vercel.app",
    }).satisfied,
    false
  );
});

test("VERCEL=1 with the production host satisfies bootstrap", () => {
  assert.deepEqual(
    vercelSuppliesPublicAppUrl({
      VERCEL: "1",
      VERCEL_ENV: "preview",
      VERCEL_URL: "feat-2445.vercel.app",
      VERCEL_PROJECT_PRODUCTION_URL: "conference-os.vercel.app",
    }),
    { satisfied: true, source: "VERCEL_PROJECT_PRODUCTION_URL" }
  );
  assert.deepEqual(
    vercelSuppliesPublicAppUrl({
      VERCEL: "1",
      VERCEL_ENV: "production",
      VERCEL_PROJECT_PRODUCTION_URL: "conference-os.vercel.app",
    }),
    { satisfied: true, source: "VERCEL_PROJECT_PRODUCTION_URL" }
  );
});

test("VERCEL=1 without the production host does not satisfy bootstrap", () => {
  assert.equal(
    vercelSuppliesPublicAppUrl({
      VERCEL: "1",
      VERCEL_ENV: "preview",
      VERCEL_URL: "feat-2445.vercel.app",
    }).satisfied,
    false
  );
  assert.equal(
    vercelSuppliesPublicAppUrl({
      VERCEL: "1",
      VERCEL_ENV: "production",
      VERCEL_URL: "feat-2445.vercel.app",
    }).satisfied,
    false
  );
  assert.equal(
    vercelSuppliesPublicAppUrl({
      VERCEL: "1",
      VERCEL_ENV: "development",
      VERCEL_PROJECT_PRODUCTION_URL: "conference-os.vercel.app",
    }).satisfied,
    false
  );
});
