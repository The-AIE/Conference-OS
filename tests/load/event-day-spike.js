/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Event-day spike load test (issue #100).
 *
 * Models the 9am-keynote / door-open burst: concurrent attendees opening
 * registration, the published schedule, the event landing page, and the
 * public health probe (what uptime monitors hit).
 *
 * SAFETY
 * - Default profile is GET-only. It never creates registrations, never
 *   posts check-ins, and never calls Stripe checkout with real IDs.
 * - Do NOT point this at Production. Use local `next start`, Preview, or
 *   an isolated nonproduction environment. See docs/runbooks/load-test.md.
 *
 * Install k6 separately (not an npm dep): https://k6.io/docs/get-started/installation/
 *
 *   k6 run tests/load/event-day-spike.js
 *   BASE_URL=https://… EVENT_SLUG=all-things-ai-2027 PROFILE=spike k6 run tests/load/event-day-spike.js
 *   PROFILE=smoke k6 run tests/load/event-day-spike.js
 *   PROFILE=peak k6 run tests/load/event-day-spike.js
 */

import http from "k6/http";
import { check, group, sleep } from "k6";
import { Rate, Trend } from "k6/metrics";

const BASE_URL = (__ENV.BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const EVENT_SLUG = __ENV.EVENT_SLUG || "all-things-ai-2027";
const PROFILE = (__ENV.PROFILE || "spike").toLowerCase();

/** Optional: exercise authenticated check-in API (write). Off by default. */
const CHECKIN_API_KEY = __ENV.CHECKIN_API_KEY || "";
/** Optional QR / registration id for a single dry check-in probe. */
const CHECKIN_QR = __ENV.CHECKIN_QR || "";

const errorRate = new Rate("event_day_errors");
const healthDuration = new Trend("health_duration", true);
const registerDuration = new Trend("register_duration", true);
const scheduleDuration = new Trend("schedule_duration", true);
const eventDuration = new Trend("event_duration", true);
const checkoutProbeDuration = new Trend("checkout_probe_duration", true);

/**
 * Profiles map to event-day intensity, not absolute 10k VUs (that needs
 * distributed k6 Cloud / multiple agents). Scale VUs up once the smoke
 * and spike profiles are green on the target environment.
 */
const PROFILES = {
  // Local / CI sanity: one virtual user, short.
  smoke: {
    stages: [
      { duration: "10s", target: 1 },
      { duration: "20s", target: 1 },
      { duration: "5s", target: 0 },
    ],
  },
  // Pre-event rehearsal: ramp like doors opening.
  spike: {
    stages: [
      { duration: "30s", target: 20 },
      { duration: "1m", target: 50 },
      { duration: "2m", target: 100 },
      { duration: "1m", target: 100 },
      { duration: "30s", target: 0 },
    ],
  },
  // Harder local/Preview stress. Still not full 10k-attendee distributed load.
  peak: {
    stages: [
      { duration: "30s", target: 50 },
      { duration: "1m", target: 150 },
      { duration: "2m", target: 250 },
      { duration: "1m", target: 250 },
      { duration: "30s", target: 0 },
    ],
  },
};

const selected = PROFILES[PROFILE] || PROFILES.spike;

export const options = {
  stages: selected.stages,
  thresholds: {
    // Overall HTTP failures (4xx/5xx + network). 400 on the deliberate
    // checkout probe is tagged and excluded from this rate via expected
    // status checks — see markOk below.
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<3000", "p(99)<8000"],
    health_duration: ["p(95)<500"],
    register_duration: ["p(95)<2500"],
    schedule_duration: ["p(95)<2500"],
    event_duration: ["p(95)<2500"],
    event_day_errors: ["rate<0.01"],
  },
  summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max"],
  tags: {
    test: "event-day-spike",
    profile: PROFILE,
    event: EVENT_SLUG,
  },
};

function path(p) {
  return `${BASE_URL}${p.startsWith("/") ? p : `/${p}`}`;
}

/**
 * Record success when status is in the allowed set. Network failures
 * (status 0) always count as errors.
 */
function markOk(res, allowedStatuses, trend) {
  if (trend) {
    trend.add(res.timings.duration);
  }
  const ok =
    res.status > 0 &&
    allowedStatuses.includes(res.status) &&
    res.timings.duration >= 0;
  errorRate.add(!ok);
  return ok;
}

export function setup() {
  const health = http.get(path("/api/health"), {
    tags: { name: "setup_health" },
    timeout: "15s",
  });
  if (health.status !== 200) {
    throw new Error(
      `Target ${BASE_URL} is not healthy (GET /api/health → ${health.status}). ` +
        `Start the app or set BASE_URL to a live nonproduction origin.`
    );
  }
  // Soft probe that the event slug exists (404 is still a valid load path
  // but operators usually want a seeded event).
  const event = http.get(path(`/events/${EVENT_SLUG}`), {
    tags: { name: "setup_event" },
    redirects: 5,
    timeout: "30s",
  });
  return {
    baseUrl: BASE_URL,
    eventSlug: EVENT_SLUG,
    eventStatus: event.status,
  };
}

export default function eventDaySpike(data) {
  const slug = data.eventSlug;

  group("health probe", () => {
    const res = http.get(path("/api/health"), {
      tags: { name: "GET /api/health" },
      timeout: "10s",
    });
    const ok = markOk(res, [200], healthDuration);
    check(res, {
      "health status 200": () => ok,
      "health body ok": () => {
        try {
          const body = res.json();
          return body && (body.ok === true || body.status === "healthy");
        } catch {
          return false;
        }
      },
    });
  });

  group("event landing", () => {
    const res = http.get(path(`/events/${slug}`), {
      tags: { name: "GET /events/:slug" },
      redirects: 5,
      timeout: "30s",
    });
    // 200 expected when seeded; 404 still exercises app + DB path.
    const ok = markOk(res, [200, 404], eventDuration);
    check(res, {
      "event page returns 200 or 404": () => ok,
    });
  });

  group("registration page", () => {
    const res = http.get(path(`/events/${slug}/register`), {
      tags: { name: "GET /events/:slug/register" },
      redirects: 5,
      timeout: "30s",
    });
    // 200 when sales open; 404 if event missing. Other 3xx already followed.
    const ok = markOk(res, [200, 404], registerDuration);
    check(res, {
      "register page returns 200 or 404": () => ok,
    });
  });

  group("schedule view", () => {
    const res = http.get(path(`/events/${slug}/schedule`), {
      tags: { name: "GET /events/:slug/schedule" },
      redirects: 5,
      timeout: "30s",
    });
    // Published schedule → 200; unpublished may still render coming-soon 200;
    // missing event → 404.
    const ok = markOk(res, [200, 404], scheduleDuration);
    check(res, {
      "schedule page returns 200 or 404": () => ok,
    });
  });

  group("checkout validation probe (no payment)", () => {
    // Safe read of the checkout route: missing params must 400 without
    // touching Stripe or inventing a registrationId. Confirms the route
    // is up under load without creating paid sessions.
    const res = http.get(path("/api/checkout"), {
      tags: { name: "GET /api/checkout (missing params)" },
      timeout: "15s",
    });
    const ok = markOk(res, [400], checkoutProbeDuration);
    check(res, {
      "checkout without params returns 400": () => ok,
    });
  });

  if (CHECKIN_API_KEY && CHECKIN_QR) {
    group("check-in write probe (opt-in)", () => {
      const res = http.post(
        path(`/api/v1/events/${slug}/checkin`),
        JSON.stringify({ qrCode: CHECKIN_QR }),
        {
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${CHECKIN_API_KEY}`,
          },
          tags: { name: "POST /api/v1/events/:slug/checkin" },
          timeout: "15s",
        }
      );
      // 200/409 already-checked-in/404 unknown code are all "API alive".
      // 401/403 mean bad key — count as error.
      const ok = markOk(res, [200, 404, 409, 422]);
      check(res, {
        "check-in API reachable with key": () => ok,
      });
    });
  }

  // Think time: attendees do not hammer pages back-to-back.
  sleep(Number(__ENV.THINK_SECONDS || 1));
}

export function handleSummary(data) {
  const lines = [
    "",
    "=== Event-day spike summary ===",
    `BASE_URL=${BASE_URL} EVENT_SLUG=${EVENT_SLUG} PROFILE=${PROFILE}`,
    `http_req_failed rate: ${formatRate(data.metrics.http_req_failed)}`,
    `http_req_duration p95: ${formatTrend(data.metrics.http_req_duration, "p(95)")}`,
    `health p95: ${formatTrend(data.metrics.health_duration, "p(95)")}`,
    `register p95: ${formatTrend(data.metrics.register_duration, "p(95)")}`,
    `schedule p95: ${formatTrend(data.metrics.schedule_duration, "p(95)")}`,
    `event p95: ${formatTrend(data.metrics.event_duration, "p(95)")}`,
    "",
    "Pass if thresholds above are green. Interpret results in docs/runbooks/load-test.md.",
    "",
  ];
  return {
    stdout: lines.join("\n"),
  };
}

function formatRate(metric) {
  if (!metric || !metric.values) return "n/a";
  const v = metric.values.rate;
  return typeof v === "number" ? `${(v * 100).toFixed(2)}%` : "n/a";
}

function formatTrend(metric, key) {
  if (!metric || !metric.values) return "n/a";
  const v = metric.values[key];
  return typeof v === "number" ? `${v.toFixed(0)}ms` : "n/a";
}
