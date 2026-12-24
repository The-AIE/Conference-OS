/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Keep partner-onboarding Clerk calls behind this adapter. Use application invitations for new
 * users and sign-in tokens for existing users rather than importing Clerk SDKs throughout product
 * code.
 */

import { createClerkClient } from "@clerk/backend";
import { onboardingRoleAfterRedeem } from "@/lib/partner-onboarding-core";

export type ClerkInvitationResult = {
  id: string;
};

export type ClerkSignInTokenResult = {
  id: string;
  /**
   * Raw Clerk ticket. Caller may place it on the one-time redeem URL.
   * Never persist, never log.
   */
  token: string;
};

export type ClerkUserLookup = {
  id: string;
  email: string;
};

export type PartnerClerkInvitations = {
  findUserByEmail(email: string): Promise<ClerkUserLookup | null>;
  createInvitation(input: {
    email: string;
    expiresInDays: number;
    redirectUrl: string;
    publicMetadata: Record<string, string>;
  }): Promise<ClerkInvitationResult>;
  revokeInvitation(invitationId: string): Promise<void>;
  createSignInToken(input: {
    userId: string;
    expiresInSeconds: number;
  }): Promise<ClerkSignInTokenResult>;
  revokeSignInToken(tokenId: string): Promise<void>;
  ensureSponsorRole(userId: string, binding: { inviteId: string; sponsorId: string }, extraPublicMetadata?: Record<string, string>): Promise<void>;
};

function isClerkSecretConfigured(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const key = env.CLERK_SECRET_KEY;
  return Boolean(key && !key.includes("placeholder"));
}

function client(env: NodeJS.ProcessEnv = process.env) {
  if (!isClerkSecretConfigured(env)) {
    throw new Error("Clerk is not configured");
  }
  return createClerkClient({ secretKey: env.CLERK_SECRET_KEY });
}

export function createClerkInvitations(
  env: NodeJS.ProcessEnv = process.env
): PartnerClerkInvitations {
  return {
    async findUserByEmail(email) {
      const list = await client(env).users.getUserList({
        emailAddress: [email],
        limit: 1,
      });
      const user = list.data[0];
      if (!user) return null;
      return { id: user.id, email };
    },

    async createInvitation(input) {
      const invitation = await client(env).invitations.createInvitation({
        emailAddress: input.email,
        expiresInDays: input.expiresInDays,
        notify: true,
        redirectUrl: input.redirectUrl,
        publicMetadata: input.publicMetadata,
        ignoreExisting: true,
      });
      return { id: invitation.id };
    },

    async revokeInvitation(invitationId) {
      try {
        await client(env).invitations.revokeInvitation(invitationId);
      } catch {
        // Already accepted/revoked — treat as consumed.
      }
    },

    async createSignInToken(input) {
      const token = await client(env).signInTokens.createSignInToken({
        userId: input.userId,
        expiresInSeconds: input.expiresInSeconds,
      });
      return { id: token.id, token: token.token };
    },

    async revokeSignInToken(tokenId) {
      try {
        await client(env).signInTokens.revokeSignInToken(tokenId);
      } catch {
        // Already consumed/revoked.
      }
    },

    async ensureSponsorRole(userId, binding, extraPublicMetadata) {
      const clerk = client(env);
      const user = await clerk.users.getUser(userId);
      const existing =
        user.publicMetadata && typeof user.publicMetadata === "object"
          ? (user.publicMetadata as Record<string, unknown>)
          : {};
      // #860: derive the role from the account's stored metadata only. Keep admin, sponsor and the
      // four responsibility roles; upgrade attendees and new accounts. Extra metadata never wins.
      await clerk.users.updateUser(userId, {
        publicMetadata: {
          ...existing,
          ...extraPublicMetadata,
          role: onboardingRoleAfterRedeem(existing.role),
          partnerOnboardingInviteId: binding.inviteId,
          partnerOnboardingSponsorId: binding.sponsorId,
        },
      });
    },
  };
}
