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
  /** Merge-patches only the invite/sponsor binding, plus `role: "sponsor"` for attendee/new accounts. */
  ensureSponsorRole(userId: string, binding: { inviteId: string; sponsorId: string }): Promise<void>;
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

    async ensureSponsorRole(userId, binding) {
      const clerk = client(env);
      const user = await clerk.users.getUser(userId);
      const existingRole =
        user.publicMetadata && typeof user.publicMetadata === "object"
          ? (user.publicMetadata as Record<string, unknown>).role
          : undefined;
      // #860: never replay what was read. Send a deep-merge patch of only the trusted binding IDs so
      // a concurrent change (MCP or site-role revocation, a role grant) to any other key survives.
      // A preserved role (admin, sponsor, the four responsibilities) is omitted entirely; only an
      // attendee, new or unrecognised account is patched to sponsor.
      const publicMetadata: Record<string, string> = {
        partnerOnboardingInviteId: binding.inviteId,
        partnerOnboardingSponsorId: binding.sponsorId,
      };
      if (onboardingRoleAfterRedeem(existingRole) !== existingRole) {
        publicMetadata.role = "sponsor";
      }
      await clerk.users.updateUserMetadata(userId, { publicMetadata });
    },
  };
}
