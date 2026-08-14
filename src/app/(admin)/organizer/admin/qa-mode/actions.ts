"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Server Actions for admin QA walkthrough mode (#1059).
 *
 * Cookie is UI-only (never authorization). Both actions call requireAdmin()
 * themselves so non-admins never reach cookie writes.
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  isSecureQaCookieHost,
  QA_MODE_COOKIE,
  QA_MODE_COOKIE_MAX_AGE_SEC,
  QA_MODE_COOKIE_VALUE,
} from "@/lib/qa/qa-mode";

const log = createLogger("admin-qa-mode-actions");

const ADMIN_QA_MODE_PATH = "/organizer/admin/qa-mode";

async function resolveSecure(): Promise<boolean> {
  const h = await headers();
  const hostname = (h.get("host") ?? "").split(":")[0] ?? null;
  return isSecureQaCookieHost(hostname);
}

export type ActivateQaModeResult =
  | { ok: true }
  | { ok: false; error: string };

/**
 * Activate the QA walkthrough cookie for this browser. Admin-only.
 * Audit write is best-effort (UI cookie, not an auth bypass).
 */
export async function activateQaMode(): Promise<ActivateQaModeResult> {
  const clerkUserId = await requireAdmin();

  try {
    await prisma.auditLog.create({
      data: {
        actorType: "HUMAN",
        actorId: clerkUserId,
        action: "qa_mode.activate",
        entityType: "QaMode",
        entityId: "cookie",
      },
    });
  } catch (error) {
    log.error("QA mode activation audit write failed; activating anyway.", error);
  }

  const secure = await resolveSecure();
  const store = await cookies();
  store.set({
    name: QA_MODE_COOKIE,
    value: QA_MODE_COOKIE_VALUE,
    httpOnly: false, // client panel reads document.cookie
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: QA_MODE_COOKIE_MAX_AGE_SEC,
  });

  revalidatePath(ADMIN_QA_MODE_PATH);
  return { ok: true };
}

/**
 * Clear the QA walkthrough cookie. Admin-only; never blocked on audit failure.
 */
export async function deactivateQaMode(): Promise<{ ok: true }> {
  const clerkUserId = await requireAdmin();

  try {
    await prisma.auditLog.create({
      data: {
        actorType: "HUMAN",
        actorId: clerkUserId,
        action: "qa_mode.deactivate",
        entityType: "QaMode",
        entityId: "cookie",
      },
    });
  } catch (error) {
    log.error("QA mode deactivation audit write failed; deactivating anyway.", error);
  }

  const secure = await resolveSecure();
  const store = await cookies();
  store.set({
    name: QA_MODE_COOKIE,
    value: "",
    httpOnly: false,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });

  revalidatePath(ADMIN_QA_MODE_PATH);
  return { ok: true };
}
