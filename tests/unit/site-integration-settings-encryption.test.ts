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
  openSiteWebinarApiKey,
  sealSiteWebinarApiKey,
  webinarApiKeyStatus,
} from "@/lib/site-integration-settings-encryption";

function setTestKey(bytes = randomBytes(32)): void {
  process.env.SECRETS_ENCRYPTION_KEY = bytes.toString("base64");
}

describe("site webinar API key encryption (#658)", () => {
  const original = process.env.SECRETS_ENCRYPTION_KEY;
  const plainKey = "whsec_live_super_secret_webinar_key_99";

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

  it("seals webinar keys when key is set and dual-reads them open", () => {
    setTestKey();
    const sealed = sealSiteWebinarApiKey(plainKey);
    expect(typeof sealed).toBe("string");
    expect(isEncryptedSecret(sealed!)).toBe(true);
    expect(sealed!.startsWith(SECRETS_ENCRYPTION_PREFIX)).toBe(true);
    expect(sealed).not.toContain("whsec_live");
    expect(sealed).not.toContain("super_secret");
    expect(openSiteWebinarApiKey(sealed)).toBe(plainKey);
  });

  it("dual-reads legacy plaintext webinar keys", () => {
    setTestKey();
    expect(openSiteWebinarApiKey(plainKey)).toBe(plainKey);
  });

  it("never seals null or empty string", () => {
    setTestKey();
    expect(sealSiteWebinarApiKey(null)).toBeNull();
    expect(sealSiteWebinarApiKey(undefined)).toBeNull();
    expect(sealSiteWebinarApiKey("")).toBe("");
    expect(openSiteWebinarApiKey(null)).toBeNull();
    expect(openSiteWebinarApiKey("")).toBe("");
  });

  it("stores plaintext when encryption key is unset (local/dev dual-write)", () => {
    const stored = sealSiteWebinarApiKey(plainKey);
    expect(stored).toBe(plainKey);
    expect(isEncryptedSecret(stored!)).toBe(false);
    expect(openSiteWebinarApiKey(stored)).toBe(plainKey);
  });

  it("webinarApiKeyStatus never returns the full secret", () => {
    setTestKey();
    const sealed = sealSiteWebinarApiKey(plainKey)!;
    const status = webinarApiKeyStatus(sealed);
    expect(status.configured).toBe(true);
    expect(status.last4).toBe("y_99");
    expect(JSON.stringify(status)).not.toContain("whsec_live");
    expect(JSON.stringify(status)).not.toContain(plainKey);
  });

  it("webinarApiKeyStatus reports unconfigured for empty", () => {
    expect(webinarApiKeyStatus(null)).toEqual({
      configured: false,
      last4: null,
    });
    expect(webinarApiKeyStatus("")).toEqual({
      configured: false,
      last4: null,
    });
  });
});
