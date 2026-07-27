/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from "vitest";
import {
  applyCheckInMergeToImport,
  buildLumaCheckInActivity,
  mergeLumaCheckInState,
  mirrorCosCheckInToLuma,
  resolveLumaCheckInQrCode,
  shouldEmitCheckInActivity,
} from "@/lib/luma-checkin-sync";
import { deriveLumaGuestCheckedInAt, LumaClient } from "@/lib/luma";

const SECRET_KEY = "luma_secret_checkin_sync_do_not_leak_xyz";

function assertNoSecretLeak(value: unknown): void {
  const serialized = JSON.stringify(value);
  expect(serialized).not.toContain(SECRET_KEY);
  expect(serialized).not.toMatch(/luma_secret/i);
}

describe("mergeLumaCheckInState (#783)", () => {
  it("promotes Luma CHECKED_IN onto a CONFIRMED COS row", () => {
    const result = mergeLumaCheckInState({
      existing: { status: "CONFIRMED", checkInAt: null },
      fromLuma: {
        status: "CHECKED_IN",
        checkInAt: new Date("2026-07-20T10:00:00.000Z"),
      },
    });
    expect(result).toMatchObject({
      status: "CHECKED_IN",
      becameCheckedIn: true,
      preservedCosCheckIn: false,
    });
    expect(result.checkInAt?.toISOString()).toBe("2026-07-20T10:00:00.000Z");
  });

  it("never demotes COS CHECKED_IN when Luma re-poll lacks check-in", () => {
    const cosAt = new Date("2026-07-20T09:00:00.000Z");
    const result = mergeLumaCheckInState({
      existing: { status: "CHECKED_IN", checkInAt: cosAt },
      fromLuma: { status: "CONFIRMED", checkInAt: null },
    });
    expect(result.status).toBe("CHECKED_IN");
    expect(result.checkInAt).toBe(cosAt);
    expect(result.preservedCosCheckIn).toBe(true);
    expect(result.becameCheckedIn).toBe(false);
  });

  it("lets Luma CANCELLED win without deleting checkInAt history", () => {
    const cosAt = new Date("2026-07-20T09:00:00.000Z");
    const result = mergeLumaCheckInState({
      existing: { status: "CHECKED_IN", checkInAt: cosAt },
      fromLuma: { status: "CANCELLED", checkInAt: null },
    });
    expect(result.status).toBe("CANCELLED");
    expect(result.checkInAt).toBe(cosAt);
    expect(result.becameCheckedIn).toBe(false);
  });

  it("fresh Luma-only check-in (no existing row) becomes CHECKED_IN", () => {
    const result = applyCheckInMergeToImport({
      existing: null,
      mappedStatus: "CHECKED_IN",
      mappedCheckInAt: new Date("2026-07-21T12:00:00.000Z"),
    });
    expect(result.status).toBe("CHECKED_IN");
    expect(result.becameCheckedIn).toBe(true);
  });
});

describe("shouldEmitCheckInActivity (#783)", () => {
  it("emits only on first transition into checked-in", () => {
    expect(
      shouldEmitCheckInActivity({
        previous: { status: "CONFIRMED", checkInAt: null },
        next: {
          status: "CHECKED_IN",
          checkInAt: new Date("2026-07-20T10:00:00.000Z"),
        },
      }),
    ).toBe(true);

    expect(
      shouldEmitCheckInActivity({
        previous: {
          status: "CHECKED_IN",
          checkInAt: new Date("2026-07-20T10:00:00.000Z"),
        },
        next: {
          status: "CHECKED_IN",
          checkInAt: new Date("2026-07-20T10:00:00.000Z"),
        },
      }),
    ).toBe(false);

    expect(
      shouldEmitCheckInActivity({
        previous: null,
        next: { status: "CONFIRMED", checkInAt: null },
      }),
    ).toBe(false);
  });
});

describe("resolveLumaCheckInQrCode + activity builder (#783)", () => {
  it("bounds and trims Luma door QR codes", () => {
    expect(resolveLumaCheckInQrCode({ checkInQrCode: "  qr-luma-1  " })).toBe(
      "qr-luma-1",
    );
    expect(resolveLumaCheckInQrCode({ checkInQrCode: null })).toBeNull();
    expect(resolveLumaCheckInQrCode({ checkInQrCode: "   " })).toBeNull();
  });

  it("builds idempotent checkin.completed activity with luma source", () => {
    const activity = buildLumaCheckInActivity({
      eventId: "evt_1",
      registrationId: "reg_1",
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.com",
      checkInAt: new Date("2026-07-20T10:00:00.000Z"),
      lumaGuestId: "gst-ada",
    });
    expect(activity).toMatchObject({
      eventId: "evt_1",
      name: "checkin.completed",
      subject: { kind: "registration", id: "reg_1" },
      idempotencyKey: "checkin.completed:reg_1",
      actorId: "luma-checkin-sync",
      fields: expect.objectContaining({
        source: "luma",
        lumaGuestId: "gst-ada",
      }),
    });
    assertNoSecretLeak(activity);
  });
});

describe("mirrorCosCheckInToLuma (#783)", () => {
  it("skips non-Luma registrations", async () => {
    const result = await mirrorCosCheckInToLuma({
      clerkUserId: "user_clerk_abc",
      status: "CHECKED_IN",
    });
    expect(result).toEqual({
      status: "skipped",
      reason: "not_luma_registration",
    });
  });

  it("fail-soft no-ops when Luma has no public check-in write API", async () => {
    const result = await mirrorCosCheckInToLuma({
      clerkUserId: "luma:gst-ada",
      status: "CHECKED_IN",
      checkInAt: new Date(),
      eventId: "evt_1",
      registrationId: "reg_1",
    });
    expect(result).toEqual({
      status: "ok",
      mirrored: false,
      reason: "api_unsupported",
    });
    assertNoSecretLeak(result);
  });

  it("uses injectable attemptPush and never throws on push errors", async () => {
    const ok = await mirrorCosCheckInToLuma({
      clerkUserId: "luma:gst-1",
      status: "CHECKED_IN",
      attemptPush: async () => ({
        status: "ok",
        mirrored: false,
        reason: "api_unsupported",
      }),
    });
    expect(ok.status).toBe("ok");

    const failed = await mirrorCosCheckInToLuma({
      clerkUserId: "luma:gst-1",
      status: "CHECKED_IN",
      attemptPush: async () => {
        throw new Error(`boom ${SECRET_KEY}`);
      },
    });
    expect(failed.status).toBe("error");
    if (failed.status === "error") {
      expect(failed.message).toBe("Luma check-in mirror failed");
    }
    assertNoSecretLeak(failed);
  });
});

describe("deriveLumaGuestCheckedInAt (#783)", () => {
  it("reads guest-level and earliest ticket-level checked_in_at", () => {
    expect(
      deriveLumaGuestCheckedInAt({
        checked_in_at: "2026-07-20T10:00:00.000Z",
      }),
    ).toBe("2026-07-20T10:00:00.000Z");

    expect(
      deriveLumaGuestCheckedInAt({
        event_tickets: [
          { id: "t1", checked_in_at: "2026-07-20T12:00:00.000Z" },
          { id: "t2", checked_in_at: "2026-07-20T09:00:00.000Z" },
          { id: "t3", checked_in_at: null },
        ],
      }),
    ).toBe("2026-07-20T09:00:00.000Z");

    expect(deriveLumaGuestCheckedInAt({ event_tickets: [] })).toBeNull();
  });

  it("maps listGuests payload ticket check-in + QR onto LumaGuest", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          entries: [
            {
              id: "gst-ticket-checkin",
              user_email: "ticket@example.com",
              approval_status: "approved",
              check_in_qr_code: "LUMA-QR-ABC",
              event_tickets: [
                {
                  id: "tk-1",
                  checked_in_at: "2026-07-22T08:15:00.000Z",
                  event_ticket_type_id: "tt-1",
                  amount: 0,
                  amount_discount: 0,
                  amount_tax: 0,
                  is_captured: true,
                  name: "GA",
                },
              ],
            },
          ],
          has_more: false,
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );

    const client = new LumaClient({
      env: { LUMA_API_KEY: SECRET_KEY },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleepImpl: async () => undefined,
      maxAttempts: 1,
    });

    const result = await client.listGuests("evt-luma-1");
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data.entries[0]?.checkedInAt).toBe(
        "2026-07-22T08:15:00.000Z",
      );
      expect(result.data.entries[0]?.checkInQrCode).toBe("LUMA-QR-ABC");
    }
    assertNoSecretLeak(result);
  });
});
