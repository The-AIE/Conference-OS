/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "../../db";
import { parseExpectedUpdatedAt } from "../../event-page-config-write";
import {
  addHomepageSectionByKey,
  parseHomepageOrderEntries,
  setHomepageOrderByKey,
  updateHomepageSectionConfigByKey,
} from "../../homepage-write";
import { type McpAuthContext } from "../../mcp-acl";
import { audit, reqStr } from "../_shared";

/** Best-effort ISR invalidation for HomepageSection writes (root, editor, featured event page). */
async function revalidateHomepageSections(): Promise<void> {
  try {
    const { revalidatePath } = await import("next/cache");
    revalidatePath("/");
    revalidatePath("/organizer/organization/homepage");
    const org = await prisma.organization.findFirst({ select: { featuredEvent: { select: { slug: true } } } });
    if (org?.featuredEvent?.slug) revalidatePath(`/events/${org.featuredEvent.slug}`);
  } catch {
    // ISR fallback covers it.
  }
}

export async function addHomepageSectionTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  _eventId: string | null
) {
  const { created, row } = await addHomepageSectionByKey({ key: params.key, type: params.type });
  const { key, type, orderIndex, isVisible, updatedAt } = row;
  if (created) {
    await revalidateHomepageSections();
    await audit(ctx, "MCP_ADD_HOMEPAGE_SECTION", "homepage_section", row.id, { key, type, orderIndex });
  }
  return { created, key, type, orderIndex, isVisible, updatedAt };
}

export async function setHomepageOrderTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  _eventId: string | null
) {
  const saved = await setHomepageOrderByKey(parseHomepageOrderEntries(params.sections));
  await revalidateHomepageSections();
  await audit(ctx, "MCP_SET_HOMEPAGE_ORDER", "organization", saved.organizationId, {
    keys: saved.rows.map((row) => row.key),
    hiddenKeys: saved.rows.filter((row) => !row.isVisible).map((row) => row.key),
  });
  return { sections: saved.rows };
}

export async function updateHomepageSectionConfigTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  _eventId: string | null
) {
  const key = reqStr(params, "key");
  const { config, expectedUpdatedAt } = params;
  if (config === null || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("config must be a JSON object");
  }
  if (expectedUpdatedAt != null && typeof expectedUpdatedAt !== "string") {
    throw new Error("expectedUpdatedAt must be an ISO timestamp or null.");
  }
  // Omitted or null pins the updatedAt guard to the row read in the transaction.
  const expected = expectedUpdatedAt == null ? null : parseExpectedUpdatedAt(expectedUpdatedAt);
  const row = await updateHomepageSectionConfigByKey(key, config, expected);
  await revalidateHomepageSections();
  await audit(ctx, "MCP_UPDATE_HOMEPAGE_SECTION_CONFIG", "homepage_section", row.id, {
    key: row.key,
    type: row.type,
  });
  const { key: savedKey, type, orderIndex, isVisible, updatedAt } = row;
  return { key: savedKey, type, orderIndex, isVisible, config: row.config, updatedAt };
}
