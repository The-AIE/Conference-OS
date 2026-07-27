#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 *
 * Pack the organizer skills library (plugins/conference-os-admin) into a
 * standalone zip for distribution / conferenceos.io lead magnet.
 *
 * Usage: node scripts/pack-organizer-skills.mjs [out-path]
 * Default out: dist/conferenceos-organizer-skills.zip
 */
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const pluginDir = path.join(root, "plugins", "conference-os-admin");
const defaultOut = path.join(root, "dist", "conferenceos-organizer-skills.zip");
const outPath = path.resolve(process.argv[2] ?? defaultOut);

if (!existsSync(pluginDir)) {
  console.error("Missing plugin directory:", pluginDir);
  process.exit(1);
}

const stage = mkdtempSync(path.join(tmpdir(), "cos-organizer-skills-"));
const bundleRoot = path.join(stage, "conferenceos-organizer-skills");

try {
  mkdirSync(bundleRoot, { recursive: true });
  cpSync(path.join(pluginDir, "skills"), path.join(bundleRoot, "skills"), {
    recursive: true,
  });
  copyFileSync(path.join(pluginDir, "README.md"), path.join(bundleRoot, "README.md"));
  copyFileSync(path.join(pluginDir, "INSTALL.md"), path.join(bundleRoot, "INSTALL.md"));
  if (existsSync(path.join(pluginDir, ".claude-plugin", "plugin.json"))) {
    mkdirSync(path.join(bundleRoot, ".claude-plugin"), { recursive: true });
    copyFileSync(
      path.join(pluginDir, ".claude-plugin", "plugin.json"),
      path.join(bundleRoot, ".claude-plugin", "plugin.json")
    );
  }

  writeFileSync(
    path.join(bundleRoot, "LICENSE-NOTICE.txt"),
    [
      "ConferenceOS Organizer Skills Library",
      "Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.",
      "",
      "This bundle is proprietary software provided for use with ConferenceOS.",
      "It is licensed, not sold. ConferenceOS is not open source.",
      "See the ConferenceOS LICENSE, EULA, and CONTRIBUTING terms in the product",
      "repository for ownership and contribution rules.",
      "",
    ].join("\n")
  );

  const skillsRoot = path.join(bundleRoot, "skills");
  for (const name of readdirSync(skillsRoot)) {
    const dir = path.join(skillsRoot, name);
    if (!statSync(dir).isDirectory()) continue;
    const skillMd = path.join(dir, "SKILL.md");
    if (!existsSync(skillMd)) {
      throw new Error(`Missing SKILL.md in ${name}`);
    }
    const body = readFileSync(skillMd, "utf8");
    if (/issue #102|#102\b/.test(body)) {
      throw new Error(`Stale #102 reference in ${name}/SKILL.md`);
    }
  }

  mkdirSync(path.dirname(outPath), { recursive: true });
  if (existsSync(outPath)) rmSync(outPath);

  const zip = spawnSync(
    "zip",
    ["-r", "-q", outPath, "conferenceos-organizer-skills"],
    { cwd: stage, encoding: "utf8" }
  );
  if (zip.status !== 0) {
    console.error(zip.stderr || zip.stdout || "zip failed");
    process.exit(zip.status ?? 1);
  }

  console.log("Wrote", outPath);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
