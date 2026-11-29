/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it, vi } from "vitest";
import { eraseDataSubject } from "@/lib/data-subject-rights";
import { database, email, fixture } from "./erasure-pass-fixture";
vi.mock("@/lib/identity/provider", async importOriginal => ({ ...await importOriginal<object>(), findUserIdsWithVerifiedEmail: vi.fn(async () => []) }));
it("the public entry erases catalog-only rows and records verified completion", async () => {
 const state = database({ newsletterSubscriber: [fixture("NewsletterSubscriber").row] });
 await eraseDataSubject(state.db, { subjectEmail: email, requestedByClerkId: "admin", confirm: true });
 expect(state.rows("newsletterSubscriber")[0]).toMatchObject(fixture("NewsletterSubscriber").terminal);
 expect(state.rows("domainEvent")[0]).toMatchObject({ name: "data_subject.erasure_verified", payload: { status: "COMPLETED", pass: 1, verifiedAt: expect.any(String) } });
});
