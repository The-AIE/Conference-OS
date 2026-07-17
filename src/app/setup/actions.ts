"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createClerkClient } from "@clerk/backend";
import { auth } from "@clerk/nextjs/server";

const clerk = createClerkClient({
  secretKey: process.env.CLERK_SECRET_KEY!,
});

export async function checkAdminExists(): Promise<boolean> {
  // Paginate through users to find one with role: "admin" in publicMetadata
  let offset = 0;
  const limit = 100;

  while (true) {
    const { data: users } = await clerk.users.getUserList({
      limit,
      offset,
    });

    if (users.length === 0) break;

    const adminUser = users.find(
      (u) => (u.publicMetadata as Record<string, unknown>)?.role === "admin"
    );

    if (adminUser) return true;

    if (users.length < limit) break;
    offset += limit;
  }

  return false;
}

export async function claimAdminRole(): Promise<
  { success: true } | { success: false; error: string }
> {
  const { userId } = await auth();
  if (!userId) {
    return { success: false, error: "You must be signed in." };
  }

  // Double-check that no admin exists yet
  const adminExists = await checkAdminExists();
  if (adminExists) {
    return {
      success: false,
      error: "An admin user already exists. Contact your administrator for access.",
    };
  }

  // Set the current user as admin
  await clerk.users.updateUserMetadata(userId, {
    publicMetadata: { role: "admin" },
  });

  return { success: true };
}
