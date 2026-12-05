/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CUSTOM_HEAD_SCRIPTS_VALIDATION_ERROR,
  SCRIPT_SRC_HOSTS,
  effectiveScriptSrcHosts,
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

beforeEach(() => {
  // Historical sanitizer cases use a GTM tag as the known-good script.
  // Tracker hosts are on the allowlist only while the install enables them.
  vi.stubEnv("TRACKER_VENDORS", "ga,meta,linkedin");
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("SITE_GA_MEASUREMENT_ID", "");
  vi.stubEnv("SITE_META_PIXEL_ID", "");
  vi.stubEnv("SITE_LINKEDIN_PARTNER_ID", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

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

  it("reuses the base script hosts and adds tracker hosts only when configured", () => {
    expect(SCRIPT_SRC_HOSTS).not.toContain("https://www.googletagmanager.com");
    expect(SCRIPT_SRC_HOSTS).toContain("https://js.stripe.com");
    expect(SCRIPT_SRC_HOSTS).toContain("https://*.clerk.com");
    expect(effectiveScriptSrcHosts()).toContain("https://www.googletagmanager.com");
    expect(effectiveScriptSrcHosts()).toContain("https://connect.facebook.net");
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

  it("drops a googletagmanager script when ga is not configured", () => {
    vi.stubEnv("TRACKER_VENDORS", "");
    const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(GTM_TAG, NONCE);
    expect(safe).not.toContain("googletagmanager");
    expect(safe).not.toContain("<script");
    expect(droppedCount).toBe(1);
    expect(validateCustomHeadScripts(GTM_TAG)).toEqual(REJECTED);
    const stripe = sanitizeAndNonceCustomHeadScripts(
      `<script src="https://js.stripe.com/v3"></script>`,
      NONCE,
    );
    expect(stripe.droppedCount).toBe(0);
    expect(stripe.safe).toContain("https://js.stripe.com/v3");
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

const REJECTED = {
  ok: false as const,
  error: CUSTOM_HEAD_SCRIPTS_VALIDATION_ERROR,
};

describe("parser-confusion inputs (#358)", () => {
  function expectDropped(html: string) {
    const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(
      html,
      NONCE,
    );
    return { safe, droppedCount };
  }

  it("drops and rejects a script inside an HTML comment", () => {
    const html = `<!-- ${GTM_TAG} -->`;
    const { safe, droppedCount } = expectDropped(html);
    expect(safe).toBe("");
    expect(droppedCount).toBe(0);
    expect(safe).not.toContain(GTM_SRC);
    expect(validateCustomHeadScripts(html)).toEqual(REJECTED);
  });

  it("drops and rejects </script> hidden inside an attribute value", () => {
    // Allowlisted and quoted, so a regex extractor would keep it. The parser
    // sees one <div> and no script element.
    const html =
      `<div data-x='</script><script src="${GTM_SRC}"></script>'></div>`;
    const { safe, droppedCount } = expectDropped(html);
    expect(safe).toBe("");
    expect(droppedCount).toBe(0);
    expect(safe).not.toContain(GTM_SRC);
    expect(safe).not.toContain("<script");
    expect(validateCustomHeadScripts(html)).toEqual(REJECTED);
  });

  it("drops a script tag whose own attribute contains </script>", () => {
    const html =
      `<script src="${GTM_SRC}" data-x='</script><script src="https://js.stripe.com/v3"></script>'></script>`;
    const { safe, droppedCount } = expectDropped(html);
    expect(droppedCount).toBe(1);
    expect(safe).not.toContain("js.stripe.com");
    expect(safe).not.toContain(GTM_SRC);
    expect(safe).not.toContain("<script");
    expect(validateCustomHeadScripts(html)).toEqual(REJECTED);
  });

  it("drops and rejects a tag name split by a comment", () => {
    const html = `<scr<!-- -->ipt src="${GTM_SRC}"></script>`;
    const { safe, droppedCount } = expectDropped(html);
    expect(safe).toBe("");
    expect(droppedCount).toBe(0);
    expect(safe).not.toContain(GTM_SRC);
    expect(validateCustomHeadScripts(html)).toEqual(REJECTED);
  });

  it("drops and rejects an svg script even when src is allowlisted", () => {
    const html = `<svg><script src="${GTM_SRC}"></script></svg>`;
    const { safe, droppedCount } = expectDropped(html);
    expect(safe).toBe("");
    expect(droppedCount).toBe(1);
    expect(safe).not.toContain(GTM_SRC);
    expect(validateCustomHeadScripts(html)).toEqual(REJECTED);
  });

  it("drops and rejects a script inside noscript without parsing it as an element", () => {
    const html = `<noscript><script src="${GTM_SRC}"></script></noscript>`;
    const { safe, droppedCount } = expectDropped(html);
    expect(safe).toBe("");
    expect(droppedCount).toBe(0);
    expect(safe).not.toContain(GTM_SRC);
    expect(validateCustomHeadScripts(html)).toEqual(REJECTED);
  });

  it("accepts uppercase and mixed-case tag and attribute names", () => {
    const upper = `<SCRIPT SRC="${GTM_SRC}" ASYNC DEFER></SCRIPT>`;
    const mixed = `<ScRiPt SrC='${GTM_SRC}' AsYnC></ScRiPt>`;
    const upperResult = sanitizeAndNonceCustomHeadScripts(upper, NONCE);
    expect(upperResult.droppedCount).toBe(0);
    expect(upperResult.safe).toContain(`src="${GTM_SRC}"`);
    expect(upperResult.safe).toContain(" async");
    expect(upperResult.safe).toContain(" defer");
    expect(upperResult.safe).toContain(`nonce="${NONCE}"`);
    expect(upperResult.safe).not.toContain("SCRIPT");
    expect(validateCustomHeadScripts(upper)).toEqual({ ok: true });

    const mixedResult = sanitizeAndNonceCustomHeadScripts(mixed, NONCE);
    expect(mixedResult.droppedCount).toBe(0);
    expect(mixedResult.safe).toBe(
      `<script src="${GTM_SRC}" async nonce="${NONCE}"></script>`,
    );
    expect(validateCustomHeadScripts(mixed)).toEqual({ ok: true });
  });

  it("drops and rejects duplicate src attributes", () => {
    const html = `<script src="${GTM_SRC}" src="https://evil.example/pwn.js"></script>`;
    const { safe, droppedCount } = expectDropped(html);
    expect(droppedCount).toBe(1);
    expect(safe).toBe("");
    expect(safe).not.toContain(GTM_SRC);
    expect(safe).not.toContain("evil.example");
    expect(validateCustomHeadScripts(html)).toEqual(REJECTED);
  });

  it("drops and rejects an unquoted src that parse5 would otherwise allow", () => {
    const html = `<script src=https://js.stripe.com/v3></script>`;
    const { safe, droppedCount } = expectDropped(html);
    expect(droppedCount).toBe(1);
    expect(safe).toBe("");
    expect(safe).not.toContain("js.stripe.com");
    expect(validateCustomHeadScripts(html)).toEqual(REJECTED);
  });

  it("accepts a single-quoted src and rebuilds it with double quotes", () => {
    const html = `<script src='${GTM_SRC}' defer></script>`;
    const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(
      html,
      NONCE,
    );
    expect(droppedCount).toBe(0);
    expect(safe).toBe(
      `<script src="${GTM_SRC}" defer nonce="${NONCE}"></script>`,
    );
    expect(safe).not.toContain("'");
    expect(validateCustomHeadScripts(html)).toEqual({ ok: true });
  });

  it("drops and rejects a src with a tab or newline inside the scheme", () => {
    const sources = [
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      "java\rscript:alert(1)",
    ];
    for (const src of sources) {
      const html = `<script src="${src}"></script>`;
      const { safe, droppedCount } = expectDropped(html);
      expect(droppedCount).toBe(1);
      expect(safe).toBe("");
      expect(safe).not.toContain("alert");
      expect(safe).not.toContain("<script");
      expect(validateCustomHeadScripts(html)).toEqual(REJECTED);
    }
  });

  it("drops a tab inside an otherwise allowlisted URL that the URL parser would strip", () => {
    const html = `<script src="https://js.stripe.com/v3\t"></script>`;
    const { safe, droppedCount } = expectDropped(html);
    expect(droppedCount).toBe(1);
    expect(safe).toBe("");
    expect(safe).not.toContain("js.stripe.com");
    expect(validateCustomHeadScripts(html)).toEqual(REJECTED);
  });

  it("drops and rejects entity-encoded javascript and tab schemes the raw scan misses", () => {
    const sources = [
      "javascript&#58;alert(1)",
      "java&#9;script:alert(1)",
      "java&#10;script:alert(1)",
    ];
    for (const src of sources) {
      const html = `<script src="${src}"></script>`;
      expect(html).not.toMatch(/javascript\s*:/i);
      const { safe, droppedCount } = expectDropped(html);
      expect(droppedCount).toBe(1);
      expect(safe).toBe("");
      expect(safe).not.toContain("alert");
      expect(validateCustomHeadScripts(html)).toEqual(REJECTED);
    }
  });

  it("drops and rejects a NUL byte, including one parse5 erases after a valid script", () => {
    const cases = [
      `<script src="${GTM_SRC}"></script>\u0000`,
      `\u0000`,
      `<scr\u0000ipt src="${GTM_SRC}"></script>`,
      `<script src="${GTM_SRC}">\u0000</script>`,
      `<script src="${GTM_SRC}&#0;"></script>`,
    ];
    for (const html of cases) {
      const { safe } = expectDropped(html);
      expect(safe).toBe("");
      expect(safe).not.toContain(GTM_SRC);
      expect(safe).not.toContain("<script");
      expect(validateCustomHeadScripts(html)).toEqual(REJECTED);
    }
  });

  it("keeps a whitespace-only script body and an HTML script nested in a div", () => {
    const pretty = `<script src="${GTM_SRC}" async>\n</script>`;
    const prettyResult = sanitizeAndNonceCustomHeadScripts(pretty, NONCE);
    expect(prettyResult.droppedCount).toBe(0);
    expect(prettyResult.safe).toContain(`src="${GTM_SRC}"`);
    expect(prettyResult.safe).toContain(" async");
    expect(validateCustomHeadScripts(pretty)).toEqual({ ok: true });

    const nested = `<div><script src="${GTM_SRC}"></script></div>`;
    const nestedResult = sanitizeAndNonceCustomHeadScripts(nested, NONCE);
    expect(nestedResult.droppedCount).toBe(0);
    expect(nestedResult.safe).toContain(`src="${GTM_SRC}"`);
    expect(validateCustomHeadScripts(nested)).toEqual(REJECTED);
  });

  it("decodes src character references before the URL check and re-escapes once", () => {
    const html = `<script src="https://js.stripe.com/v3&#63;a=1&amp;b=2"></script>`;
    const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(
      html,
      NONCE,
    );
    expect(droppedCount).toBe(0);
    expect(safe).toBe(
      `<script src="https://js.stripe.com/v3?a=1&amp;b=2" nonce="${NONCE}"></script>`,
    );
    expect(safe).not.toContain("&#63;");
    expect(safe).not.toContain("&amp;amp;");
    expect(validateCustomHeadScripts(html)).toEqual({ ok: true });
  });

  it("rejects a non-boolean async value", () => {
    const html = `<script src="${GTM_SRC}" async="true"></script>`;
    const { safe, droppedCount } = expectDropped(html);
    expect(droppedCount).toBe(1);
    expect(safe).toBe("");
    expect(validateCustomHeadScripts(html)).toEqual(REJECTED);
  });

  it("rejects raw markup the fragment parser drops without a node", () => {
    const rebuilt = `<script src="${GTM_SRC}" nonce="${NONCE}"></script>`;
    const bare = expectDropped("</script>");
    expect(bare.safe).toBe("");
    expect(bare.droppedCount).toBe(0);
    expect(validateCustomHeadScripts("</script>")).toEqual(REJECTED);

    const trailing = `${GTM_TAG}</script></div>`;
    const trailingResult = expectDropped(trailing);
    expect(trailingResult.safe).toBe(rebuilt);
    expect(trailingResult.safe).not.toContain("</div>");
    expect(validateCustomHeadScripts(trailing)).toEqual(REJECTED);

    for (const wrapper of ["html", "head", "body"] as const) {
      const html = `<${wrapper}>${GTM_TAG}</${wrapper}>`;
      const result = expectDropped(html);
      expect(result.safe).toBe(rebuilt);
      expect(result.safe.toLowerCase()).not.toContain(`<${wrapper}`);
      expect(validateCustomHeadScripts(html)).toEqual(REJECTED);
    }

    // Whitespace outside a script span stays allowed. This is the control
    // for the remainder scan: only non-whitespace uncovered bytes reject.
    expect(validateCustomHeadScripts(`  ${GTM_TAG}\n`)).toEqual({ ok: true });
  });

  it("emits allowlisted scripts inside a table in source order", () => {
    // Foster parenting moves the <div> before the <table> in the tree, so a
    // tree walk emits the later script first. Browsers run them in source order.
    const stripeSrc = "https://js.stripe.com/v3";
    const html =
      `<table><script src="${GTM_SRC}"></script>` +
      `<div><script src="${stripeSrc}"></script></div></table>`;
    const { safe, droppedCount } = sanitizeAndNonceCustomHeadScripts(
      html,
      NONCE,
    );
    expect(droppedCount).toBe(0);
    expect(safe).toBe(
      `<script src="${GTM_SRC}" nonce="${NONCE}"></script>\n` +
        `<script src="${stripeSrc}" nonce="${NONCE}"></script>`,
    );
  });

  it("treats a walk failure on a deeply nested fragment like a parse failure", () => {
    const html = "<div>".repeat(20000) + "</div>".repeat(20000);
    expect(sanitizeAndNonceCustomHeadScripts(html, NONCE)).toEqual({
      safe: "",
      droppedCount: 1,
    });
    expect(validateCustomHeadScripts(html)).toEqual(REJECTED);
  });

  it("rejects a stray </script> inside whitespace before a valid script", () => {
    // The old scanner left this end tag in the remainder and rejected it
    // (/<[a-z!/?]/). A text-node span must not cover it.
    const html = ` </script> ${GTM_TAG}`;
    const { safe, droppedCount } = expectDropped(html);
    expect(droppedCount).toBe(0);
    expect(safe).toBe(`<script src="${GTM_SRC}" nonce="${NONCE}"></script>`);
    expect(validateCustomHeadScripts(html)).toEqual(REJECTED);
    expect(validateCustomHeadScripts(`  ${GTM_TAG}\n`)).toEqual({ ok: true });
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
    const analytics = readFileSync(
      path.join(process.cwd(), "src/components/analytics/site-analytics.tsx"),
      "utf8",
    );
    expect(analytics).toContain("event.gaMeasurementId");
    expect(analytics).toContain("event.metaPixelId");
    expect(analytics).toContain("event.linkedinPartnerId");
    expect(src).toContain("publicAnalyticsInputForEvent(event)");
    expect(src).toContain("ConsentGatedMarkup");
    const tags = readFileSync(
      path.join(process.cwd(), "src/lib/analytics-tags.ts"),
      "utf8",
    );
    expect(tags).toContain("safeGaMeasurementId");
    expect(tags).toContain("safeMetaPixelId");
    expect(tags).toContain("safeLinkedinPartnerId");
    expect(tags).toContain("https://www.googletagmanager.com/gtag/js");
    expect(tags).toContain("https://connect.facebook.net/en_US/fbevents.js");
    expect(tags).toContain(
      "https://snap.licdn.com/li.lms-analytics/insight.min.js",
    );
    expect(src).not.toContain("snap.licdn.com");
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
