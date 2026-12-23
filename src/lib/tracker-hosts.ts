/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// Relative on purpose. next.config.ts transpiles this module with SWC path
// mapping, and an `@/` import from src/lib is rewritten to a missing
// `./src/lib/...` path. Vitest and `tsc` accept `@/`; `next build` does not.
import {
  safeGaMeasurementId,
  safeLinkedinPartnerId,
  safeMetaPixelId,
} from "./analytics-ids";

/**
 * Which tracker vendors this install has turned on.
 *
 * A vendor is on when TRACKER_VENDORS lists it, or when the matching site id
 * is present and well-formed. Unknown tokens are ignored. A missing or
 * non-string TRACKER_VENDORS enables nothing from that list (fail closed):
 * it never means "all vendors".
 *
 * Known limits:
 * - CSP is built at the edge from this env, not from per-event rows. An
 *   event-level id is rendered only when its vendor is enabled here, so the
 *   host is on the allowlist. Saving an id in event settings does not by
 *   itself turn the vendor on.
 * - One LinkedIn partner id is emitted, and only on event pages: the event
 *   id, or SITE_LINKEDIN_PARTNER_ID when the event id is empty. The homepage
 *   does not load that tag.
 * - Organizer custom-head scripts whose host is a tracker host are held
 *   until consent. Any other custom-head host still loads immediately.
 *   A script we cannot classify is omitted, not treated as immediate.
 */

export const TRACKER_VENDORS = ["ga", "meta", "linkedin"] as const;
export type TrackerVendor = (typeof TRACKER_VENDORS)[number];

function asString(value: string | undefined): string | null {
  return typeof value === "string" ? value : null;
}

export function configuredTrackerVendors(
  env: NodeJS.ProcessEnv = process.env,
): Set<TrackerVendor> {
  const vendors = new Set<TrackerVendor>();
  const raw = env.TRACKER_VENDORS;
  if (typeof raw === "string") {
    for (const part of raw.split(",")) {
      const token = part.trim().toLowerCase();
      if (token === "ga" || token === "meta" || token === "linkedin") {
        vendors.add(token);
      }
    }
  }
  if (safeGaMeasurementId(asString(env.SITE_GA_MEASUREMENT_ID))) vendors.add("ga");
  if (safeMetaPixelId(asString(env.SITE_META_PIXEL_ID))) vendors.add("meta");
  if (safeLinkedinPartnerId(asString(env.SITE_LINKEDIN_PARTNER_ID))) {
    vendors.add("linkedin");
  }
  return vendors;
}

/**
 * Meta and LinkedIn are advertising pixels. They are built only when
 * VERCEL_ENV is unset (local, tests, self-hosted) or "production".
 * Any other value, including "preview", leaves them out. GA is not
 * affected: it is still consent-gated by the snippet renderer.
 */
export function marketingTrackersLive(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const vercel = env.VERCEL_ENV;
  if (typeof vercel !== "string" || vercel.trim() === "") return true;
  return vercel === "production";
}

export type TrackerCspSources = {
  script: string[];
  img: string[];
  connect: string[];
  frame: string[];
  formAction: string[];
};

const GA_SCRIPT = [
  "https://www.googletagmanager.com",
  "https://www.google-analytics.com",
];
const GA_IMG = [
  "https://www.googletagmanager.com",
  "https://www.google-analytics.com",
  "https://*.google-analytics.com",
  "https://www.google.com",
];
const GA_CONNECT = [
  "https://www.google-analytics.com",
  "https://analytics.google.com",
  "https://www.googletagmanager.com",
  "https://region1.google-analytics.com",
  "https://*.google-analytics.com",
  "https://*.analytics.google.com",
  "https://www.google.com",
  "https://stats.g.doubleclick.net",
];

/** Hosts for the vendors this install enabled. Order matches the pre-consent CSP. */
export function trackerCspSources(
  env: NodeJS.ProcessEnv = process.env,
): TrackerCspSources {
  const vendors = configuredTrackerVendors(env);
  const live = marketingTrackersLive(env);
  const meta = vendors.has("meta") && live;
  const linkedin = vendors.has("linkedin") && live;
  const script: string[] = [];
  const img: string[] = [];
  const connect: string[] = [];
  const frame: string[] = [];
  const formAction: string[] = [];

  if (vendors.has("ga")) {
    script.push(...GA_SCRIPT);
    connect.push(...GA_CONNECT);
  }
  if (meta) script.push("https://connect.facebook.net");
  if (linkedin) script.push("https://snap.licdn.com");

  // img-src historically listed the Meta pixel host before the GA hosts.
  if (meta) img.push("https://www.facebook.com");
  if (vendors.has("ga")) img.push(...GA_IMG);

  if (meta) {
    connect.push("https://*.facebook.com", "https://www.facebook.com");
    frame.push("https://www.facebook.com");
    formAction.push("https://www.facebook.com");
  }
  if (linkedin) connect.push("https://px.ads.linkedin.com");

  return { script, img, connect, frame, formAction };
}

const TRACKER_SCRIPT_HOSTS = new Set([
  "va.vercel-scripts.com",
  "www.googletagmanager.com",
  "www.google-analytics.com",
  "connect.facebook.net",
  "snap.licdn.com",
]);

/** True for the script hosts held until marketing consent. Exact host only. */
export function isTrackerScriptHost(hostname: string): boolean {
  return TRACKER_SCRIPT_HOSTS.has(hostname.toLowerCase());
}

/**
 * Split sanitizer output into scripts that may load now and scripts that
 * wait for marketing consent. A part we cannot classify is omitted.
 */
export function splitCustomHeadByConsent(html: string): {
  immediate: string;
  gated: string;
} {
  const trimmed = html.trim();
  if (!trimmed) return { immediate: "", gated: "" };
  const immediate: string[] = [];
  const gated: string[] = [];
  const parts = trimmed
    .split(/(?=<script\b)/i)
    .map((part) => part.trim())
    .filter(Boolean);
  for (const part of parts) {
    if (!/^<script\b/i.test(part)) continue;
    const srcMatch = /\ssrc="([^"]*)"/.exec(part);
    if (!srcMatch?.[1]) continue;
    let host = "";
    try {
      host = new URL(srcMatch[1]).hostname.toLowerCase();
    } catch {
      host = "";
    }
    if (!host) continue;
    if (TRACKER_SCRIPT_HOSTS.has(host)) gated.push(part);
    else immediate.push(part);
  }
  return { immediate: immediate.join("\n"), gated: gated.join("\n") };
}
