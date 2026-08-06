/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import {
  SECRETS_ENCRYPTION_PREFIX,
  isEncryptedSecret,
} from "@/lib/field-encryption";
import {
  openEventSponsorContractUrl,
  sealEventSponsorContractUrl,
  withOpenedEventSponsorContractUrl,
} from "@/lib/event-sponsor-contract-encryption";

function setTestKey(bytes = randomBytes(32)): void {
  process.env.SECRETS_ENCRYPTION_KEY = bytes.toString("base64");
}

describe("event sponsor contract URL encryption (#95)", () => {
  const original = process.env.SECRETS_ENCRYPTION_KEY;
  const plainUrl =
    "https://contracts.example.com/signed/abc-private-path?token=secret";

  beforeEach(() => {
    delete process.env.SECRETS_ENCRYPTION_KEY;
  });

  afterEach(() => {
    if (original === undefined) {
      delete process.env.SECRETS_ENCRYPTION_KEY;
    } else {
      process.env.SECRETS_ENCRYPTION_KEY = original;
    }
  });

  it("seals contract URLs when key is set and dual-reads them open", () => {
    setTestKey();
    const sealed = sealEventSponsorContractUrl(plainUrl);
    expect(typeof sealed).toBe("string");
    expect(isEncryptedSecret(sealed!)).toBe(true);
    expect(sealed!.startsWith(SECRETS_ENCRYPTION_PREFIX)).toBe(true);
    expect(sealed).not.toContain("contracts.example.com");
    expect(sealed).not.toContain("secret");
    expect(openEventSponsorContractUrl(sealed)).toBe(plainUrl);
  });

  it("dual-reads legacy plaintext contract URLs", () => {
    setTestKey();
    expect(openEventSponsorContractUrl(plainUrl)).toBe(plainUrl);
  });

  it("never seals null or empty string", () => {
    setTestKey();
    expect(sealEventSponsorContractUrl(null)).toBeNull();
    expect(sealEventSponsorContractUrl(undefined)).toBeNull();
    expect(sealEventSponsorContractUrl("")).toBe("");
    expect(openEventSponsorContractUrl(null)).toBeNull();
    expect(openEventSponsorContractUrl("")).toBe("");
  });

  it("stores plaintext when encryption key is unset (local/dev dual-write)", () => {
    const stored = sealEventSponsorContractUrl(plainUrl);
    expect(stored).toBe(plainUrl);
    expect(isEncryptedSecret(stored!)).toBe(false);
    expect(openEventSponsorContractUrl(stored)).toBe(plainUrl);
  });

  it("withOpenedEventSponsorContractUrl opens only contractUrl", () => {
    setTestKey();
    const sealed = sealEventSponsorContractUrl(plainUrl)!;
    const opened = withOpenedEventSponsorContractUrl({
      id: "es_1",
      boothNumber: "A1",
      contractUrl: sealed,
    });
    expect(opened.id).toBe("es_1");
    expect(opened.boothNumber).toBe("A1");
    expect(opened.contractUrl).toBe(plainUrl);
  });
});
