/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { mapClerkUserToActor } from "@/lib/identity/clerk";
import {
  isIdentityProviderOverrideAllowed,
  setIdentityProviderForTests,
} from "@/lib/identity/provider";
import type {
  IdentityActor,
  IdentityProvider,
} from "@/lib/identity/types";
import {
  getCurrentUser,
  requireAdminApi,
  requireCheckinOrAdminApi,
  requireRole,
} from "@/lib/auth";

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));

function staticProvider(
  actor: IdentityActor | null,
  options: { configured?: boolean; subject?: string | null } = {}
): IdentityProvider {
  return {
    name: "unit-test",
    isConfigured: () => options.configured ?? true,
    resolveActor: async () => {
      if (!(options.configured ?? true)) return { status: "unconfigured" };
      const subject = options.subject ?? actor?.id ?? null;
      return subject
        ? { status: "ok", subject, actor }
        : { status: "unauthenticated" };
    },
    getSubject: async () => options.subject ?? actor?.id ?? null,
    getActor: async () => actor,
    findUserIdsWithVerifiedEmail: async () => [],
  };
}

const ADMIN_ACTOR: IdentityActor = {
  id: "actor-admin",
  email: "admin@example.com",
  verifiedEmails: ["admin@example.com"],
  firstName: "Admin",
  lastName: "Actor",
  imageUrl: null,
  role: "admin",
};

afterEach(() => {
  setIdentityProviderForTests(null);
});

describe("provider-neutral identity boundary", () => {
  it("maps only a verified primary Clerk email into the actor", () => {
    const actor = mapClerkUserToActor({
      id: "user_1",
      primaryEmailAddressId: "email_primary",
      emailAddresses: [
        {
          id: "email_secondary",
          emailAddress: "secondary@example.com",
          verification: { status: "verified" },
        },
        {
          id: "email_primary",
          emailAddress: "primary@example.com",
          verification: { status: "verified" },
        },
      ],
      firstName: "Ada",
      lastName: "Lovelace",
      imageUrl: null,
      publicMetadata: { role: "speaker" },
    });

    expect(actor).toEqual({
      id: "user_1",
      email: "primary@example.com",
      verifiedEmails: ["primary@example.com", "secondary@example.com"],
      firstName: "Ada",
      lastName: "Lovelace",
      imageUrl: null,
      role: "speaker",
    });
  });

  it("omits an unverified email and preserves an unknown role to fail closed", () => {
    const actor = mapClerkUserToActor({
      id: "user_2",
      primaryEmailAddressId: "email_primary",
      emailAddresses: [
        {
          id: "email_primary",
          emailAddress: "unverified@example.com",
          verification: { status: "unverified" },
        },
      ],
      publicMetadata: { role: "future-super-role" },
    });

    expect(actor.email).toBeUndefined();
    expect(actor.verifiedEmails).toEqual([]);
    expect(actor.role).toBe("future-super-role");
  });

  it("carries every verified email, normalized, and never an unverified one (#2001)", () => {
    const actor = mapClerkUserToActor({
      id: "user_3",
      primaryEmailAddressId: "email_primary",
      emailAddresses: [
        {
          id: "email_work",
          emailAddress: "  Ada.Work@Example.COM ",
          verification: { status: "verified" },
        },
        {
          id: "email_pending",
          emailAddress: "pending@example.com",
          verification: { status: "unverified" },
        },
        {
          id: "email_no_status",
          emailAddress: "nostatus@example.com",
          verification: null,
        },
        {
          id: "email_primary",
          emailAddress: "ada@example.com",
          verification: { status: "verified" },
        },
        {
          id: "email_dupe",
          emailAddress: "ADA@example.com",
          verification: { status: "verified" },
        },
      ],
    });

    // Primary field is unchanged for existing callers.
    expect(actor.email).toBe("ada@example.com");
    expect(actor.verifiedEmails).toEqual([
      "ada@example.com",
      "ada.work@example.com",
    ]);
    expect(actor.verifiedEmails).not.toContain("pending@example.com");
    expect(actor.verifiedEmails).not.toContain("nostatus@example.com");
  });

  it("keeps verified secondary emails when the primary is unverified", () => {
    const actor = mapClerkUserToActor({
      id: "user_4",
      primaryEmailAddressId: "email_primary",
      emailAddresses: [
        {
          id: "email_primary",
          emailAddress: "new@example.com",
          verification: { status: "unverified" },
        },
        {
          id: "email_old",
          emailAddress: "old@example.com",
          verification: { status: "verified" },
        },
      ],
    });

    expect(actor.email).toBeUndefined();
    expect(actor.verifiedEmails).toEqual(["old@example.com"]);
  });

  it("lets central guards consume a plain actor without importing Clerk", async () => {
    setIdentityProviderForTests(staticProvider(ADMIN_ACTOR));

    await expect(requireRole("admin")).resolves.toBe(ADMIN_ACTOR.id);
    await expect(getCurrentUser()).resolves.toEqual(ADMIN_ACTOR);
  });

  it("denies when the authenticated subject and actor do not match", async () => {
    setIdentityProviderForTests(
      staticProvider(ADMIN_ACTOR, { subject: "different-subject" })
    );

    await expect(requireRole("admin")).rejects.toThrow(
      "REDIRECT:/unauthorized"
    );
    await expect(getCurrentUser()).resolves.toBeNull();
    await expect(requireAdminApi()).resolves.toMatchObject({ status: 403 });
    await expect(requireCheckinOrAdminApi()).resolves.toMatchObject({
      status: 403,
    });
  });

  it("does not normalize a malformed role into an elevated role", async () => {
    setIdentityProviderForTests(
      staticProvider({ ...ADMIN_ACTOR, role: " admin " })
    );

    await expect(requireRole("admin")).rejects.toThrow(
      "REDIRECT:/unauthorized"
    );
  });

  it("refuses provider overrides in every production auth environment", () => {
    expect(
      isIdentityProviderOverrideAllowed({
        NODE_ENV: "test",
        VITEST: "true",
        VERCEL_ENV: "production",
      })
    ).toBe(false);
    expect(
      isIdentityProviderOverrideAllowed({ NODE_ENV: "production" })
    ).toBe(false);
    expect(
      isIdentityProviderOverrideAllowed({
        NODE_ENV: "test",
        VITEST: "true",
        NEXT_PUBLIC_APP_ENV: "production",
      })
    ).toBe(false);
    expect(
      isIdentityProviderOverrideAllowed({ NODE_ENV: "test" })
    ).toBe(false);
    expect(
      isIdentityProviderOverrideAllowed({ NODE_ENV: "test", VITEST: "true" })
    ).toBe(true);
    expect(
      isIdentityProviderOverrideAllowed({
        NODE_ENV: "test",
        VITEST: "true",
        VERCEL: "1",
      })
    ).toBe(false);

    const originalVercelEnv = process.env.VERCEL_ENV;
    process.env.VERCEL_ENV = "production";
    try {
      expect(() =>
        setIdentityProviderForTests(staticProvider(ADMIN_ACTOR))
      ).toThrow(/only in unit tests/);
    } finally {
      if (originalVercelEnv === undefined) {
        delete process.env.VERCEL_ENV;
      } else {
        process.env.VERCEL_ENV = originalVercelEnv;
      }
    }
  });
});
