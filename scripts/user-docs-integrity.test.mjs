/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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

const requiredGuides = [
  "README.md",
  "organizer.md",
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
  (name) => !["README.md", "using-agents.md", "self-hosting.md"].includes(name),
);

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
