/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { Metadata } from "next";
import Link from "next/link";
import {
  collectSystemStatus,
  componentStatusLabel,
  overallStatusLabel,
  type ComponentStatus,
  type OverallStatus,
  type StatusComponent,
} from "@/lib/status";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "System status — ConferenceOS",
  description:
    "Public service status for ConferenceOS: application, database, background jobs, and key integrations.",
  robots: { index: true, follow: true },
};

function overallTone(status: OverallStatus): string {
  switch (status) {
    case "operational":
      return "border-emerald-200 bg-emerald-50 text-emerald-900";
    case "degraded":
      return "border-amber-200 bg-amber-50 text-amber-950";
    case "outage":
      return "border-red-200 bg-red-50 text-red-950";
  }
}

function componentTone(status: ComponentStatus): string {
  switch (status) {
    case "operational":
      return "bg-emerald-500";
    case "degraded":
      return "bg-amber-500";
    case "outage":
      return "bg-red-500";
    case "not_configured":
      return "bg-slate-400";
  }
}

function ComponentRow({ component }: { component: StatusComponent }) {
  return (
    <li className="flex flex-col gap-1 border-b border-slate-100 py-4 last:border-b-0 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span
            className={`inline-block size-2.5 shrink-0 rounded-full ${componentTone(component.status)}`}
            aria-hidden="true"
          />
          <h2 className="text-sm font-semibold text-slate-900">
            {component.name}
          </h2>
        </div>
        <p className="mt-1 text-sm text-slate-600">{component.description}</p>
        {component.lastHeartbeatAt ? (
          <p className="mt-1 text-xs text-slate-500">
            Last heartbeat:{" "}
            <time dateTime={component.lastHeartbeatAt}>
              {new Date(component.lastHeartbeatAt).toLocaleString(undefined, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </time>
          </p>
        ) : null}
        {typeof component.latencyMs === "number" ? (
          <p className="mt-1 text-xs text-slate-500">
            Latency: {component.latencyMs} ms
          </p>
        ) : null}
      </div>
      <p className="shrink-0 text-sm font-medium text-slate-700">
        <span className="sr-only">Status: </span>
        {componentStatusLabel(component.status)}
      </p>
    </li>
  );
}

export default async function PublicStatusPage() {
  const report = await collectSystemStatus();
  const checkedLabel = new Date(report.checkedAt).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "medium",
  });

  return (
    <main
      id="main-content"
      className="mx-auto max-w-2xl px-4 py-12 sm:px-6 lg:px-8"
    >
      <div className="mb-8">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          ConferenceOS
        </p>
        <h1 className="mt-1 font-heading text-3xl font-bold tracking-tight text-slate-900">
          System status
        </h1>
        <p className="mt-2 text-sm leading-6 text-slate-600">
          Day-of check for attendees and sponsors: is the platform up? This page
          probes the app, database, background job heartbeat, and whether key
          services are configured. External uptime monitors should prefer{" "}
          <code className="rounded bg-slate-100 px-1 py-0.5 text-xs">
            /api/health
          </code>{" "}
          for cheap liveness; readiness JSON is at{" "}
          <code className="rounded bg-slate-100 px-1 py-0.5 text-xs">
            /api/status
          </code>
          .
        </p>
      </div>

      <section
        aria-labelledby="overall-status-heading"
        className={`mb-8 rounded-xl border px-5 py-4 ${overallTone(report.status)}`}
      >
        <h2 id="overall-status-heading" className="text-lg font-semibold">
          {overallStatusLabel(report.status)}
        </h2>
        <p className="mt-1 text-sm opacity-90">
          Checked{" "}
          <time dateTime={report.checkedAt}>{checkedLabel}</time>
          {report.version ? (
            <>
              {" "}
              · build <span className="font-mono text-xs">{report.version}</span>
            </>
          ) : null}
        </p>
      </section>

      <section aria-labelledby="components-heading">
        <h2
          id="components-heading"
          className="text-xs font-semibold uppercase tracking-wide text-slate-500"
        >
          Components
        </h2>
        <ul className="mt-2 rounded-xl border border-slate-200 bg-white px-5 shadow-sm">
          {report.components.map((component) => (
            <ComponentRow key={component.id} component={component} />
          ))}
        </ul>
      </section>

      <p className="mt-10 text-sm text-slate-500">
        <Link href="/events" className="text-blue-600 hover:underline">
          Browse events
        </Link>
        {" · "}
        <Link href="/api/status" className="text-blue-600 hover:underline">
          Machine-readable status
        </Link>
        {" · "}
        <Link href="/api/health" className="text-blue-600 hover:underline">
          Liveness probe
        </Link>
      </p>
    </main>
  );
}
