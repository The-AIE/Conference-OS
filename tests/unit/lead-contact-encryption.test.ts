/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1120 Lead contact PII at rest: seal through the real capture write
 * path, open on every sponsor-facing read, CRM match after decrypt,
 * idempotent backfill, and dual-read of legacy plaintext.
 *
 * Each case below is written to fail against the pre-#1120 unencrypted
 * write path (plaintext stored; no open; CRM would match ciphertext).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, randomBytes: vi.fn(actual.randomBytes) };
});

const mocks = vi.hoisted(() => ({
  eventSponsorFindFirst: vi.fn(),
  boothStaffTokenCreate: vi.fn(),
  boothStaffTokenFindFirst: vi.fn(),
  boothStaffTokenFindUnique: vi.fn(),
  boothStaffTokenUpdate: vi.fn(),
  boothStaffTokenUpdateMany: vi.fn(),
  boothStaffTokenFindMany: vi.fn(),
  leadCreate: vi.fn(),
  leadFindUnique: vi.fn(),
  leadFindFirst: vi.fn(),
  leadFindMany: vi.fn(),
  leadCount: vi.fn(),
  crmContactFindUnique: vi.fn(),
  crmContactFindMany: vi.fn(),
  organizationFindFirst: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    eventSponsor: {
      findFirst: mocks.eventSponsorFindFirst,
    },
    boothStaffToken: {
      create: mocks.boothStaffTokenCreate,
      findFirst: mocks.boothStaffTokenFindFirst,
      findUnique: mocks.boothStaffTokenFindUnique,
      update: mocks.boothStaffTokenUpdate,
      updateMany: mocks.boothStaffTokenUpdateMany,
      findMany: mocks.boothStaffTokenFindMany,
    },
    lead: {
      create: mocks.leadCreate,
      findUnique: mocks.leadFindUnique,
      findFirst: mocks.leadFindFirst,
      findMany: mocks.leadFindMany,
      count: mocks.leadCount,
    },
    crmContact: {
      findUnique: mocks.crmContactFindUnique,
      findMany: mocks.crmContactFindMany,
    },
    organization: {
      findFirst: mocks.organizationFindFirst,
    },
  },
}));

vi.mock("@/lib/logger", () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

import {
  SECRETS_ENCRYPTION_PREFIX,
  FIELD_AAD,
  bindLeadFieldAad,
  isEncryptedSecret,
  openField,
} from "@/lib/field-encryption";
import {
  ALLOW_PLAINTEXT_PII_DEV,
  isUntrustedCiphertextInput,
  leadContactContainsCiphertextInput,
  openLeadCompanyName,
  openLeadEmail,
  openLeadFirstName,
  openLeadJobTitle,
  openLeadLastName,
  sealLeadCompanyName,
  sealLeadContactFields,
  sealLeadEmail,
  sealLeadFirstName,
  sealLeadJobTitle,
  sealLeadLastName,
  withOpenedLeadContactFields,
} from "@/lib/lead-contact-encryption";
import * as secretsEncryption from "@/lib/secrets-encryption";
import {
  captureBoothLead,
  getLeadForEventSponsor,
  listLeadsForEventSponsor,
} from "@/lib/booth-lead-capture";
import { getLeadEnrichmentForSponsor } from "@/lib/crm/enrichment";
import { planCell } from "../../scripts/backfill-field-encryption";

const NOW = new Date("2026-08-09T12:00:00.000Z");
const FUTURE = new Date("2026-08-10T12:00:00.000Z");
const RAW_TOKEN = "A".repeat(43);
const DEVICE_A = "device-fingerprint-aaaa";
const IDEMPOTENCY_KEY = "550e8400-e29b-41d4-a716-446655440000";
const EVENT_TENANT = "event_1";
const SPONSOR_ID = "sponsor_1";
const OTHER_SPONSOR_ID = "sponsor_other";

const CONTACT = {
  firstName: "SyntheticAttendeeGivenName",
  lastName: "SyntheticAttendeeFamilyName",
  email: "ada@example.com",
  companyName: "Analytical Engines",
  jobTitle: "Engineer",
} as const;

type StoredLead = {
  id: string;
  eventSponsorId: string;
  source: "BOOTH_SCAN";
  capturedAt: Date;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  companyName: string | null;
  jobTitle: string | null;
  capturedByTokenId: string;
  idempotencyKey: string;
  eventSponsor: { eventId: string };
};

function setTestKey(bytes = randomBytes(32)): void {
  process.env.SECRETS_ENCRYPTION_KEY = bytes.toString("base64");
}

function armCaptureAuth(): void {
  mocks.boothStaffTokenFindUnique.mockResolvedValue({
    id: "tok_1",
    eventSponsorId: "sponsor_1",
    deviceFingerprint: null,
    expiresAt: FUTURE,
    revokedAt: null,
    eventSponsor: { eventId: EVENT_TENANT },
  });
  mocks.boothStaffTokenUpdateMany.mockResolvedValue({ count: 1 });
}

function bindStoredLeadEcho(): { stored: { current: StoredLead | null } } {
  const stored: { current: StoredLead | null } = { current: null };
  mocks.leadCreate.mockImplementation(
    async (args: {
      data: {
        eventSponsor: { connect: { id: string } };
        capturedByToken: { connect: { id: string } };
        source: "BOOTH_SCAN";
        capturedAt: Date;
        firstName: string | null;
        lastName: string | null;
        email: string | null;
        companyName: string | null;
        jobTitle: string | null;
        idempotencyKey: string;
      };
    }) => {
      const row: StoredLead = {
        id: "lead_1",
        eventSponsorId: args.data.eventSponsor.connect.id,
        source: args.data.source,
        capturedAt: args.data.capturedAt,
        firstName: args.data.firstName,
        lastName: args.data.lastName,
        email: args.data.email,
        companyName: args.data.companyName,
        jobTitle: args.data.jobTitle,
        capturedByTokenId: args.data.capturedByToken.connect.id,
        idempotencyKey: args.data.idempotencyKey,
        eventSponsor: { eventId: EVENT_TENANT },
      };
      stored.current = row;
      return row;
    },
  );
  mocks.leadFindFirst.mockImplementation(async () => stored.current);
  mocks.leadFindMany.mockImplementation(async () =>
    stored.current ? [stored.current] : [],
  );
  mocks.leadCount.mockImplementation(async () => (stored.current ? 1 : 0));
  return { stored };
}

describe("lead contact field encryption (#1120)", () => {
  const original = process.env.SECRETS_ENCRYPTION_KEY;
  const originalPlaintextDev = process.env[ALLOW_PLAINTEXT_PII_DEV];
  const originalVercelEnv = process.env.VERCEL_ENV;
  const originalNextPublicAppEnv = process.env.NEXT_PUBLIC_APP_ENV;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.SECRETS_ENCRYPTION_KEY;
    delete process.env[ALLOW_PLAINTEXT_PII_DEV];
    delete process.env.VERCEL_ENV;
    delete process.env.NEXT_PUBLIC_APP_ENV;
  });

  afterEach(() => {
    if (original === undefined) {
      delete process.env.SECRETS_ENCRYPTION_KEY;
    } else {
      process.env.SECRETS_ENCRYPTION_KEY = original;
    }
    if (originalPlaintextDev === undefined) {
      delete process.env[ALLOW_PLAINTEXT_PII_DEV];
    } else {
      process.env[ALLOW_PLAINTEXT_PII_DEV] = originalPlaintextDev;
    }
    if (originalVercelEnv === undefined) {
      delete process.env.VERCEL_ENV;
    } else {
      process.env.VERCEL_ENV = originalVercelEnv;
    }
    if (originalNextPublicAppEnv === undefined) {
      delete process.env.NEXT_PUBLIC_APP_ENV;
    } else {
      process.env.NEXT_PUBLIC_APP_ENV = originalNextPublicAppEnv;
    }
  });

  describe("module (mirrors event-sponsor-contract-encryption)", () => {
    it("uses fresh encryption randomness for repeated contact values (#528)", () => {
      setTestKey();
      const first = sealLeadFirstName(CONTACT.firstName, SPONSOR_ID);
      const second = sealLeadFirstName(CONTACT.firstName, SPONSOR_ID);
      expect(first).not.toBe(second);
      expect(openLeadFirstName(first, SPONSOR_ID)).toBe(CONTACT.firstName);
      expect(openLeadFirstName(second, SPONSOR_ID)).toBe(CONTACT.firstName);
    });

    it("seals each field under its own AAD and dual-reads them open", () => {
      setTestKey();
      const sealed = sealLeadContactFields({ ...CONTACT }, SPONSOR_ID);
      expect(isEncryptedSecret(sealed.firstName!)).toBe(true);
      expect(isEncryptedSecret(sealed.lastName!)).toBe(true);
      expect(isEncryptedSecret(sealed.email!)).toBe(true);
      expect(isEncryptedSecret(sealed.companyName!)).toBe(true);
      expect(isEncryptedSecret(sealed.jobTitle!)).toBe(true);
      expect(sealed.email).not.toContain("ada@example.com");
      expect(sealed.firstName).not.toContain("SyntheticAttendeeGivenName");

      const opened = withOpenedLeadContactFields(sealed, SPONSOR_ID);
      expect(opened).toEqual(CONTACT);

      expect(openLeadFirstName(sealed.firstName, SPONSOR_ID)).toBe(
        CONTACT.firstName,
      );
      expect(openLeadLastName(sealed.lastName, SPONSOR_ID)).toBe(
        CONTACT.lastName,
      );
      expect(openLeadEmail(sealed.email, SPONSOR_ID)).toBe(CONTACT.email);
      expect(openLeadCompanyName(sealed.companyName, SPONSOR_ID)).toBe(
        CONTACT.companyName,
      );
      expect(openLeadJobTitle(sealed.jobTitle, SPONSOR_ID)).toBe(
        CONTACT.jobTitle,
      );
    });

    it("does not open a field under a sibling Lead AAD", () => {
      setTestKey();
      const sealedEmail = sealLeadEmail(CONTACT.email, SPONSOR_ID);
      expect(() =>
        openField(
          sealedEmail,
          bindLeadFieldAad(FIELD_AAD.LEAD_FIRST_NAME, SPONSOR_ID),
        ),
      ).toThrow();
      expect(openLeadEmail(sealedEmail, SPONSOR_ID)).toBe(CONTACT.email);
    });

    it("does not decrypt same field + same event under a different sponsor", () => {
      setTestKey();
      const sealed = sealLeadFirstName(CONTACT.firstName, SPONSOR_ID);
      expect(openLeadFirstName(sealed, SPONSOR_ID)).toBe(CONTACT.firstName);
      expect(() => openLeadFirstName(sealed, OTHER_SPONSOR_ID)).toThrow();
      expect(() =>
        openField(
          sealed,
          bindLeadFieldAad(FIELD_AAD.LEAD_FIRST_NAME, OTHER_SPONSOR_ID),
        ),
      ).toThrow();
    });

    it("stores plaintext when encryption key is unset (local/dev dual-write)", () => {
      // Finding 3: PII writes fail closed without a key; plaintext only
      // under ALLOW_PLAINTEXT_PII_DEV=1 (never ALLOW_MISSING_SECRETS_ENCRYPTION_KEY).
      expect(() =>
        sealLeadFirstName(CONTACT.firstName, SPONSOR_ID),
      ).toThrow(/SECRETS_ENCRYPTION_KEY/);

      const previousMissingKey = process.env.ALLOW_MISSING_SECRETS_ENCRYPTION_KEY;
      process.env.ALLOW_MISSING_SECRETS_ENCRYPTION_KEY = "1";
      expect(() =>
        sealLeadFirstName(CONTACT.firstName, SPONSOR_ID),
      ).toThrow(/SECRETS_ENCRYPTION_KEY/);
      if (previousMissingKey === undefined) {
        delete process.env.ALLOW_MISSING_SECRETS_ENCRYPTION_KEY;
      } else {
        process.env.ALLOW_MISSING_SECRETS_ENCRYPTION_KEY = previousMissingKey;
      }

      process.env[ALLOW_PLAINTEXT_PII_DEV] = "1";
      const stored = sealLeadFirstName(CONTACT.firstName, SPONSOR_ID);
      expect(stored).toBe(CONTACT.firstName);
      expect(isEncryptedSecret(stored!)).toBe(false);
      expect(openLeadFirstName(stored, SPONSOR_ID)).toBe(CONTACT.firstName);
    });

    it("ignores ALLOW_PLAINTEXT_PII_DEV when VERCEL_ENV is production", () => {
      delete process.env.SECRETS_ENCRYPTION_KEY;
      process.env[ALLOW_PLAINTEXT_PII_DEV] = "1";
      process.env.VERCEL_ENV = "production";
      expect(() =>
        sealLeadFirstName(CONTACT.firstName, SPONSOR_ID),
      ).toThrow(/SECRETS_ENCRYPTION_KEY/);
    });

    it("ignores ALLOW_PLAINTEXT_PII_DEV when NEXT_PUBLIC_APP_ENV is production", () => {
      delete process.env.SECRETS_ENCRYPTION_KEY;
      process.env[ALLOW_PLAINTEXT_PII_DEV] = "1";
      process.env.NEXT_PUBLIC_APP_ENV = "production";
      expect(() =>
        sealLeadFirstName(CONTACT.firstName, SPONSOR_ID),
      ).toThrow(/SECRETS_ENCRYPTION_KEY/);
    });

    it("never seals null or empty string", () => {
      setTestKey();
      expect(sealLeadEmail(null, SPONSOR_ID)).toBeNull();
      expect(sealLeadEmail(undefined, SPONSOR_ID)).toBeNull();
      expect(sealLeadEmail("", SPONSOR_ID)).toBe("");
      expect(openLeadEmail(null, SPONSOR_ID)).toBeNull();
      expect(openLeadEmail("", SPONSOR_ID)).toBe("");
    });

    it("never takes the ciphertext re-encrypt path for untrusted input (finding 1)", () => {
      setTestKey();
      const victimPlain = "VictimSecretName";
      const leaked = sealLeadFirstName(victimPlain, SPONSOR_ID)!;
      expect(isEncryptedSecret(leaked)).toBe(true);

      const decryptSpy = vi.spyOn(secretsEncryption, "decryptSecret");
      const resealed = sealLeadFirstName(leaked, SPONSOR_ID)!;
      expect(decryptSpy).not.toHaveBeenCalled();
      decryptSpy.mockRestore();

      // encryptField treats the leaked blob as the plaintext payload.
      expect(openLeadFirstName(resealed, SPONSOR_ID)).toBe(leaked);
      expect(openLeadFirstName(resealed, SPONSOR_ID)).not.toBe(victimPlain);
      expect(resealed).not.toBe(leaked);
    });
  });

  describe("a. sealed at rest through the real capture write path", () => {
    it("stores enc:v1: for all five contact columns on prisma.lead.create", async () => {
      setTestKey(Buffer.alloc(32, 7));
      // Fixed test-only key/IVs keep random base64 from spelling a short name.
      // The real AES-GCM write path and every at-rest assertion remain active.
      for (let byte = 1; byte <= 5; byte++) {
        vi.mocked(randomBytes).mockImplementationOnce(
          ((size: number) => Buffer.alloc(size, byte)) as typeof randomBytes,
        );
      }
      armCaptureAuth();
      const { stored } = bindStoredLeadEcho();

      const result = await captureBoothLead({
        rawToken: RAW_TOKEN,
        deviceFingerprint: DEVICE_A,
        idempotencyKey: IDEMPOTENCY_KEY,
        contact: { ...CONTACT },
        now: NOW,
      });

      expect(result.ok).toBe(true);
      expect(stored.current).not.toBeNull();
      const row = stored.current!;
      for (const column of [
        "firstName",
        "lastName",
        "email",
        "companyName",
        "jobTitle",
      ] as const) {
        const value = row[column];
        expect(value, column).toBeTruthy();
        expect(String(value).startsWith(SECRETS_ENCRYPTION_PREFIX), column).toBe(
          true,
        );
        expect(isEncryptedSecret(value), column).toBe(true);
      }
      expect(row.email).not.toContain("ada@example.com");
      expect(row.firstName).not.toContain("SyntheticAttendeeGivenName");
      expect(row.lastName).not.toContain("SyntheticAttendeeFamilyName");
      expect(row.companyName).not.toContain("Analytical");
      expect(row.jobTitle).not.toContain("Engineer");
    });
  });

  describe("b. round-trip: sponsor-facing reads return plaintext", () => {
    it("capture / get / list return the original contact values", async () => {
      setTestKey();
      armCaptureAuth();
      const { stored } = bindStoredLeadEcho();

      const captured = await captureBoothLead({
        rawToken: RAW_TOKEN,
        deviceFingerprint: DEVICE_A,
        idempotencyKey: IDEMPOTENCY_KEY,
        contact: { ...CONTACT },
        now: NOW,
      });
      expect(captured.ok).toBe(true);
      if (!captured.ok) return;
      expect(captured.lead.firstName).toBe(CONTACT.firstName);
      expect(captured.lead.lastName).toBe(CONTACT.lastName);
      expect(captured.lead.email).toBe(CONTACT.email);
      expect(captured.lead.companyName).toBe(CONTACT.companyName);
      expect(captured.lead.jobTitle).toBe(CONTACT.jobTitle);

      const fetched = await getLeadForEventSponsor({
        leadId: "lead_1",
        eventSponsorId: "sponsor_1",
      });
      expect(fetched).not.toBeNull();
      expect(fetched!.firstName).toBe(CONTACT.firstName);
      expect(fetched!.email).toBe(CONTACT.email);
      expect(fetched!.companyName).toBe(CONTACT.companyName);

      const listed = await listLeadsForEventSponsor("sponsor_1");
      expect(listed.leads).toHaveLength(1);
      expect(listed.leads[0]).toMatchObject(CONTACT);

      // At-rest row is still ciphertext — the read helpers opened it.
      expect(stored.current!.email?.startsWith(SECRETS_ENCRYPTION_PREFIX)).toBe(
        true,
      );
    });
  });

  describe("c. normalization survives the seal", () => {
    it("decrypts a mixed-case padded email to the normalized form", async () => {
      setTestKey();
      armCaptureAuth();
      const { stored } = bindStoredLeadEcho();

      const captured = await captureBoothLead({
        rawToken: RAW_TOKEN,
        deviceFingerprint: DEVICE_A,
        idempotencyKey: IDEMPOTENCY_KEY,
        contact: {
          ...CONTACT,
          email: " Mixed.Case@Example.COM ",
        },
        now: NOW,
      });

      expect(captured.ok).toBe(true);
      if (!captured.ok) return;
      expect(captured.lead.email).toBe("mixed.case@example.com");
      expect(stored.current!.email?.startsWith(SECRETS_ENCRYPTION_PREFIX)).toBe(
        true,
      );
      expect(stored.current!.email).not.toContain("Mixed.Case");
      expect(stored.current!.email).not.toContain("mixed.case@example.com");
      expect(openLeadEmail(stored.current!.email, SPONSOR_ID)).toBe(
        "mixed.case@example.com",
      );
    });
  });

  describe("d. CRM matching still resolves after encryption", () => {
    it("matches a sealed lead email to CrmContact.email", async () => {
      setTestKey();
      armCaptureAuth();
      bindStoredLeadEcho();

      const captured = await captureBoothLead({
        rawToken: RAW_TOKEN,
        deviceFingerprint: DEVICE_A,
        idempotencyKey: IDEMPOTENCY_KEY,
        contact: {
          ...CONTACT,
          email: " Mixed.Case@Example.COM ",
        },
        now: NOW,
      });
      expect(captured.ok).toBe(true);

      mocks.organizationFindFirst.mockResolvedValueOnce({ id: "org_1" });
      mocks.crmContactFindUnique.mockResolvedValueOnce({
        id: "contact_1",
        email: "mixed.case@example.com",
        firstName: "SyntheticAttendeeGivenName",
        lastName: "SyntheticAttendeeFamilyName",
        companyName: "Analytical Engines Inc",
        jobTitle: "Engineer",
        phone: null,
        enrichment: {
          companyName: "Analytical Engines Incorporated",
          jobTitle: "Senior Engineer",
          linkedInUrl: null,
          companySize: null,
          industry: null,
          provider: "fixture",
          fetchedAt: NOW,
          confidence: 0.5,
        },
      });

      const enrichment = await getLeadEnrichmentForSponsor({
        leadId: "lead_1",
        eventSponsorId: "sponsor_1",
      });

      expect(enrichment.ok).toBe(true);
      if (!enrichment.ok) return;
      expect(enrichment.status).toBe("enriched");
      expect(enrichment.lead.email).toBe("mixed.case@example.com");
      expect(mocks.crmContactFindUnique).toHaveBeenCalledWith({
        where: {
          organizationId_email: {
            organizationId: "org_1",
            email: "mixed.case@example.com",
          },
        },
        select: expect.any(Object),
      });
      const lookupEmail =
        mocks.crmContactFindUnique.mock.calls[0]?.[0]?.where
          ?.organizationId_email?.email;
      expect(lookupEmail).toBe("mixed.case@example.com");
      expect(String(lookupEmail).startsWith(SECRETS_ENCRYPTION_PREFIX)).toBe(
        false,
      );
    });
  });

  describe("e. backfill is idempotent", () => {
    it("seals plaintext once; a second plan leaves the sealed value untouched", () => {
      setTestKey();
      const columns = [
        { aad: FIELD_AAD.LEAD_FIRST_NAME, plain: CONTACT.firstName },
        { aad: FIELD_AAD.LEAD_LAST_NAME, plain: CONTACT.lastName },
        { aad: FIELD_AAD.LEAD_EMAIL, plain: CONTACT.email },
        { aad: FIELD_AAD.LEAD_COMPANY_NAME, plain: CONTACT.companyName },
        { aad: FIELD_AAD.LEAD_JOB_TITLE, plain: CONTACT.jobTitle },
      ];

      for (const { aad, plain } of columns) {
        const boundAad = bindLeadFieldAad(aad, SPONSOR_ID);
        const first = planCell(plain, boundAad);
        expect(first.action).toBe("seal");
        if (first.action !== "seal") return;
        expect(first.sealed.startsWith(SECRETS_ENCRYPTION_PREFIX)).toBe(true);
        expect(first.sealed.split(SECRETS_ENCRYPTION_PREFIX)).toHaveLength(2);
        expect(openField(first.sealed, boundAad)).toBe(plain);

        const second = planCell(first.sealed, boundAad);
        expect(second).toEqual({ action: "skip-already-sealed" });
        expect(openField(first.sealed, boundAad)).toBe(plain);
      }
    });
  });

  describe("f. legacy plaintext rows stay readable", () => {
    it("get and list pass through unsealed Lead contact fields", async () => {
      setTestKey();
      const legacy: StoredLead = {
        id: "lead_legacy",
        eventSponsorId: "sponsor_1",
        source: "BOOTH_SCAN",
        capturedAt: NOW,
        firstName: CONTACT.firstName,
        lastName: CONTACT.lastName,
        email: CONTACT.email,
        companyName: CONTACT.companyName,
        jobTitle: CONTACT.jobTitle,
        capturedByTokenId: "tok_1",
        idempotencyKey: IDEMPOTENCY_KEY,
        eventSponsor: { eventId: EVENT_TENANT },
      };
      mocks.leadFindFirst.mockResolvedValueOnce(legacy);
      mocks.leadFindMany.mockResolvedValueOnce([legacy]);
      mocks.leadCount.mockResolvedValueOnce(1);

      const fetched = await getLeadForEventSponsor({
        leadId: "lead_legacy",
        eventSponsorId: "sponsor_1",
      });
      expect(fetched).toMatchObject(CONTACT);

      const listed = await listLeadsForEventSponsor("sponsor_1");
      expect(listed.leads[0]).toMatchObject(CONTACT);
    });
  });

  describe("finding 1 — capture rejects ciphertext contact input", () => {
    it("rejects a valid enc:v1: firstName and never decrypts it", async () => {
      setTestKey();
      armCaptureAuth();
      const { stored } = bindStoredLeadEcho();

      const victimPlain = "VictimSecretName";
      const leaked = sealLeadFirstName(victimPlain, SPONSOR_ID)!;
      expect(isEncryptedSecret(leaked)).toBe(true);
      expect(isUntrustedCiphertextInput(leaked)).toBe(true);
      expect(
        leadContactContainsCiphertextInput({ firstName: leaked }),
      ).toBe(true);

      const decryptSpy = vi.spyOn(secretsEncryption, "decryptSecret");
      const result = await captureBoothLead({
        rawToken: RAW_TOKEN,
        deviceFingerprint: DEVICE_A,
        idempotencyKey: IDEMPOTENCY_KEY,
        contact: { firstName: leaked },
        now: NOW,
      });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.status).toBe(400);
      expect(result.error).toMatch(/invalid contact field/i);
      expect(decryptSpy).not.toHaveBeenCalled();
      decryptSpy.mockRestore();

      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain(victimPlain);
      expect(serialized).not.toContain(leaked);
      expect(stored.current).toBeNull();
      expect(mocks.leadCreate).not.toHaveBeenCalled();
      expect(mocks.boothStaffTokenFindUnique).not.toHaveBeenCalled();
    });

    it("seals and opens a normal firstName through capture", async () => {
      setTestKey();
      armCaptureAuth();
      const { stored } = bindStoredLeadEcho();

      const captured = await captureBoothLead({
        rawToken: RAW_TOKEN,
        deviceFingerprint: DEVICE_A,
        idempotencyKey: IDEMPOTENCY_KEY,
        contact: { firstName: CONTACT.firstName },
        now: NOW,
      });

      expect(captured.ok).toBe(true);
      if (!captured.ok) return;
      expect(captured.lead.firstName).toBe(CONTACT.firstName);
      expect(stored.current!.firstName?.startsWith(SECRETS_ENCRYPTION_PREFIX)).toBe(
        true,
      );
      expect(stored.current!.firstName).not.toContain(CONTACT.firstName);
      expect(openLeadFirstName(stored.current!.firstName, SPONSOR_ID)).toBe(
        CONTACT.firstName,
      );
    });
  });
});
