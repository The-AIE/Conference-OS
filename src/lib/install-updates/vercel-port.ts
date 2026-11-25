/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { StatusEnv } from "@/lib/status";
import { USER_AGENT } from "./constants";
import type {
  DeploySnapshot,
  VercelPort,
} from "./types";

// Vercel production-deployment snapshot adapter.

const VERCEL_API = "https://api.vercel.com";

function vercelStateFromRaw(raw: string | null | undefined): DeploySnapshot["state"] {
  const u = raw?.toUpperCase();
  if (
    u === "READY" ||
    u === "BUILDING" ||
    u === "ERROR" ||
    u === "QUEUED" ||
    u === "CANCELED"
  ) {
    return u;
  }
  if (!raw) return null;
  return "UNKNOWN";
}

export function createVercelPort(
  env: StatusEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): VercelPort {
  const token = env.VERCEL_TOKEN?.trim();
  if (!token) throw new Error("VERCEL_TOKEN is not configured");
  const teamId =
    env.VERCEL_ORG_ID?.trim() || env.VERCEL_TEAM_ID?.trim() || "";

  return {
    async listProductionDeployments(project) {
      const qs = new URLSearchParams({
        limit: "10",
        target: "production",
      });
      // Prefer id when Vercel injects it; otherwise look up by project name.
      const projectId = env.VERCEL_PROJECT_ID?.trim();
      if (projectId) qs.set("projectId", projectId);
      else qs.set("projectId", project);
      if (teamId) qs.set("teamId", teamId);

      const res = await fetchImpl(`${VERCEL_API}/v6/deployments?${qs.toString()}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          "User-Agent": USER_AGENT,
        },
      });
      if (!res.ok) {
        throw new Error(`Vercel deployments failed: ${res.status}`);
      }
      const body = (await res.json()) as {
        deployments?: {
          uid?: string;
          state?: string;
          readyState?: string;
          url?: string;
          created?: number;
          createdAt?: number;
          meta?: { githubCommitSha?: string };
          gitSource?: { sha?: string };
        }[];
      };
      return (body.deployments ?? []).map((d) => {
        const created = d.createdAt ?? d.created;
        return {
          uid: d.uid ?? null,
          state: vercelStateFromRaw(d.readyState ?? d.state),
          url: d.url ? `https://${d.url}` : null,
          createdAt: typeof created === "number" ? new Date(created).toISOString() : null,
          sha: d.meta?.githubCommitSha ?? d.gitSource?.sha ?? null,
        };
      });
    },
  };
}
