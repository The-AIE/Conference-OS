/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { inspect } from "node:util";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  defaultCfpSubmissionTags,
  parseCfpSubmissionTags,
} from "../../src/lib/esp/cfp-submission-tags";

const mocks = vi.hoisted(() => ({
  cfpFindUnique: vi.fn(),
  integrationFindUnique: vi.fn(),
  resolveEspBinding: vi.fn(),
  getEspProvider: vi.fn(),
  addContact: vi.fn(),
  applyTag: vi.fn(),
  updateContact: vi.fn(),
  getContact: vi.fn(),
  removeTag: vi.fn(),
  logError: vi.fn(),
  BeehiivProvider: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    cfpSubmission: { findUnique: mocks.cfpFindUnique },
    eventIntegration: { findUnique: mocks.integrationFindUnique },
  },
}));

vi.mock("@/lib/site-integration-settings", () => ({
  resolveEspBinding: mocks.resolveEspBinding,
}));

vi.mock("@/lib/esp/index", () => ({
  getEspProvider: mocks.getEspProvider,
}));

vi.mock("@/lib/esp/providers/beehiiv", () => ({
  BeehiivProvider: mocks.BeehiivProvider,
}));

vi.mock("@/lib/logger", () => ({
  createLogger: () => ({
    error: mocks.logError,
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    appError: vi.fn(),
  }),
}));

import { subscribeCfpSubmitterToEsp } from "../../src/lib/esp/cfp-submission-subscribe";

const START = new Date("2027-04-18T16:00:00.000Z");
const DEFAULT_TAG = "2027 Speaker Submissions";

function submission() {
  return {
    id: "sub_1",
    email: "ada@example.com",
    firstName: "Ada",
    lastName: "Lovelace",
    organization: "Analytical Engines",
    jobTitle: "Mathematician",
    event: {
      id: "evt_1",
      slug: "example-conf-2027",
      name: "Example Conf 2027",
      startDate: START,
      timezone: "America/New_York",
      espProvider: "BEEHIIV",
      espListId: "pub_1",
      espEnabled: true,
    },
  };
}

function beehiivBinding() {
  return { espEnabled: true, espProvider: "BEEHIIV", espListId: "pub_1" };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cfpFindUnique.mockResolvedValue(submission());
  mocks.integrationFindUnique.mockResolvedValue(null);
  mocks.resolveEspBinding.mockResolvedValue(beehiivBinding());
  mocks.getContact.mockResolvedValue(null);
  mocks.addContact.mockResolvedValue({ externalId: "ext_new", email: "ada@example.com" });
  mocks.applyTag.mockResolvedValue(undefined);
  mocks.updateContact.mockResolvedValue({ externalId: "ext_9", email: "ada@example.com" });
  mocks.getEspProvider.mockResolvedValue({
    addContact: mocks.addContact,
    applyTag: mocks.applyTag,
    updateContact: mocks.updateContact,
    getContact: mocks.getContact,
    removeTag: mocks.removeTag,
  });
});

describe("parseCfpSubmissionTags", () => {
  it("trims, drops blanks, and de-duplicates an array of strings", () => {
    expect(parseCfpSubmissionTags(["  Alpha  ", "", "Alpha", "Beta"])).toEqual([
      "Alpha",
      "Beta",
    ]);
  });

  it("returns undefined for a non-array, an empty list, or a non-string entry", () => {
    expect(parseCfpSubmissionTags(undefined)).toBeUndefined();
    expect(parseCfpSubmissionTags("2027 Speaker Submissions")).toBeUndefined();
    expect(parseCfpSubmissionTags({ tag: "nope" })).toBeUndefined();
    expect(parseCfpSubmissionTags([])).toBeUndefined();
    expect(parseCfpSubmissionTags(["   "])).toBeUndefined();
    expect(parseCfpSubmissionTags(["Alpha", 1])).toBeUndefined();
  });
});

describe("defaultCfpSubmissionTags", () => {
  it("uses the event start year in the event timezone", () => {
    expect(defaultCfpSubmissionTags(START, "America/New_York")).toEqual([DEFAULT_TAG]);
    // 2027-01-01 04:59Z is still 2026-12-31 in New York (EST, UTC-5).
    expect(
      defaultCfpSubmissionTags(new Date("2027-01-01T04:59:00.000Z"), "America/New_York"),
    ).toEqual(["2026 Speaker Submissions"]);
    expect(
      defaultCfpSubmissionTags(new Date("2027-01-01T05:00:00.000Z"), "America/New_York"),
    ).toEqual(["2027 Speaker Submissions"]);
  });

  it("falls back to the UTC year when the timezone is not a real zone", () => {
    expect(
      defaultCfpSubmissionTags(new Date("2027-01-01T00:30:00.000Z"), "Not/AZone"),
    ).toEqual(["2027 Speaker Submissions"]);
  });
});

describe("subscribeCfpSubmitterToEsp", () => {
  it("adds a new subscriber when the submission email matches a verified account email in a different case", async () => {
    const result = await subscribeCfpSubmitterToEsp({
      submissionId: "sub_1",
      verifiedAccountEmails: ["Ada@Example.com"],
    });

    expect(result).toEqual({ status: "pushed" });
    expect(mocks.getEspProvider).toHaveBeenCalledTimes(1);
    expect(mocks.getEspProvider).toHaveBeenCalledWith("BEEHIIV", "pub_1");
    expect(mocks.addContact).toHaveBeenCalledTimes(1);
    expect(mocks.addContact).toHaveBeenCalledWith({
      email: "ada@example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      organization: "Analytical Engines",
      jobTitle: "Mathematician",
      eventSlug: "example-conf-2027",
      tags: [DEFAULT_TAG],
    });
    expect(mocks.applyTag).not.toHaveBeenCalled();
    expect(mocks.updateContact).not.toHaveBeenCalled();
  });

  it("skips someone else's email without constructing a provider or calling Beehiiv", async () => {
    mocks.cfpFindUnique.mockResolvedValue({
      ...submission(),
      email: "victim@example.com",
    });

    const result = await subscribeCfpSubmitterToEsp({
      submissionId: "sub_1",
      verifiedAccountEmails: ["Ada@Example.com"],
    });

    expect(result).toEqual({
      status: "skipped",
      reason: "submission email is not a verified email of the submitting account",
    });
    expect(mocks.resolveEspBinding).not.toHaveBeenCalled();
    expect(mocks.getEspProvider).not.toHaveBeenCalled();
    expect(mocks.BeehiivProvider).not.toHaveBeenCalled();
    expect(mocks.getContact).not.toHaveBeenCalled();
    expect(mocks.addContact).not.toHaveBeenCalled();
    expect(mocks.applyTag).not.toHaveBeenCalled();
    expect(mocks.logError).not.toHaveBeenCalled();
    expect(inspect(mocks.logError.mock.calls, { depth: null })).not.toContain(
      "victim@example.com",
    );
  });

  it("skips when the verified account email list is empty or absent", async () => {
    const reason = "submission email is not a verified email of the submitting account";

    await expect(
      subscribeCfpSubmitterToEsp({
        submissionId: "sub_1",
        verifiedAccountEmails: [],
      }),
    ).resolves.toEqual({ status: "skipped", reason });

    await expect(
      subscribeCfpSubmitterToEsp({ submissionId: "sub_1" }),
    ).resolves.toEqual({ status: "skipped", reason });

    expect(mocks.resolveEspBinding).not.toHaveBeenCalled();
    expect(mocks.getEspProvider).not.toHaveBeenCalled();
    expect(mocks.getContact).not.toHaveBeenCalled();
    expect(mocks.addContact).not.toHaveBeenCalled();
    expect(mocks.logError).not.toHaveBeenCalled();
  });

  it("applyTag's each configured tag on an existing subscriber when the email matches the account", async () => {
    mocks.integrationFindUnique.mockResolvedValue({
      config: { cfpSubmissionTags: ["  Reviewers  ", "Reviewers", "Alumni"] },
    });
    mocks.getContact.mockResolvedValue({
      externalId: "ext_9",
      email: "ada@example.com",
      tags: ["already-there"],
      customFields: {},
    });

    const result = await subscribeCfpSubmitterToEsp({
      submissionId: "sub_1",
      verifiedAccountEmails: ["Ada@Example.com"],
    });

    expect(result).toEqual({ status: "tagged-existing" });
    expect(mocks.addContact).not.toHaveBeenCalled();
    expect(mocks.updateContact).not.toHaveBeenCalled();
    expect(mocks.applyTag).toHaveBeenCalledTimes(2);
    expect(mocks.applyTag).toHaveBeenNthCalledWith(1, "ext_9", "Reviewers");
    expect(mocks.applyTag).toHaveBeenNthCalledWith(2, "ext_9", "Alumni");
  });

  it("uses configured tags instead of the year default for a new subscriber", async () => {
    mocks.integrationFindUnique.mockResolvedValue({
      config: { cfpSubmissionTags: ["CFP 2027", "Speakers"] },
    });

    const result = await subscribeCfpSubmitterToEsp({
      submissionId: "sub_1",
      verifiedAccountEmails: ["Ada@Example.com"],
    });

    expect(result.status).toBe("pushed");
    expect(mocks.addContact).toHaveBeenCalledWith(
      expect.objectContaining({ tags: ["CFP 2027", "Speakers"] }),
    );
  });

  it("keeps the year default when stored tags are malformed", async () => {
    mocks.integrationFindUnique.mockResolvedValue({
      config: { cfpSubmissionTags: { tag: "not-a-list" } },
    });

    const result = await subscribeCfpSubmitterToEsp({
      submissionId: "sub_1",
      verifiedAccountEmails: ["Ada@Example.com"],
    });

    expect(result.status).toBe("pushed");
    expect(mocks.addContact).toHaveBeenCalledWith(
      expect.objectContaining({ tags: [DEFAULT_TAG] }),
    );
  });

  it("skips a non-Beehiiv binding without constructing a provider", async () => {
    mocks.resolveEspBinding.mockResolvedValue({
      espEnabled: true,
      espProvider: "KIT",
      espListId: "list_kit",
    });

    const result = await subscribeCfpSubmitterToEsp({
      submissionId: "sub_1",
      verifiedAccountEmails: ["Ada@Example.com"],
    });

    expect(result).toEqual({
      status: "skipped",
      reason: "ESP provider is not Beehiiv",
    });
    expect(mocks.getEspProvider).not.toHaveBeenCalled();
    expect(mocks.BeehiivProvider).not.toHaveBeenCalled();
    expect(mocks.addContact).not.toHaveBeenCalled();
    expect(mocks.applyTag).not.toHaveBeenCalled();
  });

  it("skips when Beehiiv is disabled or the provider cannot be built", async () => {
    mocks.resolveEspBinding.mockResolvedValue({
      espEnabled: false,
      espProvider: "BEEHIIV",
      espListId: "pub_1",
    });

    await expect(subscribeCfpSubmitterToEsp({
      submissionId: "sub_1",
      verifiedAccountEmails: ["Ada@Example.com"],
    })).resolves.toEqual({
      status: "skipped",
      reason: "ESP not configured",
    });
    expect(mocks.getEspProvider).not.toHaveBeenCalled();

    mocks.resolveEspBinding.mockResolvedValue(beehiivBinding());
    mocks.getEspProvider.mockResolvedValue(null);
    await expect(subscribeCfpSubmitterToEsp({
      submissionId: "sub_1",
      verifiedAccountEmails: ["Ada@Example.com"],
    })).resolves.toEqual({
      status: "skipped",
      reason: "ESP provider not available",
    });
    expect(mocks.addContact).not.toHaveBeenCalled();
  });

  it("returns failed and does not throw when the provider throws", async () => {
    mocks.getContact.mockRejectedValue(new Error("Bearer sk_secret_123 token=abc"));

    const result = await subscribeCfpSubmitterToEsp({
      submissionId: "sub_1",
      verifiedAccountEmails: ["Ada@Example.com"],
    });
    expect(result).toEqual({ status: "failed", reason: "Error" });
    expect(result.reason ?? "").not.toContain("sk_secret_123");
    expect(result.reason ?? "").not.toContain("token=abc");
    expect(mocks.logError).toHaveBeenCalledTimes(1);
    // inspect, not JSON.stringify: JSON.stringify(new Error(...)) is "{}".
    const logged = inspect(mocks.logError.mock.calls, { depth: null });
    expect(logged).not.toContain("sk_secret_123");
    expect(logged).not.toContain("token=abc");
    expect(mocks.logError).toHaveBeenCalledWith(
      "Failed to subscribe CFP submitter to ESP",
      "Error",
      { eventSlug: "example-conf-2027", submissionId: "sub_1" },
    );
  });
});
