"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { isNextControlFlowError } from "@/lib/api-validation";
import { requireAuthorized } from "@/lib/authz";
import {
  getInstallUpdateStatus,
  promoteInstall,
  type InstallUpdateStatus,
  type PromoteResult,
} from "@/lib/install-updates";

export async function loadInstallUpdateStatus(): Promise<
  { ok: true; status: InstallUpdateStatus } | { ok: false; error: string }
> {
  try {
    await requireAuthorized("organizer:admin");
    const status = await getInstallUpdateStatus();
    return { ok: true, status };
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    const message = err instanceof Error ? err.message : "Unable to load update status.";
    return {
      ok: false,
      error:
        message.includes("Unauthorized") || message.includes("authorized")
          ? message
          : "Unable to load update status.",
    };
  }
}

export async function requestInstallUpdate(): Promise<
  | PromoteResult
  | {
      ok: false;
      state: "failed";
      reason: string;
      message: string;
      stillServingSha: string | null;
      stillServingMessage: string;
    }
> {
  try {
    const userId = await requireAuthorized("organizer:admin");
    return await promoteInstall({
      confirm: true,
      actor: { actorType: "HUMAN", actorId: userId },
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    const message = err instanceof Error ? err.message : "Update failed.";
    const reason =
      message.includes("Unauthorized") || message.includes("authorized")
        ? message
        : "Unable to start the update.";
    return {
      ok: false,
      state: "failed",
      reason,
      message: reason,
      stillServingSha: null,
      stillServingMessage:
        "The previous version is still serving. Vercel only switches this install's domain when a Production deploy is READY.",
    };
  }
}
