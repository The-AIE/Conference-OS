/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Report public readiness from the database and the hourly health heartbeat, while exposing
 * third-party integrations only as configured or not configured from environment configuration. Never
 * call vendor APIs or reveal secrets from the status endpoint.
 */


import { isResendConfigured } from "@/lib/resend";

/** DomainEvent.name written by src/inngest/functions.ts `heartbeat`. */
const HEARTBEAT_EVENT_NAME = "app.health.heartbeat";

/** Hourly cron + buffer before jobs look stale. */
export const HEARTBEAT_OK_MS = 90 * 60 * 1000;

/** After this age without a heartbeat, jobs are reported degraded. */
export const HEARTBEAT_DEGRADED_MS = 6 * 60 * 60 * 1000;

export type ComponentStatus =
  | "operational"
  | "degraded"
  | "outage"
  | "not_configured";

export type OverallStatus = "operational" | "degraded" | "outage";

export type StatusComponent = {
  id: string;
  name: string;
  status: ComponentStatus;
  /** Short human description safe for a public page. */
  description: string;
  latencyMs?: number;
  lastHeartbeatAt?: string | null;
};

export type SystemStatusReport = {
  ok: boolean;
  status: OverallStatus;
  checkedAt: string;
  /** Optional build / release identifier when present. */
  version: string | null;
  /** Format-validated full commit supplied by the deployment, or null. */
  commitSha: string | null;
  components: StatusComponent[];
};

/**
 * Env bag for config probes. Compatible with `process.env` (index signature)
 * and with plain test objects that only set a few keys.
 */
export type StatusEnv = {
  [key: string]: string | undefined;
  DATABASE_URL?: string;
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?: string;
  CLERK_SECRET_KEY?: string;
  STRIPE_SECRET_KEY?: string;
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_MESSAGING_SERVICE_SID?: string;
  TWILIO_PHONE_NUMBER?: string;
  TWILIO_FROM_NUMBER?: string;
  INNGEST_EVENT_KEY?: string;
  INNGEST_SIGNING_KEY?: string;
  VERCEL_GIT_COMMIT_SHA?: string;
  /** Self-hosted full Git SHA at runtime; used only when VERCEL_GIT_COMMIT_SHA is unset. */
  SOURCE_COMMIT?: string;
  VERCEL_GIT_COMMIT_REF?: string;
  VERCEL_PROJECT_NAME?: string;
  VERCEL_ENV?: string;
  npm_package_version?: string;
};

export type StatusDeps = {
  now?: () => Date;
  env?: StatusEnv;
  /** Defaults to `SELECT 1` via Prisma. */
  pingDatabase?: () => Promise<void>;
  /** Defaults to latest DomainEvent named app.health.heartbeat. */
  loadLatestHeartbeat?: () => Promise<{ createdAt: Date } | null>;
};

function hasNonEmpty(value: string | undefined): boolean {
  return Boolean(value?.trim());
}

export function isClerkConfigured(env: StatusEnv = process.env): boolean {
  return (
    hasNonEmpty(env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) &&
    hasNonEmpty(env.CLERK_SECRET_KEY)
  );
}

export function isStripeConfigured(env: StatusEnv = process.env): boolean {
  return (
    hasNonEmpty(env.STRIPE_SECRET_KEY) &&
    hasNonEmpty(env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY)
  );
}

export function isInngestConfigured(env: StatusEnv = process.env): boolean {
  return (
    hasNonEmpty(env.INNGEST_EVENT_KEY) && hasNonEmpty(env.INNGEST_SIGNING_KEY)
  );
}

/** Use delivery's configuration contract with the supplied environment. */
export function isResendEnvConfigured(env: StatusEnv = process.env): boolean {
  return isResendConfigured(env);
}

/** Mirrors src/lib/twilio.ts isTwilioConfigured without binding to process.env. */
export function isTwilioEnvConfigured(env: StatusEnv = process.env): boolean {
  const sid = env.TWILIO_ACCOUNT_SID?.trim() ?? "";
  const token = env.TWILIO_AUTH_TOKEN?.trim() ?? "";
  const messaging = env.TWILIO_MESSAGING_SERVICE_SID?.trim() ?? "";
  const from =
    env.TWILIO_PHONE_NUMBER?.trim() || env.TWILIO_FROM_NUMBER?.trim() || "";
  return Boolean(sid && token && (messaging || from));
}

/**
 * Accept only a full SHA-1 commit, never a ref, path, dirty marker, or free text.
 * Vercel takes precedence even when invalid/empty: do not disguise a broken
 * primary identity with a secondary one. This validates format, not provenance.
 */
function resolveStatusCommit(env: StatusEnv): string | null {
  const sha = env.VERCEL_GIT_COMMIT_SHA ?? env.SOURCE_COMMIT;
  return sha?.length === 40 && /^[0-9a-f]{40}$/i.test(sha) ? sha : null;
}

export function resolveStatusVersion(env: StatusEnv = process.env): string | null {
  const sha = resolveStatusCommit(env);
  if (sha) return sha.slice(0, 7);
  const pkg = env.npm_package_version?.trim();
  return pkg || null;
}

/**
 * Read-only snapshot of this deployment for the site-admin System page. Reuse
 * resolveStatusVersion and never compare against upstream releases. Omit the commit timestamp
 * because Vercel does not expose it as a system environment variable.
 */
export type DeploymentSnapshot = {
  /** Short version id: 7-char validated SHA, else package version if set. */
  version: string | null;
  /** Full validated SHA from VERCEL_GIT_COMMIT_SHA or SOURCE_COMMIT. */
  commitSha: string | null;
  /**
   * Deployment environment label from `VERCEL_ENV`
   * (`production` | `preview` | `development`), or `local` when unset.
   */
  environment: string;
  /** Git branch/ref when `VERCEL_GIT_COMMIT_REF` is present. */
  gitRef: string | null;
};

export function resolveDeploymentSnapshot(
  env: StatusEnv = process.env
): DeploymentSnapshot {
  const commitSha = resolveStatusCommit(env);
  const environment = env.VERCEL_ENV?.trim() || "local";
  const gitRef = env.VERCEL_GIT_COMMIT_REF?.trim() || null;
  return {
    version: resolveStatusVersion(env),
    commitSha,
    environment,
    gitRef,
  };
}

/**
 * Classify Inngest/outbox health from the last heartbeat DomainEvent.
 * Missing/stale heartbeats are degraded (not outage) so a brand-new deploy
 * or paused Inngest account does not paint the whole site as down.
 */
export function classifyHeartbeat(
  lastAt: Date | null,
  now: Date = new Date()
): Pick<StatusComponent, "status" | "description" | "lastHeartbeatAt"> {
  if (!lastAt) {
    return {
      status: "degraded",
      description:
        "No job heartbeat recorded yet. Background jobs may not be running.",
      lastHeartbeatAt: null,
    };
  }

  const ageMs = now.getTime() - lastAt.getTime();
  const lastHeartbeatAt = lastAt.toISOString();

  if (ageMs <= HEARTBEAT_OK_MS) {
    return {
      status: "operational",
      description: "Background job heartbeat is fresh.",
      lastHeartbeatAt,
    };
  }

  if (ageMs <= HEARTBEAT_DEGRADED_MS) {
    return {
      status: "degraded",
      description: "Background job heartbeat is older than expected.",
      lastHeartbeatAt,
    };
  }

  return {
    status: "degraded",
    description:
      "Background job heartbeat is stale. Scheduled jobs may be delayed.",
    lastHeartbeatAt,
  };
}

/**
 * Aggregate component statuses into a single overall signal.
 * Database outage always wins. Optional not_configured components do not
 * force degradation by themselves.
 */
export function aggregateOverallStatus(
  components: StatusComponent[]
): OverallStatus {
  const critical = components.filter((c) => c.id !== "sms");

  if (critical.some((c) => c.status === "outage")) {
    return "outage";
  }
  if (
    critical.some(
      (c) => c.status === "degraded" || c.status === "not_configured"
    )
  ) {
    // Required platforms missing config are degraded; SMS is optional.
    const requiredMissing = critical.some(
      (c) =>
        c.status === "not_configured" &&
        (c.id === "auth" ||
          c.id === "payments" ||
          c.id === "email" ||
          c.id === "database")
    );
    const anyDegraded = critical.some((c) => c.status === "degraded");
    if (requiredMissing || anyDegraded) return "degraded";
  }
  return "operational";
}

async function defaultPingDatabase(): Promise<void> {
  const { prisma } = await import("@/lib/db");
  await prisma.$queryRaw`SELECT 1`;
}

async function defaultLoadLatestHeartbeat(): Promise<{ createdAt: Date } | null> {
  const { prisma } = await import("@/lib/db");
  const row = await prisma.domainEvent.findFirst({
    where: { name: HEARTBEAT_EVENT_NAME },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  return row;
}

/**
 * Collect a full public readiness report. Safe to expose: no secrets, no
 * vendor API responses, no internal queue depths.
 */
export async function collectSystemStatus(
  deps: StatusDeps = {}
): Promise<SystemStatusReport> {
  const now = deps.now?.() ?? new Date();
  const env = deps.env ?? process.env;
  const pingDatabase = deps.pingDatabase ?? defaultPingDatabase;
  const loadLatestHeartbeat =
    deps.loadLatestHeartbeat ?? defaultLoadLatestHeartbeat;

  const components: StatusComponent[] = [];

  // App process is reachable if this function is executing.
  components.push({
    id: "app",
    name: "Application",
    status: "operational",
    description: "Web application is responding.",
  });

  // Database — live probe.
  let dbOk = false;
  try {
    const started = Date.now();
    await pingDatabase();
    const latencyMs = Date.now() - started;
    dbOk = true;
    components.push({
      id: "database",
      name: "Database",
      status: "operational",
      description: "Database accepts connections.",
      latencyMs,
    });
  } catch {
    components.push({
      id: "database",
      name: "Database",
      status: "outage",
      description: "Database is unreachable.",
    });
  }

  // Background jobs — DomainEvent heartbeat (existing model only).
  if (dbOk) {
    try {
      const latest = await loadLatestHeartbeat();
      const classified = classifyHeartbeat(latest?.createdAt ?? null, now);
      const inngestConfigured = isInngestConfigured(env);
      let description = classified.description;
      if (!inngestConfigured && classified.status !== "operational") {
        description =
          "Inngest credentials are not configured; job heartbeat is not expected.";
      }
      components.push({
        id: "jobs",
        name: "Background jobs",
        status:
          !inngestConfigured && classified.status !== "operational"
            ? "not_configured"
            : classified.status,
        description,
        lastHeartbeatAt: classified.lastHeartbeatAt,
      });
    } catch {
      components.push({
        id: "jobs",
        name: "Background jobs",
        status: "degraded",
        description: "Could not read job heartbeat history.",
        lastHeartbeatAt: null,
      });
    }
  } else {
    components.push({
      id: "jobs",
      name: "Background jobs",
      status: "degraded",
      description: "Skipped while database is down.",
      lastHeartbeatAt: null,
    });
  }

  // Key services — configuration presence only (public-safe).
  components.push({
    id: "auth",
    name: "Authentication",
    status: isClerkConfigured(env) ? "operational" : "not_configured",
    description: isClerkConfigured(env)
      ? "Clerk credentials are configured."
      : "Clerk credentials are not configured.",
  });

  components.push({
    id: "payments",
    name: "Payments",
    status: isStripeConfigured(env) ? "operational" : "not_configured",
    description: isStripeConfigured(env)
      ? "Stripe credentials are configured."
      : "Stripe credentials are not configured.",
  });

  const emailConfigured = isResendEnvConfigured(env);
  components.push({
    id: "email",
    name: "Email",
    status: emailConfigured ? "operational" : "not_configured",
    description: emailConfigured
      ? "Resend is configured for transactional email with a default sender."
      : "Resend default-sender email is not configured; explicit event/support senders require an API key and a valid sender.",
  });

  const smsConfigured = isTwilioEnvConfigured(env);
  components.push({
    id: "sms",
    name: "SMS",
    status: smsConfigured ? "operational" : "not_configured",
    description: smsConfigured
      ? "Twilio is configured for SMS."
      : "Twilio is optional and not configured.",
  });

  const status = aggregateOverallStatus(components);
  return {
    ok: status !== "outage",
    status,
    checkedAt: now.toISOString(),
    version: resolveStatusVersion(env),
    commitSha: resolveStatusCommit(env),
    components,
  };
}

/** HTTP status for /api/status — 503 only when the platform is down. */
export function httpStatusForReport(report: SystemStatusReport): number {
  return report.status === "outage" ? 503 : 200;
}

export function overallStatusLabel(status: OverallStatus): string {
  switch (status) {
    case "operational":
      return "All systems operational";
    case "degraded":
      return "Partial degradation";
    case "outage":
      return "Service disruption";
  }
}

export function componentStatusLabel(status: ComponentStatus): string {
  switch (status) {
    case "operational":
      return "Operational";
    case "degraded":
      return "Degraded";
    case "outage":
      return "Outage";
    case "not_configured":
      return "Not configured";
  }
}
