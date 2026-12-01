/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it, vi } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";
import { fixture } from "./data-subject-erasure-fixture";
import { exportDataSubject } from "@/lib/data-subject-rights";
import { eraseDataSubject } from "@/lib/data-subject-rights/erasure-orchestration";
import { anonymizeEmail, volunteerErasedAlias } from "@/lib/data-subject-rights/alias";
import { discoverErasure, inspectErasureObservation } from "@/lib/data-subject-rights/erasure-discovery";
import { readErasureRows } from "@/lib/data-subject-rights/erasure-adapters";
import { subjectCoverageContext } from "@/lib/data-subject-rights/coverage";
import { createErasureRequest } from "@/lib/data-subject-rights/requests";
import { verifyErasure } from "@/lib/data-subject-rights/erasure-verification";
import { executeErasurePass } from "@/lib/data-subject-rights/erasure-pass";

describeWithPostgres("owned dependent erasure (#489)", getDb => {
 it("erases an alternate mailbox on a virtual registration anchored to a verified subject", async () => {
  vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
  const f = fixture(getDb()), email = f.email("subject"), account = "user_owneddependent";
  try {
   await f.seed(); f.verified.set(email, [account]);
   const parent = await f.registration("subject", f.email("alternate"), { clerkUserId: account });
   const session = await f.db.session.create({ data: { eventId: f.id("event"), title: "Proof", startTime: new Date(), endTime: new Date(), virtualSession: { create: { provider: "ZOOM" } } }, include: { virtualSession: true } });
   const row = await f.db.virtualRegistration.create({ data: { virtualSessionId: session.virtualSession!.id, registrationId: parent.id, email: f.email("alternate"), firstName: "Synthetic Given", lastName: "Synthetic Family", organization: "Synthetic Organization" } });
   const db = f.wrap(f.db), claim = await createErasureRequest(db, f.input(email));
   const subject = subjectCoverageContext({ subjectEmail: email, clerkIds: [account] });
   const observation = await discoverErasure(db, subject);
   await f.db.registration.update({ where: { id: parent.id }, data: { email } });
   await expect(executeErasurePass(db, observation, claim)).rejects.toThrow("Erasure ownership changed");
   expect(JSON.stringify(await f.db.virtualRegistration.findUniqueOrThrow({ where: { id: row.id } })) === JSON.stringify(row)).toBe(true);
   await f.db.registration.update({ where: { id: parent.id }, data: { email: row.email } });
   const committed = await executeErasurePass(db, await discoverErasure(db, subject), claim);
   const stored = await f.db.virtualRegistration.findUniqueOrThrow({ where: { id: row.id } });
   // Boolean assertions keep subject values out of failure output.
   expect(stored.email === volunteerErasedAlias(email, row.id)).toBe(true);
   expect(stored.firstName === "Redacted" && stored.lastName === "Redacted" && stored.organization === null).toBe(true);
   let retained = committed.retained;
   for (const field of ["email", "firstName", "lastName", "organization"]) {
    await f.db.virtualRegistration.update({ where: { id: row.id }, data: { [field]: row[field as keyof typeof row] } });
    const verification = await verifyErasure(db, subject, retained, claim);
    expect(verification.pending).toBe(true);
    retained = (await executeErasurePass(db, verification.observation, claim)).retained;
    expect((await verifyErasure(db, subject, retained, claim)).pending).toBe(false);
   }
  } finally {
   await f.db.virtualRegistration.deleteMany({ where: { virtualSession: { session: { eventId: f.id("event") } } } });
   await f.cleanup(); await f.close(); vi.unstubAllEnvs();
  }
 }, 60_000);
 it("exports and erases dependent identities through email-owned and verified-account parents while preserving neighbours", async () => {
  vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
  const f = fixture(getDb()), email = f.email("subject"), account = "user_owneddependent";
  try {
   await f.seed(); f.verified.set(email, [account]);
   const session = await f.db.session.create({ data: { eventId: f.id("event"), title: "Proof", startTime: new Date(), endTime: new Date(), virtualSession: { create: { provider: "ZOOM" } } }, include: { virtualSession: true } });
   const groups = [];
   for (const owner of ["email", "account", "foreign", "mismatched", "direct"]) {
    const clerkUserId = ["account", "mismatched"].includes(owner) ? account : "user_unverifieddependent";
    const parent = await f.registration(owner, owner === "email" ? email : f.email(owner), { clerkUserId });
    const identity = { email: owner === "direct" ? email.toUpperCase() : owner === "mismatched" ? f.email("previousholder") : parent.email, firstName: `Synthetic ${owner}`, lastName: "Synthetic Family", organization: "Synthetic Organization" };
    const linked = { ...identity, eventId: f.id("event"), registrationId: parent.id };
    const rows = await Promise.all([
     f.db.virtualRegistration.create({ data: { ...identity, registrationId: parent.id, virtualSessionId: session.virtualSession!.id } }),
     f.db.scholarshipApplication.create({ data: { ...linked, category: "STUDENT", careerSituation: "Synthetic situation", whyAttending: "Synthetic reason" } }),
     f.db.sessionSignup.create({ data: { eventId: linked.eventId, registrationId: parent.id, sessionId: session.id, email: identity.email, name: identity.firstName } }),
     f.db.mediaRegistration.create({ data: { eventId: linked.eventId, registrationId: parent.id, email: identity.email, firstName: identity.firstName, lastName: identity.lastName, outlet: "Synthetic Outlet", roleTitle: "Reporter", coverageIntent: "Synthetic intent", datesAttending: "All" } }),
     f.db.directoryProfile.create({ data: { eventId: linked.eventId, registrationId: parent.id, bio: identity.firstName } }),
    ]);
    groups.push({ owner, rows });
   }
   const speaker = await f.db.speakerApplicant.create({ data: { id: f.id("speaker"), emailNorm: f.email("speakeralternate"), clerkUserId: account, firstName: "Synthetic Given", lastName: "Synthetic Family", organization: "Synthetic Organization", firstSeenAt: new Date(), lastSeenAt: new Date() } });
   const foreignSpeaker = await f.db.speakerApplicant.create({ data: { ...speaker, id: f.id("foreignspeaker"), emailNorm: f.email("foreignspeaker"), clerkUserId: "user_unverifieddependent", firstName: "Foreign speaker" } });
   const models = ["VirtualRegistration", "ScholarshipApplication", "SessionSignup", "MediaRegistration", "DirectoryProfile"];
   const db = f.wrap(f.db), subject = subjectCoverageContext({ subjectEmail: email, clerkIds: [account] });
   const targets = await inspectErasureObservation(db, await discoverErasure(db, subject));
   for (const { owner, rows } of groups) for (const [index, row] of rows.entries()) {
    const target = targets.find(t => t.model === models[index] && t.row.id === row.id);
    expect.soft(Boolean(target && Object.keys(target.delta).length), models[index]).toBe(owner !== "foreign" && (owner !== "mismatched" || index === 4) && (owner !== "direct" || index !== 4));
   }
   const exported = await exportDataSubject(db, f.input(email));
   for (const model of models) {
    const field = model === "DirectoryProfile" ? "bio" : model === "SessionSignup" ? "name" : "firstName";
    expect(exported.bundle.models[model].map(row => row[field]).sort()).toEqual(model === "DirectoryProfile" ? ["Synthetic account", "Synthetic email", "Synthetic mismatched"] : ["Synthetic account", "Synthetic direct", "Synthetic email"]);
   }
   expect(exported.bundle.models.SpeakerApplicant.map(row => row.firstName)).toEqual(["Synthetic Given"]);
   expect((await eraseDataSubject(db, f.input(email))).status).toBe("COMPLETED");
   for (const { owner, rows } of groups) for (const [index, row] of rows.entries()) {
    const [stored] = await readErasureRows(db, models[index], [row.id]);
    if (owner === "foreign" || (owner === "mismatched" && index !== 4) || (owner === "direct" && index === 4)) expect(JSON.stringify(stored) === JSON.stringify(row)).toBe(true);
    else if (models[index] === "DirectoryProfile") expect(stored.bio === "[redacted]").toBe(true);
    else {
     expect.soft(stored.email === (index === 0 ? volunteerErasedAlias(email, row.id) : anonymizeEmail(email))).toBe(true);
     expect.soft((index === 2 ? stored.name === "Redacted" : stored.firstName === "Redacted" && stored.lastName === "Redacted")).toBe(true);
     if ("organization" in stored) expect.soft(stored.organization === null).toBe(true);
     if ("outlet" in stored) expect.soft(stored.outlet === "[redacted]").toBe(true);
    }
   }
   expect(await f.db.speakerApplicant.findUniqueOrThrow({ where: { id: foreignSpeaker.id } })).toEqual(foreignSpeaker);
   const stored = await f.db.speakerApplicant.findUniqueOrThrow({ where: { id: speaker.id } });
   expect(stored.emailNorm === volunteerErasedAlias(email, speaker.id) && stored.firstName === "Redacted" && stored.lastName === "Redacted" && stored.organization === null).toBe(true);
  } finally {
   await f.db.virtualRegistration.deleteMany({ where: { virtualSession: { session: { eventId: f.id("event") } } } });
   await f.db.scholarshipApplication.deleteMany({ where: { eventId: f.id("event") } });
   await f.db.mediaRegistration.deleteMany({ where: { eventId: f.id("event") } });
   await f.db.speakerApplicant.deleteMany({ where: { id: { in: [f.id("speaker"), f.id("foreignspeaker")] } } });
   await f.cleanup(); await f.close(); vi.unstubAllEnvs();
  }
 }, 60_000);
});
