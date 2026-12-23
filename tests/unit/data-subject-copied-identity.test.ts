/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { erasureSuccessToast } from "@/app/(admin)/organizer/compliance/data-requests/erasure-toast";
import { expect, it, vi } from "vitest";
import { COPIED_IDENTITY_RETENTION_NOTE, isFixedRequestNote, anonymizeEmail, volunteerErasedAlias } from "@/lib/data-subject-rights/alias";
import { PII_EXEMPTIONS, PERSON_REFERENCE_EXEMPTIONS } from "@/lib/data-subject-rights/inventory";
import { copiedEmailMatches } from "@/lib/data-subject-rights/copied-identity";

it("pins the complete copied-identity retention explanation", () => {
  expect(COPIED_IDENTITY_RETENTION_NOTE).toBe("COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned parent were left unchanged and excluded from export. A parent link alone does not prove that these records belong to the subject.");
  const note = `Erasure completed after catalog verification. ${COPIED_IDENTITY_RETENTION_NOTE}`;
  expect(isFixedRequestNote(note)).toBe(true);
  expect(isFixedRequestNote(`${note} private`)).toBe(false);
  expect(isFixedRequestNote(note.replace("left unchanged", "erased"))).toBe(false);
});
it("requires an actual equal copied mailbox, including normalized case", () => {
  expect(copiedEmailMatches("Form@Example.invalid", "form@example.invalid")).toBe(true);
  for (const value of [null, undefined, "", " ", "purchaser@example.invalid"]) expect(copiedEmailMatches(value, "form@example.invalid")).toBe(false);
  expect(copiedEmailMatches("", "")).toBe(false);
});
it("declares browser telemetry as shared evidence rather than a person's owned record", () => {
  expect(PII_EXEMPTIONS.PageView).toContain("Browser-scoped telemetry can span multiple people on a shared device.");
  expect(PII_EXEMPTIONS.PageView).toContain("erasure and export leave the telemetry unchanged.");
  expect(PERSON_REFERENCE_EXEMPTIONS["EulaAcceptance.acceptedByClerkId"]).toContain("acceptedByEmail or the verified acceptedByClerkId");
});

it("pins the full copied-identity success toast without losing other retention reasons", () => {
  const result = { alreadyErased: false, registrationsUpdated: 1, volunteerProfilesUpdated: 0, volunteerBenefitGrantsUpdated: 0 };
  expect(erasureSuccessToast({ ...result, reason: "COPIED_IDENTITY_ROWS_RETAINED" })).toBe("Erasure completed. 1 registration(s), 0 volunteer profile(s), 0 volunteer benefit grant(s) anonymized. COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned parent were left unchanged and excluded from export. A parent link alone does not prove that these records belong to the subject.");
  expect(erasureSuccessToast({ ...result, reason: "PHONE_ONLY_ROWS_RETAINED; COPIED_IDENTITY_ROWS_RETAINED" })).toBe("Erasure completed. PHONE_ONLY_ROWS_RETAINED: Rows matched only by a supplied phone number were left unchanged. If these rows belong to the subject, resubmit with their address after the person verifies it. COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned parent were left unchanged and excluded from export. A parent link alone does not prove that these records belong to the subject.");
});

it("requires exact prior parent and per-row aliases without expanding another identity", () => {
  vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
  try {
    const email = "copy@example.invalid", parent = anonymizeEmail(email);
    expect(copiedEmailMatches(email, parent, "row")).toBe(true);
    expect(copiedEmailMatches(volunteerErasedAlias(email, "row"), parent, "row")).toBe(true);
    expect(copiedEmailMatches(volunteerErasedAlias(email, "other"), parent, "row")).toBe(false);
    expect(copiedEmailMatches("other@example.invalid", parent, "row")).toBe(false);
    expect(copiedEmailMatches(anonymizeEmail("other@example.invalid"), parent, "row")).toBe(false);
  } finally { vi.unstubAllEnvs(); }
});
