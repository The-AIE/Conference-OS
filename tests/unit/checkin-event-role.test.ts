/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #531: check-in is an event membership, not an install-wide Clerk role.
 * Role scoping, cross-event denial, search field projection, and the safe
 * default for migrating existing install-wide check-in accounts.
 */

import { describe, expect, it } from "vitest";
import {
  EVENT_MEMBER_ROLES,
  authorizeEventMember,
} from "@/lib/authz";
import type { IdentityResolution } from "@/lib/identity/types";
import {
  checkinPickerEventIds,
  decideEventCheckinAccess,
  matchCheckinMembership,
  membershipRowMatchesCaller,
  planInstallCheckinMigration,
  projectCheckinSearchHit,
  redactCheckinAttendeeEmail,
  type CheckinSearchRow,
} from "@/lib/checkin-event-role";

const ROW: CheckinSearchRow = {
  id: "reg_ada",
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.com",
  avatarUrl: null,
  ticketTypeName: "General",
  status: "CONFIRMED",
  checkInAt: null,
  qrCode: "qr-ada-full",
};

function identity(
  role: string,
  userId = "user_1",
  email = "door@example.com",
): IdentityResolution {
  return {
    status: "ok",
    subject: userId,
    actor: {
      id: userId,
      email,
      verifiedEmails: [email],
      firstName: null,
      lastName: null,
      imageUrl: null,
      role,
    },
  };
}

describe("CHECKIN event-member matrix (#531)", () => {
  it("grants the kiosk only to CHECKIN, and also to OWNER and ADMIN", () => {
    expect(EVENT_MEMBER_ROLES).toContain("CHECKIN");
    expect(authorizeEventMember("CHECKIN", "checkin:kiosk")).toBe(true);
    expect(authorizeEventMember("CHECKIN", "event:manage")).toBe(false);
    expect(authorizeEventMember("CHECKIN", "organizer:view")).toBe(false);
    expect(authorizeEventMember("CHECKIN", "cfp:review")).toBe(false);
    expect(authorizeEventMember("CHECKIN", "reports:view")).toBe(false);
    expect(authorizeEventMember("REVIEWER", "checkin:kiosk")).toBe(false);
    expect(authorizeEventMember("OWNER", "checkin:kiosk")).toBe(true);
    expect(authorizeEventMember("ADMIN", "checkin:kiosk")).toBe(true);
  });
});

describe("event check-in role scoping (#531)", () => {
  it("allows CHECKIN, OWNER, and ADMIN on the event and site admins", () => {
    expect(
      decideEventCheckinAccess({
        eventId: "event_a",
        identity: identity("attendee"),
        membership: { role: "CHECKIN", status: "ACTIVE" },
      }),
    ).toEqual({ ok: true, audience: "checkin", userId: "user_1" });

    for (const role of ["OWNER", "ADMIN"] as const) {
      expect(
        decideEventCheckinAccess({
          eventId: "event_a",
          identity: identity("attendee", "user_lead"),
          membership: { role, status: "ACTIVE" },
        }),
      ).toEqual({ ok: true, audience: "organizer", userId: "user_lead" });
    }

    expect(
      decideEventCheckinAccess({
        eventId: "event_a",
        identity: identity("admin", "user_admin"),
        membership: null,
      }),
    ).toEqual({ ok: true, audience: "organizer", userId: "user_admin" });
  });

  it("denies REVIEWER, removed members, and the install-wide checkin role with no membership", () => {
    expect(
      decideEventCheckinAccess({
        eventId: "event_a",
        identity: identity("attendee"),
        membership: { role: "REVIEWER", status: "ACTIVE" },
      }).ok,
    ).toBe(false);

    expect(
      decideEventCheckinAccess({
        eventId: "event_a",
        identity: identity("checkin"),
        membership: { role: "CHECKIN", status: "REMOVED" },
      }).ok,
    ).toBe(false);

    expect(
      decideEventCheckinAccess({
        eventId: "event_a",
        identity: identity("checkin"),
        membership: null,
      }),
    ).toEqual({ ok: false, reason: "forbidden" });
  });

  it("denies access when the event has no active membership", () => {
    const decision = decideEventCheckinAccess({
      eventId: "event_b",
      identity: identity("checkin"),
      membership: null,
    });
    expect(decision).toEqual({ ok: false, reason: "forbidden" });
  });

  it("fails closed for anonymous, unconfigured, and actor/subject mismatch", () => {
    expect(
      decideEventCheckinAccess({
        eventId: "event_a",
        identity: { status: "unauthenticated" },
        membership: { role: "CHECKIN", status: "ACTIVE" },
      }),
    ).toEqual({ ok: false, reason: "unauthenticated" });
    expect(
      decideEventCheckinAccess({
        eventId: "event_a",
        identity: { status: "unconfigured" },
        membership: null,
      }),
    ).toEqual({ ok: false, reason: "unconfigured" });
    expect(
      decideEventCheckinAccess({
        eventId: "",
        identity: identity("admin"),
        membership: null,
      }).ok,
    ).toBe(false);
    expect(
      decideEventCheckinAccess({
        eventId: "event_a",
        identity: {
          status: "ok",
          subject: "user_1",
          actor: {
            id: "someone_else",
            email: "door@example.com",
            verifiedEmails: [],
            firstName: null,
            lastName: null,
            imageUrl: null,
            role: "checkin",
          },
        },
        membership: { role: "CHECKIN", status: "ACTIVE" },
      }).ok,
    ).toBe(false);
  });
});

describe("check-in search field projection (#531)", () => {
  it("hides email and qrCode from CHECKIN name and email searches", () => {
    for (const query of ["ada", "lovelace", "ada@example.com"]) {
      const hit = projectCheckinSearchHit("checkin", query, ROW);
      expect(hit.email, query).toBeNull();
      expect(hit.qrCode, query).toBeNull();
      expect(hit.firstName).toBe("Ada");
      expect(hit.id).toBe("reg_ada");
    }
  });

  it("reveals email and qrCode only when the query is the full QR code", () => {
    const hit = projectCheckinSearchHit("checkin", "qr-ada-full", ROW);
    expect(hit.email).toBe("ada@example.com");
    expect(hit.qrCode).toBe("qr-ada-full");

    const partial = projectCheckinSearchHit("checkin", "qr-ada", ROW);
    expect(partial.email).toBeNull();
    expect(partial.qrCode).toBeNull();
  });

  it("lets organizers see email on a name search and still withholds the QR credential", () => {
    const hit = projectCheckinSearchHit("organizer", "Ada", ROW);
    expect(hit.email).toBe("ada@example.com");
    expect(hit.qrCode).toBeNull();
  });
});

describe("install-wide check-in migration safe default (#531)", () => {
  const door = {
    userId: "user_door",
    email: " Door@Example.com ",
    role: "checkin",
  };
  const second = {
    userId: "user_two",
    email: "two@example.com",
    role: "checkin",
  };

  it("assigns CHECKIN on the only event and does not widen an existing row", () => {
    expect(
      planInstallCheckinMigration({
        accounts: [door, { userId: "user_admin", email: "admin@example.com", role: "admin" }],
        eventIds: ["event_only"],
        memberships: [],
      }),
    ).toEqual([
      {
        eventId: "event_only",
        userId: "user_door",
        email: "door@example.com",
        role: "CHECKIN",
        status: "ACTIVE",
      },
    ]);

    expect(
      planInstallCheckinMigration({
        accounts: [door],
        eventIds: ["event_only"],
        memberships: [
          { eventId: "event_only", email: "door@example.com", status: "REMOVED" },
        ],
      }),
    ).toEqual([]);
  });

  it("does not copy install-wide check-in users onto every event", () => {
    expect(
      planInstallCheckinMigration({
        accounts: [door, second],
        eventIds: ["event_a", "event_b"],
        memberships: [],
      }),
    ).toEqual([]);
    expect(
      planInstallCheckinMigration({
        accounts: [door],
        eventIds: [],
        memberships: [],
      }),
    ).toEqual([]);
  });

  it("is idempotent when the CHECKIN row is already present", () => {
    expect(
      planInstallCheckinMigration({
        accounts: [door],
        eventIds: ["event_only"],
        memberships: [
          { eventId: "event_only", email: "door@example.com", status: "ACTIVE" },
        ],
      }),
    ).toEqual([]);
  });
});

describe("check-in membership matching (#531)", () => {
  const door = {
    id: "em_door",
    role: "CHECKIN",
    status: "ACTIVE",
    userId: null,
    email: "door@example.com",
  };

  it("matches a normalized address and does not treat underscore as a wildcard", () => {
    expect(
      matchCheckinMembership({
        userId: "user_door",
        email: "Door@Example.com",
        rows: [door],
      }),
    ).toEqual({
      membership: { role: "CHECKIN", status: "ACTIVE" },
      linkMemberId: "em_door",
    });
    expect(
      matchCheckinMembership({
        userId: "user_other",
        email: "a_b@example.com",
        rows: [{ ...door, email: "axb@example.com" }],
      }).membership,
    ).toBeNull();
  });

  it("ignores a stored user id when the verified email does not match", () => {
    expect(
      membershipRowMatchesCaller(
        { userId: "user_door", email: "other@example.com" },
        { userId: "user_door", email: "door@example.com" },
      ),
    ).toBe(false);
    expect(
      matchCheckinMembership({
        userId: "user_door",
        email: "door@example.com",
        rows: [{ ...door, email: "other@example.com", userId: "user_door" }],
      }).membership,
    ).toBeNull();
  });

  it("rejects a matching email already linked to a different immutable user", () => {
    expect(membershipRowMatchesCaller(
      { userId: "other_user", email: "door@example.com" },
      { userId: "user_door", email: "door@example.com" },
    )).toBe(false);
  });

  it("does not bind the caller onto a role that cannot check in", () => {
    expect(
      matchCheckinMembership({
        userId: "user_door",
        email: "door@example.com",
        rows: [{ ...door, role: "REVIEWER" }],
      }),
    ).toEqual({
      membership: { role: "REVIEWER", status: "ACTIVE" },
      linkMemberId: null,
    });
  });

  it("links only the granting row when a reviewer row also matches the user id", () => {
    const selected = matchCheckinMembership({
      userId: "user_door",
      email: "door@example.com",
      rows: [
        {
          id: "em_review",
          role: "REVIEWER",
          status: "ACTIVE",
          userId: "user_door",
          email: "other@example.com",
        },
        door,
      ],
    });
    expect(selected.membership).toEqual({ role: "CHECKIN", status: "ACTIVE" });
    expect(selected.linkMemberId).toBe("em_door");
  });
});

describe("check-in confirmation email (#531)", () => {
  const attendee = { id: "reg_ada", email: "ada@example.com" };

  it("hides email from CHECKIN when the scan did not present a QR code", () => {
    expect(redactCheckinAttendeeEmail("checkin", undefined, attendee).email).toBe("");
    expect(redactCheckinAttendeeEmail("checkin", "  ", attendee).email).toBe("");
    expect(redactCheckinAttendeeEmail("checkin", "qr-ada", attendee).email).toBe(
      "ada@example.com",
    );
  });

  it("keeps email for an organizer audience", () => {
    expect(redactCheckinAttendeeEmail("organizer", undefined, attendee).email).toBe(
      "ada@example.com",
    );
  });
});

describe("check-in picker event scope (#531)", () => {
  it("shows staff only the events they are assigned, inside the kiosk window", () => {
    expect(
      checkinPickerEventIds({
        mode: "staff",
        assignedEventIds: ["event_a", "event_old"],
        windowEventIds: ["event_b", "event_a"],
      }),
    ).toEqual(["event_a"]);
  });

  it("keeps the full window for admins", () => {
    expect(
      checkinPickerEventIds({
        mode: "admin",
        assignedEventIds: [],
        windowEventIds: ["event_a", "event_b"],
      }),
    ).toEqual(["event_a", "event_b"]);
  });
});
