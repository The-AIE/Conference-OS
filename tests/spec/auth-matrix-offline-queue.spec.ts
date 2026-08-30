/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Behavioral coverage for the auth-matrix contract:
 * "client purges its local offline-queue key on a 401 response".
 *
 * Lives in its own jsdom file so the node-environment auth-matrix spec
 * does not have to host IndexedDB + React effects.
 */

import { createElement } from "react";
import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { render } from "../helpers/component-render";
import { installMemoryIndexedDb } from "../helpers/memory-indexeddb";
import {
  enqueueCheckInScan,
  listQueuedScans,
} from "../../src/lib/offline-checkin-queue";

const toast = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

vi.mock("sonner", () => ({ toast }));

vi.mock("@/lib/client-errors", () => ({
  captureClientError: vi.fn(),
}));

vi.mock("@/lib/checkin-staff-actions", () => ({
  getCheckInStats: vi.fn().mockResolvedValue({
    total: 0,
    checkedIn: 0,
    remaining: 0,
    percentage: 0,
  }),
  searchAttendees: vi.fn().mockResolvedValue([]),
  undoCheckIn: vi.fn(),
}));

vi.mock("@/components/person-avatar", () => ({
  PersonAvatar: () => null,
}));

import CheckInApp from "../../src/app/(admin)/organizer/events/[slug]/checkin/checkin-app";

const EVENT = { id: "evt_checkin_1", name: "ATA 2026", slug: "ata-2026" };

describe("lead capture auth (/scan, F-39) — offline queue", () => {
  let restoreIndexedDb: () => void;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    restoreIndexedDb = installMemoryIndexedDb();
    toast.error.mockClear();
    toast.success.mockClear();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    Object.defineProperty(window.navigator, "onLine", {
      configurable: true,
      get: () => true,
    });
  });

  afterEach(() => {
    restoreIndexedDb();
    vi.unstubAllGlobals();
  });

  test("client purges its local offline-queue key on a 401 response", async () => {
    await enqueueCheckInScan(EVENT.slug, { qrCode: "qr-401" });
    expect(await listQueuedScans(EVENT.slug)).toHaveLength(1);

    fetchMock.mockResolvedValue(new Response(null, { status: 401 }));

    render(
      createElement(CheckInApp, {
        event: EVENT,
      })
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `/api/v1/events/${encodeURIComponent(EVENT.slug)}/checkin`
    );
    await waitFor(async () => {
      expect(await listQueuedScans(EVENT.slug)).toEqual([]);
    });
    expect(toast.error).toHaveBeenCalledWith(
      "You are no longer authorized. Queued scans were cleared. Sign in again to continue."
    );
  });

  test("non-401 sync failures retain the local offline queue", async () => {
    await enqueueCheckInScan(EVENT.slug, { qrCode: "qr-403" });
    expect(await listQueuedScans(EVENT.slug)).toHaveLength(1);

    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ success: false, message: "forbidden" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      })
    );

    render(
      createElement(CheckInApp, {
        event: EVENT,
      })
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(async () => {
      const scans = await listQueuedScans(EVENT.slug);
      expect(scans).toHaveLength(1);
      expect(scans[0]?.qrCode).toBe("qr-403");
    });
    expect(toast.error).not.toHaveBeenCalledWith(
      expect.stringMatching(/queued scans were cleared/i)
    );
  });
});
