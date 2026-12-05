/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Prisma } from "@prisma/client";
import { log } from "./constants";
import type {
  PromoteResult,
  PromoteActor,
  PromoteAuditEntry,
  PromoteAuditPort,
  InstallIdentity,
  PromoteInput,
} from "./types";

// Memory and Prisma record of a promote attempt.

export function createMemoryPromoteAudit(): PromoteAuditPort & {
  entries: PromoteAuditEntry[];
} {
  const entries: PromoteAuditEntry[] = [];
  return {
    entries,
    async record(entry) {
      entries.push(entry);
    },
  };
}

async function defaultPromoteAudit(): Promise<PromoteAuditPort> {
  const { prisma } = await import("@/lib/db");
  return {
    async record(entry) {
      await prisma.auditLog.create({
        data: {
          actorType: entry.actorType,
          actorId: entry.actorId,
          action: entry.action,
          entityType: entry.entityType,
          entityId: entry.entityId,
          diff: entry.diff as Prisma.InputJsonValue,
        },
      });
    },
  };
}

async function recordPromoteAudit(
  audit: PromoteAuditPort | undefined,
  args: {
    actor: PromoteActor;
    identity: InstallIdentity | null;
    input: PromoteInput;
    result: PromoteResult;
    previousSha: string | null;
  },
): Promise<void> {
  try {
    const port = audit ?? (await defaultPromoteAudit());
    await port.record({
      actorType: args.actor.actorType,
      actorId: args.actor.actorId,
      action: args.input.confirm ? "install.promote" : "install.promote.dry_run",
      entityType: "install_pin",
      entityId: args.identity?.installKey ?? "unknown",
      diff: {
        ok: args.result.ok,
        state: args.result.state,
        reason: args.result.ok ? null : args.result.reason,
        errorMessage: args.result.ok ? null : args.result.message,
        // Recorded regardless of outcome — a failed attempt's row must still
        // be able to answer "what was requested," not just what happened.
        requestedTarget: args.input.target ?? null,
        pinBranch: args.identity?.pinBranch ?? null,
        targetSha: args.result.ok ? args.result.targetSha : null,
        previousSha: args.previousSha,
        promotionSha: args.result.ok ? args.result.promotionSha : null,
        freezeOverride: false,
        confirm: args.input.confirm,
      },
    });
  } catch (error) {
    // Audit must not mask the promote result after a pin write, but a
    // silent audit-write failure after a real production pin move must
    // still be observable somewhere.
    log.error("promote audit record failed", error, {
      actorId: args.actor.actorId,
      installKey: args.identity?.installKey ?? null,
    });
  }
}

export { recordPromoteAudit };
