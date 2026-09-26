/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CUSTOM_HEAD_SCRIPTS_VALIDATION_ERROR,
  SCRIPT_SRC_HOSTS,
  injectScriptNonces,
  sanitizeAndNonceCustomHeadScripts,
  validateCustomHeadScripts,
} from "@/lib/security-headers";

const NONCE = "abc123+/=";
const GTM_SRC = "https://www.googletagmanager.com/gtag/js?id=G-XXXX";
const GTM_TAG = `<script src="${GTM_SRC}"></script>`;
const PUBLIC_EVENT_LAYOUT = path.join(
  process.cwd(),
  "src/app/(public)/events/[eventSlug]/layout.tsx",
);
const TRACKING_ACTION = path.join(
  process.cwd(),
  "src/app/(admin)/organizer/events/[slug]/settings/actions/tracking-faq.ts",
);

describe("sanitizeAndNonceCustomHeadScripts", () => {
  it("drops an inline script body and never stamps a nonce on it", () => {
    const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(
      `<script>alert(document.cookie)</script>`,
      NONCE,
    );
    expect(safe).not.toContain("alert");
    expect(safe).not.toContain("document.cookie");
    expect(safe).not.toContain("<script");
    expect(safe).not.toContain("nonce=");
    expect(droppedCount).toBe(1);
  });

  it("drops a <script src> pointing at a host not in SCRIPT_SRC_HOSTS", () => {
    const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(
      `<script src="https://evil.example/pwn.js"></script>`,
      NONCE,
    );
    expect(safe).not.toContain("evil.example");
    expect(safe).not.toContain("pwn.js");
    expect(safe).not.toContain("<script");
    expect(droppedCount).toBe(1);
  });

  it("drops a <div onclick> whole tag rather than stripping the attribute", () => {
    const { safe } = sanitizeAndNonceCustomHeadScripts(
      `<div onclick="steal(document.cookie)">ok</div>`,
      NONCE,
    );
    expect(safe).not.toContain("onclick");
    expect(safe).not.toContain("steal");
    expect(safe).not.toContain("<div");
    expect(safe).not.toContain("ok");
  });

  it("drops a javascript: URL rather than rendering it", () => {
    const { safe } = sanitizeAndNonceCustomHeadScripts(
      `<a href="javascript:alert(document.cookie)">x</a>`,
      NONCE,
    );
    expect(safe).not.toContain("javascript:");
    expect(safe).not.toContain("alert");
    expect(safe).not.toContain("<a");
  });

  it("drops onerror= (and any on*=) by discarding the whole containing tag", () => {
    const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(
      `<script src="${GTM_SRC}" onerror="evil()"></script>`,
      NONCE,
    );
    expect(safe).not.toContain("onerror");
    expect(safe).not.toContain("evil");
    expect(safe).not.toContain(GTM_SRC);
    expect(droppedCount).toBe(1);
  });

  it("drops a script that already carries nonce= (not in the allowed attribute set)", () => {
    const html = `<script src="${GTM_SRC}" nonce="attacker-nonce"></script>`;
    const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(
      html,
      NONCE,
    );
    expect(safe).not.toContain("attacker-nonce");
    expect(safe).not.toContain("<script");
    expect(droppedCount).toBe(1);
    // Explicit: we do not stamp a second nonce onto an already-nonced tag.
    expect(safe).not.toMatch(/nonce=/);
  });

  it("keeps a legitimate googletagmanager <script src> and stamps the page nonce once", () => {
    const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(
      GTM_TAG,
      NONCE,
    );
    expect(droppedCount).toBe(0);
    expect(safe).toContain(`src="${GTM_SRC}"`);
    expect(safe).toContain(`nonce="${NONCE}"`);
    expect(safe.match(/nonce="/g)?.length).toBe(1);
    expect(safe).toMatch(/^<script src="https:\/\/www\.googletagmanager\.com\//);
  });

  it("preserves async and defer on an allowed host", () => {
    const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(
      `<script src="${GTM_SRC}" async defer></script>`,
      NONCE,
    );
    expect(droppedCount).toBe(0);
    expect(safe).toContain(" async");
    expect(safe).toContain(" defer");
    expect(safe).toContain(`nonce="${NONCE}"`);
  });

  it("keeps the legitimate tag when mixed with malicious fragments", () => {
    const html =
      `<script>alert(document.cookie)</script>` +
      GTM_TAG +
      `<div onclick="evil()"></div>` +
      `<a href="javascript:alert(1)">x</a>` +
      `<script src="https://evil.example/pwn.js"></script>`;
    const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(
      html,
      NONCE,
    );
    expect(safe).toContain(GTM_SRC);
    expect(safe).toContain(`nonce="${NONCE}"`);
    expect(safe).not.toContain("alert");
    expect(safe).not.toContain("onclick");
    expect(safe).not.toContain("javascript:");
    expect(safe).not.toContain("evil.example");
    expect(droppedCount).toBe(2);
  });

  it("does not treat a googletagmanager lookalike host as allowlisted", () => {
    const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(
      `<script src="https://www.googletagmanager.com.evil.example/x.js"></script>`,
      NONCE,
    );
    expect(safe).not.toContain("evil.example");
    expect(droppedCount).toBe(1);
  });

  it("reuses SCRIPT_SRC_HOSTS rather than a second list (stripe + clerk wildcard)", () => {
    expect(SCRIPT_SRC_HOSTS).toContain("https://www.googletagmanager.com");
    expect(SCRIPT_SRC_HOSTS).toContain("https://js.stripe.com");
    expect(SCRIPT_SRC_HOSTS).toContain("https://*.clerk.com");
    const stripe = sanitizeAndNonceCustomHeadScripts(
      `<script src="https://js.stripe.com/v3"></script>`,
      NONCE,
    );
    expect(stripe.droppedCount).toBe(0);
    expect(stripe.safe).toContain("https://js.stripe.com/v3");
    const clerkSub = sanitizeAndNonceCustomHeadScripts(
      `<script src="https://foo.clerk.com/npm/@clerk/clerk-js"></script>`,
      NONCE,
    );
    expect(clerkSub.droppedCount).toBe(0);
    expect(clerkSub.safe).toContain("https://foo.clerk.com/");
  });

  it("never activates a lookalike <script> found inside another tag's attribute value", () => {
    const html = `<div data-note="${GTM_TAG.replace(/"/g, "&quot;")}">ok</div>`;
    const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(
      html,
      NONCE,
    );
    expect(safe).toBe("");
    expect(droppedCount).toBe(0);
    expect(safe).not.toContain("nonce=");
  });

  it("never activates a lookalike <script> found inside an HTML comment", () => {
    const html = `<!-- ${GTM_TAG} -->`;
    const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(
      html,
      NONCE,
    );
    expect(safe).toBe("");
    expect(droppedCount).toBe(0);
  });

  it("never activates a <script> nested inside an inert <template> element", () => {
    const html = `<template>${GTM_TAG}</template>`;
    const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(
      html,
      NONCE,
    );
    expect(safe).toBe("");
    expect(droppedCount).toBe(0);
  });

  it.each([
    ["textarea", `<textarea>${GTM_TAG}</textarea>`],
    ["title", `<title>${GTM_TAG}</title>`],
    ["style", `<style>${GTM_TAG}</style>`],
    ["noscript", `<noscript>${GTM_TAG}</noscript>`],
    ["plaintext (rest of document, no closing tag)", `<plaintext>${GTM_TAG}`],
  ])(
    "never activates a lookalike <script> found inside inert %s content",
    (_label, html) => {
      const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(
        html,
        NONCE,
      );
      expect(safe).toBe("");
      expect(droppedCount).toBe(0);
    },
  );

  it("still keeps a real allowlisted script that follows an unrelated attribute lookalike", () => {
    const html =
      `<div data-note="${GTM_TAG.replace(/"/g, "&quot;")}"></div>` + GTM_TAG;
    const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(
      html,
      NONCE,
    );
    expect(droppedCount).toBe(0);
    expect(safe).toContain(`src="${GTM_SRC}"`);
    expect(safe.match(/nonce="/g)?.length).toBe(1);
  });

  it("does not repurpose injectScriptNonces — that helper still blindly stamps", () => {
    const inline = `<script>alert(1)</script>`;
    expect(injectScriptNonces(inline, NONCE)).toContain(`nonce="${NONCE}"`);
    expect(
      sanitizeAndNonceCustomHeadScripts(inline, NONCE).safe,
    ).not.toContain("alert");
  });
});

describe("validateCustomHeadScripts (save-path UX, not the security boundary)", () => {
  it("accepts empty/null and a lone allowlisted script", () => {
    expect(validateCustomHeadScripts(null)).toEqual({ ok: true });
    expect(validateCustomHeadScripts("")).toEqual({ ok: true });
    expect(validateCustomHeadScripts("  ")).toEqual({ ok: true });
    expect(validateCustomHeadScripts(GTM_TAG)).toEqual({ ok: true });
  });

  it("rejects inline, unknown-host, onclick, and javascript: with a clear error", () => {
    const cases = [
      `<script>alert(document.cookie)</script>`,
      `<script src="https://evil.example/x.js"></script>`,
      `<div onclick="steal()"></div>`,
      `<a href="javascript:alert(1)">x</a>`,
      `${GTM_TAG}<div>leftover</div>`,
    ];
    for (const html of cases) {
      expect(validateCustomHeadScripts(html)).toEqual({
        ok: false,
        error: CUSTOM_HEAD_SCRIPTS_VALIDATION_ERROR,
      });
    }
  });
});

describe("public event layout wiring (read, not assumed)", () => {
  const src = readFileSync(PUBLIC_EVENT_LAYOUT, "utf8");

  it("sanitizes customHeadScripts instead of blindly noncing them", () => {
    expect(src).toContain("sanitizeAndNonceCustomHeadScripts");
    expect(src).toMatch(
      /sanitizeAndNonceCustomHeadScripts\(\s*event\.customHeadScripts/,
    );
    expect(src).not.toMatch(/injectScriptNonces\(\s*event\.customHeadScripts/);
  });

  it("renders GA4 / Meta / LinkedIn from dedicated fields, not customHeadScripts", () => {
    expect(src).toContain("eventGaMeasurementId: event.gaMeasurementId");
    expect(src).toContain("eventMetaPixelId: event.metaPixelId");
    expect(src).toContain("safeLinkedinPartnerId(event.linkedinPartnerId)");
    const tags = readFileSync(
      path.join(process.cwd(), "src/lib/analytics-tags.ts"),
      "utf8",
    );
    expect(tags).toContain("safeGaMeasurementId");
    expect(tags).toContain("safeMetaPixelId");
    expect(tags).toContain("https://www.googletagmanager.com/gtag/js");
    expect(tags).toContain("https://connect.facebook.net/en_US/fbevents.js");
    expect(src).toContain(
      "https://snap.licdn.com/li.lms-analytics/insight.min.js",
    );
    expect(src).not.toMatch(
      /sanitizeAndNonceCustomHeadScripts\([^)]*gaMeasurementId/,
    );
    expect(src).not.toMatch(
      /sanitizeAndNonceCustomHeadScripts\([^)]*metaPixelId/,
    );
    expect(src).not.toMatch(
      /sanitizeAndNonceCustomHeadScripts\([^)]*linkedinPartnerId/,
    );
  });

  it("logs droppedCount via logWarn, not console.*", () => {
    expect(src).toContain("logWarn");
    expect(src).toContain("droppedCount");
    expect(src).toContain("eventSlug");
    expect(src).not.toMatch(/console\.(log|warn|error)\(/);
  });
});

describe("updateTracking save-path validation wiring", () => {
  it("rejects unsafe customHeadScripts before the prisma write", () => {
    const src = readFileSync(TRACKING_ACTION, "utf8");
    expect(src).toContain("validateCustomHeadScripts");
    const validateAt = src.indexOf("validateCustomHeadScripts");
    const writeAt = src.indexOf("prisma.event.update");
    expect(validateAt).toBeGreaterThan(0);
    expect(writeAt).toBeGreaterThan(validateAt);
    expect(src).toContain('ok: false');
  });
});
