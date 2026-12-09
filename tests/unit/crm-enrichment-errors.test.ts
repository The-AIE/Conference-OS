/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findContact: vi.fn(),
  findEvent: vi.fn(),
  upsert: vi.fn(),
  update: vi.fn(),
  permission: vi.fn(),
  revalidate: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    crmContact: { findUnique: mocks.findContact },
    crmContactEnrichment: { upsert: mocks.upsert, update: mocks.update },
    event: { findUnique: mocks.findEvent },
  },
}));
vi.mock("@/lib/event-permission", () => ({
  requireEventPermission: mocks.permission,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));

// Keep the core, action, panel and structured logger real. Only I/O is mocked.
import * as enrichment from "@/lib/crm/enrichment";
import {
  resetEnrichmentProvider,
  setEnrichmentProvider,
  type EnrichmentProviderResult,
} from "@/lib/crm/enrichment-provider";
import { reEnrichCrmContactAction } from "../../src/app/(admin)/organizer/events/[slug]/crm/actions";
import CrmEnrichmentPanel from "../../src/app/(admin)/organizer/events/[slug]/crm/people/[kind]/[id]/enrichment-panel";

const PUBLIC_MESSAGE = "Enrichment failed. Please try again.";
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const outcomes = [
  "provider_rejection",
  "timeout",
  "malformed_response",
  "thrown_exception",
] as const;
type Outcome = (typeof outcomes)[number];
let logs: unknown[][];
let root: Root | undefined;
let container: HTMLDivElement | undefined;
let lateResponse: ((value: EnrichmentProviderResult) => void) | undefined;

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  logs = [];
  lateResponse = undefined;
  for (const level of ["error", "warn", "info", "debug", "log"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => {
      logs.push(args);
    });
  }
  mocks.findEvent.mockResolvedValue({
    id: "event_subject",
    slug: "event_slug",
  });
  mocks.findContact.mockResolvedValue({
    id: "contact_subject",
    email: "synthetic@example.invalid",
    firstName: "SubjectFirst",
    lastName: "SubjectLast",
    companyName: "SubjectCompany",
    jobTitle: "SubjectTitle",
    enrichment: null,
  });
  mocks.upsert.mockResolvedValue({ id: "enrichment", provider: "fixture" });
  mocks.update.mockResolvedValue({ id: "enrichment", provider: "fixture" });
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  resetEnrichmentProvider();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function installFailure(
  outcome: Outcome,
  canary: string,
  provider = `${canary}\nprovider`,
) {
  const payload = {
    companyName: canary,
    jobTitle: canary,
    linkedInUrl: canary,
    companySize: canary,
    industry: canary,
    provider: canary,
    raw: { message: canary, error: canary, nested: { detail: canary } },
  };
  setEnrichmentProvider({
    name: provider,
    enrich: async () => {
      if (outcome === "timeout")
        return new Promise((resolve) => {
          lateResponse = resolve;
        });
      if (outcome === "thrown_exception") {
        const error = new Error(canary);
        error.name = canary;
        error.stack = canary;
        throw Object.assign(error, { cause: payload, payload });
      }
      if (outcome === "provider_rejection")
        return {
          ...payload,
          ok: false,
          error: canary,
          message: canary,
        } as EnrichmentProviderResult;
      return {
        ...payload,
        companySize: { message: canary },
      } as unknown as EnrichmentProviderResult;
    },
  });
}

function assertLogs(outcome: Outcome, provider = "unknown") {
  expect(logs).toHaveLength(1);
  expect(logs[0]).toHaveLength(1);
  const entry = JSON.parse(logs[0][0] as string);
  expect(entry).toEqual({
    level: "warn",
    message: "enrichment_failed",
    time: expect.any(String),
    service: "conference-os",
    env: "test",
    scope: "crm-enrichment",
    code: outcome,
    requestId: expect.stringMatching(UUID),
    context: { provider },
  });
  return entry.requestId as string;
}

async function settle<T>(promise: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(enrichment.ENRICHMENT_SAFE_TIMEOUT_MS);
  return Promise.race([
    promise,
    Promise.reject(
      new Error("Attempt did not settle by its fake-clock deadline"),
    ),
  ]);
}

async function renderPanel(advanceMs = enrichment.ENRICHMENT_SAFE_TIMEOUT_MS) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      createElement(CrmEnrichmentPanel, {
        slug: "event_slug",
        kind: "SPEAKER",
        subjectId: "speaker_subject",
        contactId: "contact_subject",
        sideBySide: [],
        provider: null,
        fetchedAt: null,
      }),
    ),
  );
  await act(async () => {
    container!.querySelector("button")!.click();
    await vi.advanceTimersByTimeAsync(advanceMs);
  });
  return container.querySelector('[role="alert"]')?.textContent;
}

describe("473-AC1/AC2: real enrichment boundaries", () => {
  it.each(
    outcomes.flatMap((outcome) =>
      ["direct", "safe", "action", "panel"].map((surface) => ({
        outcome,
        surface,
      })),
    ),
  )("$outcome stays private through $surface", async ({ outcome, surface }) => {
    const canary = `CANARY_473_${outcome}_${surface}`;
    installFailure(outcome, canary);
    let result: unknown;
    if (surface === "direct") {
      result = await settle(enrichment.enrichCrmContact("contact_subject"));
      expect(result).toEqual({ ok: false, error: PUBLIC_MESSAGE });
    } else if (surface === "safe") {
      result = await settle(enrichment.enrichCrmContactSafe("contact_subject"));
      expect(result).toBeUndefined();
    } else if (surface === "action") {
      result = await settle(
        reEnrichCrmContactAction(
          "event_slug",
          "contact_subject",
          "SPEAKER",
          "speaker_subject",
        ),
      );
      expect(result).toEqual({ success: false, error: PUBLIC_MESSAGE });
    } else {
      result = await renderPanel();
      expect(result).toBe(PUBLIC_MESSAGE);
      expect(container!.querySelector('[role="status"]')).toBeNull();
    }
    assertLogs(outcome);
    // Pin full product copy AND its single exported server source of truth.
    expect(enrichment).toHaveProperty(
      "ENRICHMENT_FAILURE_MESSAGE",
      PUBLIC_MESSAGE,
    );
    // Resolve an abandoned attempt with private payload: it must never resume writes/logs.
    lateResponse?.({
      companyName: canary,
      provider: canary,
      raw: { error: canary },
    });
    await vi.advanceTimersByTimeAsync(0);
    assertLogs(outcome);
    const serialized = JSON.stringify({
      result,
      logs,
      html: container?.innerHTML,
    });
    expect(serialized).not.toContain(canary);
    for (const subject of [
      "contact_subject",
      "synthetic@example.invalid",
      "SubjectFirst",
      "SubjectLast",
      "SubjectCompany",
      "SubjectTitle",
      "speaker_subject",
    ]) {
      expect(serialized).not.toContain(subject);
    }
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.revalidate).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    null,
    undefined,
    {},
    [],
    "CANARY_473_primitive",
    { confidence: "CANARY_473_confidence" },
    { companyName: 42 },
    { raw: { invalid: undefined } },
    { error: "CANARY_473_error" },
  ])("rejects malformed payload %# before persistence", async (payload) => {
    setEnrichmentProvider({
      name: "fixture",
      enrich: async () => payload as EnrichmentProviderResult,
    });
    expect(
      await settle(enrichment.enrichCrmContact("contact_subject")),
    ).toEqual({ ok: false, error: PUBLIC_MESSAGE });
    assertLogs("malformed_response", "fixture");
    expect(JSON.stringify(logs)).not.toContain("CANARY_473");
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("keeps concurrent attempts distinct when they finish out of order", async () => {
    let release!: (value: EnrichmentProviderResult) => void;
    setEnrichmentProvider({
      name: "fixture",
      enrich: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    const first = enrichment.enrichCrmContact("first_subject");
    await vi.advanceTimersByTimeAsync(0);
    installFailure("thrown_exception", "CANARY_473_concurrent");
    const second = enrichment.enrichCrmContactSafe("second_subject");
    await vi.advanceTimersByTimeAsync(0);
    await second;
    const secondId = assertLogs("thrown_exception");
    release({
      ok: false,
      message: "CANARY_473_rejection",
    } as EnrichmentProviderResult);
    await first;
    expect(logs).toHaveLength(2);
    const firstEntry = JSON.parse(logs[1][0] as string);
    expect(firstEntry.code).toBe("provider_rejection");
    expect(firstEntry.context).toEqual({ provider: "fixture" });
    expect(firstEntry.requestId).toMatch(UUID);
    expect(firstEntry.requestId).not.toBe(secondId);
    expect(JSON.stringify(logs)).not.toMatch(
      /CANARY_473|first_subject|second_subject/,
    );
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });
});

describe("473 fixed local conditions and success", () => {
  it.each(
    ["upsert", "update"].flatMap((write) =>
      ["success", "failure"].flatMap((outcome) =>
        ["direct", "action", "panel"].map((surface) => ({
          write,
          outcome,
          surface,
        })),
      ),
    ),
  )("awaits $write $outcome past the provider deadline through $surface", async ({ write, outcome, surface }) => {
    if (write === "update") {
      const contact = await mocks.findContact();
      mocks.findContact.mockResolvedValue({
        ...contact,
        enrichment: { id: "enrichment" },
      });
    }
    let releaseProvider!: (value: EnrichmentProviderResult) => void;
    setEnrichmentProvider({
      name: "fixture",
      enrich: () => new Promise((resolve) => {
        releaseProvider = resolve;
      }),
    });
    let completeWrite!: (value: { id: string; provider: string }) => void;
    let failWrite!: (reason: unknown) => void;
    let persisted: unknown;
    const persistence = new Promise<{ id: string; provider: string }>(
      (resolve, reject) => {
        completeWrite = resolve;
        failWrite = reject;
      },
    );
    const writer = write === "upsert" ? mocks.upsert : mocks.update;
    writer.mockImplementation((args) => persistence.then((row) => {
      persisted = write === "upsert" ? args.create : args.data;
      return row;
    }));
    let result: unknown;
    let pending: Promise<unknown> | undefined;
    if (surface === "panel") {
      await renderPanel(0);
    } else {
      pending = (surface === "direct"
        ? enrichment.enrichCrmContact("contact_subject")
        : reEnrichCrmContactAction(
            "event_slug", "contact_subject", "SPEAKER", "speaker_subject",
          )
      ).then((value) => {
        result = value;
      });
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        enrichment.ENRICHMENT_SAFE_TIMEOUT_MS - 1,
      );
      releaseProvider({ companyName: "Enriched Company", provider: "fixture" });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(writer).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(enrichment.ENRICHMENT_SAFE_TIMEOUT_MS);
    });
    // Capture the race before releasing the actual injected write. Assertions
    // below still run after it settles, proving a late write can really succeed.
    const resultBeforeWrite = result;
    const alertBeforeWrite =
      container?.querySelector('[role="alert"]')?.textContent;
    const logsBeforeWrite = [...logs];
    expect(persisted).toBeUndefined();
    expect(mocks.revalidate).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    await act(async () => {
      if (outcome === "success") {
        completeWrite({ id: "enrichment", provider: "fixture" });
      } else {
        failWrite(new Error("CANARY_473_persistence_failure"));
      }
      await vi.advanceTimersByTimeAsync(0);
      await pending;
    });
    expect.soft(resultBeforeWrite).toBeUndefined();
    expect.soft(alertBeforeWrite).toBeUndefined();
    expect.soft(logsBeforeWrite).toEqual([]);
    if (outcome === "success") {
      expect(persisted).toMatchObject({
        companyName: "Enriched Company",
        provider: "fixture",
      });
      const message = write === "upsert" ? "Enrichment created" : "Enrichment refreshed";
      if (surface === "direct") {
        expect(result).toEqual({
          ok: true,
          contactId: "contact_subject",
          enrichmentId: "enrichment",
          created: write === "upsert",
          provider: "fixture",
        });
      } else if (surface === "action") {
        expect(result).toEqual({ success: true, id: "enrichment", message });
      } else {
        expect(container!.querySelector('[role="alert"]')).toBeNull();
        expect(container!.querySelector('[role="status"]')?.textContent).toBe(message);
      }
      expect(mocks.revalidate).toHaveBeenCalledTimes(surface === "direct" ? 0 : 4);
      expect(mocks.refresh).toHaveBeenCalledTimes(surface === "panel" ? 1 : 0);
      expect(logs).toEqual([]);
    } else {
      expect(persisted).toBeUndefined();
      if (surface === "direct") {
        expect(result).toEqual({ ok: false, error: PUBLIC_MESSAGE });
      } else if (surface === "action") {
        expect(result).toEqual({ success: false, error: PUBLIC_MESSAGE });
      } else {
        expect(container!.querySelector('[role="alert"]')?.textContent).toBe(PUBLIC_MESSAGE);
        expect(container!.querySelector('[role="status"]')).toBeNull();
      }
      assertLogs("thrown_exception", "fixture");
      expect(
        JSON.stringify({ result, logs, html: container?.innerHTML }),
      ).not.toMatch(
        /CANARY_473|contact_subject|synthetic@example.invalid|SubjectFirst|SubjectLast|SubjectCompany|SubjectTitle|speaker_subject/,
      );
      expect(mocks.revalidate).not.toHaveBeenCalled();
      expect(mocks.refresh).not.toHaveBeenCalled();
    }
    expect(
      write === "upsert" ? mocks.update : mocks.upsert,
    ).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps disabled enrichment truthful and inert for direct and safe callers", async () => {
    setEnrichmentProvider({ name: "none", enrich: vi.fn() });
    expect(await enrichment.enrichCrmContact("contact_subject")).toEqual({
      ok: false,
      error: "Enrichment provider not configured",
    });
    expect(
      await enrichment.enrichCrmContactSafe("contact_subject"),
    ).toBeUndefined();
    expect(mocks.findContact).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(logs).toEqual([]);
  });

  it.each(["Event not found", "Contact id required", "Contact not found"])(
    "preserves the local action condition %s before invoking a provider",
    async (error) => {
      const provider = vi.fn();
      setEnrichmentProvider({ name: "fixture", enrich: provider });
      if (error === "Event not found") mocks.findEvent.mockResolvedValue(null);
      if (error === "Contact not found")
        mocks.findContact.mockResolvedValue(null);
      const result = await reEnrichCrmContactAction(
        "event_slug",
        error === "Contact id required" ? "" : "contact_subject",
      );
      expect(result).toEqual({ success: false, error });
      expect(provider).not.toHaveBeenCalled();
      expect(mocks.revalidate).not.toHaveBeenCalled();
      expect(logs).toEqual([]);
    },
  );

  it("still denies a rejected authorization without reading contacts or calling the provider", async () => {
    mocks.permission.mockRejectedValue(new Error("CANARY_473_auth_exception"));
    const provider = vi.fn();
    setEnrichmentProvider({ name: "fixture", enrich: provider });
    expect(
      await reEnrichCrmContactAction("event_slug", "contact_subject"),
    ).toEqual({ success: false, error: PUBLIC_MESSAGE });
    expect(mocks.findEvent).not.toHaveBeenCalled();
    expect(mocks.findContact).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
    expect(mocks.revalidate).not.toHaveBeenCalled();
    assertLogs("thrown_exception");
    expect(JSON.stringify(logs)).not.toContain("CANARY_473_auth_exception");
  });

  it("still persists partial successful enrichment and refreshes the real panel", async () => {
    setEnrichmentProvider({
      name: "fixture",
      enrich: async () => ({
        companyName: "Enriched Company",
        raw: { fixture: true },
      }),
    });
    await renderPanel();
    expect(container!.querySelector('[role="alert"]')).toBeNull();
    expect(container!.querySelector('[role="status"]')?.textContent).toBe(
      "Enrichment created",
    );
    expect(mocks.upsert).toHaveBeenCalledWith({
      where: { contactId: "contact_subject" },
      create: expect.objectContaining({
        contactId: "contact_subject",
        companyName: "Enriched Company",
        raw: { fixture: true },
      }),
      update: expect.objectContaining({
        companyName: "Enriched Company",
        raw: { fixture: true },
      }),
      select: { id: true, provider: true },
    });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.revalidate).toHaveBeenCalledTimes(4);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(logs).toEqual([]);
  });

  it("consumes a late provider rejection after timeout without another log or write", async () => {
    let reject!: (reason: unknown) => void;
    setEnrichmentProvider({
      name: "fixture",
      enrich: () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    });
    expect(
      await settle(enrichment.enrichCrmContact("contact_subject")),
    ).toEqual({ ok: false, error: PUBLIC_MESSAGE });
    const requestId = assertLogs("timeout", "fixture");
    reject(new Error("CANARY_473_late_rejection"));
    await vi.advanceTimersByTimeAsync(0);
    expect(assertLogs("timeout", "fixture")).toBe(requestId);
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it.each([
    "enrichment_timeout",
    "Enrichment provider not configured",
    "CANARY_473_throw",
  ])(
    "does not classify thrown text %s as a trusted signal",
    async (message) => {
      setEnrichmentProvider({
        name: "fixture",
        enrich: async () => {
          throw message;
        },
      });
      expect(
        await settle(enrichment.enrichCrmContact("contact_subject")),
      ).toEqual({ ok: false, error: PUBLIC_MESSAGE });
      assertLogs("thrown_exception", "fixture");
      expect(JSON.stringify(logs)).not.toContain(message);
    },
  );
});
