#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const tempDir = join(repoRoot, "tmp", "pdfs", "conferenceos-case-study");
const outputDir = join(repoRoot, "output", "pdf");
const outputPdf = join(outputDir, "conferenceos-build-case-study.pdf");
const combinedMarkdown = join(tempDir, "conferenceos-build-case-study.md");
const outputHtml = join(tempDir, "conferenceos-build-case-study.html");
const cssPath = join(repoRoot, "docs", "case-study-assets", "case-study-pdf.css");
const defaultChromePath = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const chromePath = process.env.CONFERENCEOS_PDF_CHROME_PATH
  ?? (existsSync(defaultChromePath) ? defaultChromePath : undefined);

const appendices = [
  ["A", "Repository operating rules", "AGENTS.md", "markdown"],
  ["B", "Concurrent-agent isolation", "docs/concurrent-agents.md", "markdown"],
  ["C", "Three-role pull-request workflow", "docs/runbooks/three-role-pr-workflow.md", "markdown"],
  ["D", "Testing strategy", "docs/testing-strategy.md", "markdown"],
  ["E", "Merge cadence and exact-head evidence", "docs/runbooks/merge-cadence.md", "markdown"],
  ["F", "Fleet doctrine", "docs/process/fleet-doctrine-2026-08-10.md", "markdown"],
  ["G", "Agentic code-quality research", "docs/research/agentic-code-quality.md", "markdown"],
  ["H", "Agent-quality contract", "docs/design/agent-quality-contract.md", "markdown"],
  ["I", "Backlog and Dependabot triage", "docs/runbooks/backlog-triage.md", "markdown"],
  ["J", "Raw review-outcome ledger", "docs/process/outcome-ledger.jsonl", "jsonl"],
];

function demoteHeadings(markdown) {
  return markdown.replace(/^(#{1,5})\s/gm, "#$1 ");
}

function git(...args) {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trim();
}

mkdirSync(tempDir, { recursive: true });
mkdirSync(outputDir, { recursive: true });

// Several appendix sources were removed from the open source tree. Set
// CONFERENCEOS_PDF_SOURCE_COMMIT to a commit that still has them (the commit
// recorded in the committed PDF) and they are read from git at that commit.
const sourceCommit = git("rev-parse", process.env.CONFERENCEOS_PDF_SOURCE_COMMIT ?? "HEAD");

function readAppendixSource(source) {
  const absolute = join(repoRoot, source);
  if (!process.env.CONFERENCEOS_PDF_SOURCE_COMMIT && existsSync(absolute)) {
    return readFileSync(absolute, "utf8");
  }
  try {
    return git("show", `${sourceCommit}:${source}`);
  } catch {
    throw new Error(
      `Appendix source ${source} is not in commit ${sourceCommit}. ` +
        "Set CONFERENCEOS_PDF_SOURCE_COMMIT to the source commit recorded in output/pdf/conferenceos-build-case-study.pdf.",
    );
  }
}
const generatedAt = new Date().toISOString();
const mainPath = join(repoRoot, "docs", "BUILDING-CONFERENCEOS-CASE-STUDY.md");
const sections = [
  `---\ntitle: "Building ConferenceOS"\nsubtitle: "A quantitative AI-assisted software delivery case study"\nauthor: "ConferenceOS"\ndate: "${generatedAt.slice(0, 10)}"\n---\n`,
  readFileSync(mainPath, "utf8"),
  `\n<div class="appendix-break"></div>\n\n# Evidence appendices\n\nThese appendices reproduce private-repository source documents so this PDF can be evaluated without repository access. Source commit: \`${sourceCommit}\`. Generated: ${generatedAt}.\n`,
];

for (const [letter, title, source, format] of appendices) {
  const body = readAppendixSource(source).trimEnd();
  sections.push(`\n<div class="appendix-break"></div>\n\n# Appendix ${letter}: ${title}\n\n_Source: \`${source}\` at commit \`${sourceCommit}\`._\n`);
  if (format === "jsonl") {
    const records = body
      .split("\n")
      .filter(Boolean)
      .map((line, index) => {
        const pretty = JSON.stringify(JSON.parse(line), null, 2);
        return `\n## Record ${index + 1}\n\n\`\`\`json\n${pretty}\n\`\`\`\n`;
      });
    sections.push(records.join("\n"));
  } else {
    sections.push(`\n${demoteHeadings(body)}\n`);
  }
}

const combinedSource = sections.join("\n");
const vercelInstanceHosts = combinedSource.match(
  /\b(?:https?:\/\/)?[a-z0-9.-]+\.vercel\.app(?:\/[^\s)>'"]*)?/gi,
);
if (vercelInstanceHosts?.length) {
  throw new Error(
    `Shareable case study contains environment-specific Vercel hosts: ${[
      ...new Set(vercelInstanceHosts),
    ].join(", ")}`,
  );
}
writeFileSync(combinedMarkdown, combinedSource);

execFileSync(
  "pandoc",
  [
    combinedMarkdown,
    "--from=gfm+raw_html",
    "--to=html5",
    "--standalone",
    "--embed-resources",
    "--toc",
    "--toc-depth=2",
    "--number-sections",
    `--css=${cssPath}`,
    `--resource-path=${join(repoRoot, "docs")}:${repoRoot}`,
    `--output=${outputHtml}`,
  ],
  { cwd: repoRoot, stdio: "inherit" },
);

// Repository-relative links become file:///Users/... annotations when Chromium
// prints a local HTML file. Keep their visible text, but remove the unusable
// machine-specific hrefs from the shareable PDF. Web, email, and internal
// document-fragment links remain interactive.
const renderedHtml = readFileSync(outputHtml, "utf8");
const shareableHtml = renderedHtml.replace(
  /\s+href="(?!https?:\/\/|mailto:|#)[^"]*"/gi,
  "",
);
writeFileSync(outputHtml, shareableHtml);

const browser = await chromium.launch({
  ...(chromePath ? { executablePath: chromePath } : {}),
  headless: true,
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
  await page.goto(pathToFileURL(outputHtml).href, { waitUntil: "load" });
  await page.emulateMedia({ media: "print" });
  await page.pdf({
    path: outputPdf,
    format: "Letter",
    printBackground: true,
    displayHeaderFooter: true,
    preferCSSPageSize: true,
    margin: { top: "0.72in", right: "0.64in", bottom: "0.72in", left: "0.64in" },
    headerTemplate: '<div style="width:100%;padding:0 0.64in;font:8px Arial;color:#64748b;display:flex;justify-content:space-between"><span>ConferenceOS build case study</span><span>Private-repository evidence edition</span></div>',
    footerTemplate: '<div style="width:100%;padding:0 0.64in;font:8px Arial;color:#64748b;display:flex;justify-content:space-between"><span>Source commit ' + sourceCommit.slice(0, 12) + '</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>',
  });
} finally {
  await browser.close();
}

console.log(relative(repoRoot, outputPdf));
