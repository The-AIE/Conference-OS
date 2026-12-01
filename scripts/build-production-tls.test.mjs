/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { TLSSocket, createSecureContext, rootCertificates } from "node:tls";
import { test } from "node:test";
import pg from "pg";
import { createDefaultStampClient, productionPrismaDatabaseUrl } from "./build-disposable-stamp-guard.mjs";

test("production CLI URL preserves target and translates verified TLS including private roots", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "cos-cli-url-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const caPath = path.join(directory, "ca.pem"); await writeFile(caPath, rootCertificates[0]);
  for (const ca of [null, caPath]) {
    const original = new URL("postgresql://reader@database.example:6543/app?sslmode=verify-full");
    if (ca) original.searchParams.set("sslrootcert", ca);
    const cli = new URL(productionPrismaDatabaseUrl(original.toString()));
    assert.equal(cli.host, original.host); assert.equal(cli.username, original.username);
    assert.equal(cli.pathname, original.pathname); assert.equal(cli.password, original.password);
    assert.equal(cli.searchParams.get("sslmode"), "require");
    assert.equal(cli.searchParams.get("sslaccept"), "strict");
    assert.equal(cli.searchParams.has("sslrootcert"), false);
    assert.equal(cli.searchParams.get("sslcert"), ca);
  }
});

test("real Prisma CLI never sends startup without verified TLS", { timeout: 45_000 }, async (t) => {
  const inheritedDatabaseEnvironment = Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => name.startsWith("PG") || name === "NODE_TLS_REJECT_UNAUTHORIZED"));
  for (const name of Object.keys(inheritedDatabaseEnvironment)) delete process.env[name];
  t.after(() => {
    for (const name of Object.keys(process.env)) {
      if (name.startsWith("PG") || name === "NODE_TLS_REJECT_UNAUTHORIZED") delete process.env[name];
    }
    Object.assign(process.env, inheritedDatabaseEnvironment);
  });
  const directory = await mkdtemp(path.join(tmpdir(), "cos-cli-tls-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const key = path.join(directory, "key.pem"), cert = path.join(directory, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key,
    "-out", cert, "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], { stdio: "ignore" });
  const secureContext = createSecureContext({ key: await readFile(key), cert: await readFile(cert) });
  const wrongCert = path.join(directory, "wrong.pem"), wrongKey = path.join(directory, "wrong-key.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", wrongKey,
    "-out", wrongCert, "-days", "1", "-subj", "/CN=database.example", "-addext", "subjectAltName=DNS:database.example"], { stdio: "ignore" });
  const wrongContext = createSecureContext({ key: await readFile(wrongKey), cert: await readFile(wrongCert) });
  const config = path.join(directory, "prisma.config.ts");
  await writeFile(config, `export default { schema: ${JSON.stringify(path.resolve("prisma/schema.prisma"))}, datasource: { url: process.env.DATABASE_URL } };\n`);
  for (const [name, tls, trusted, host, expectedStartup, negotiation] of [
    ["TLS declined", false, false, "localhost", false],
    ["untrusted certificate", true, false, "localhost", false],
    ["hostname mismatch", true, true, "localhost", false],
    ["verified private root", true, true, "localhost", true],
    ["explicit postgres negotiation", true, true, "localhost", true, "postgres"],
  ]) for (const driver of ["application", "stamp", "CLI"]) await t.test(`${name}: ${driver}`, async () => {
    let startup = false, requests = 0;
    const sockets = new Set();
    const server = net.createServer((socket) => {
      sockets.add(socket); socket.on("error", () => {});
      socket.once("data", (packet) => {
        assert.equal(packet.readInt32BE(4), 80877103); requests++;
        if (!tls) {
          socket.write("N");
          socket.once("data", () => { startup = true; socket.destroy(); });
        } else {
          socket.write("S");
          const secure = new TLSSocket(socket, { isServer: true, secureContext: name === "hostname mismatch" ? wrongContext : secureContext });
          sockets.add(secure); secure.on("error", () => {});
          secure.once("data", () => { startup = true; secure.destroy(); });
        }
      });
    });
    await new Promise((resolve) => server.listen(0, resolve));
    try {
      const url = new URL(`postgresql://reader@${host}:${server.address().port}/app?sslmode=verify-full`);
      if (trusted) url.searchParams.set("sslrootcert", name === "hostname mismatch" ? wrongCert : cert);
      if (negotiation) url.searchParams.set("sslnegotiation", negotiation);
      if (driver === "CLI") {
        const exit = await new Promise((resolve, reject) => {
          const child = spawn(path.resolve("node_modules/.bin/prisma"), ["migrate", "diff", "--from-config-datasource", "--to-empty", "--config", config], {
            env: { ...process.env, DATABASE_URL: productionPrismaDatabaseUrl(url.toString()) }, stdio: "ignore", timeout: 5_000,
          });
          child.on("error", reject); child.on("exit", (code, signal) => resolve({ code, signal }));
        });
        assert.equal(exit.signal, null); assert.notEqual(exit.code, 0);
      } else if (driver === "application") {
        const client = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 2_000 });
        try { await assert.rejects(client.connect()); } finally { await client.end(); }
      } else {
        const client = await createDefaultStampClient(url.toString());
        try { await assert.rejects(client.disposableDatabaseStamp.findFirst()); } finally { await client.$disconnect(); }
      }
      assert.ok(requests > 0); assert.equal(startup, expectedStartup);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });
  for (const phase of ["handshake", "query"]) await t.test(`stamp child exits after stalled ${phase}`, async () => {
    const sockets = new Set();
    const server = net.createServer((socket) => {
      sockets.add(socket); socket.on("error", () => {});
      socket.once("data", () => {
        if (phase === "handshake") return;
        socket.write("S");
        const secure = new TLSSocket(socket, { isServer: true, secureContext });
        sockets.add(secure); secure.on("error", () => {});
        secure.once("data", () => {
          // AuthenticationOk + ReadyForQuery; accept but never answer queries.
          secure.write(Buffer.from([82, 0, 0, 0, 8, 0, 0, 0, 0, 90, 0, 0, 0, 5, 73]));
          secure.on("data", () => {});
        });
      });
    });
    await new Promise((resolve) => server.listen(0, resolve));
    try {
      const url = new URL(`postgresql://reader@localhost:${server.address().port}/app?sslmode=verify-full`);
      url.searchParams.set("sslrootcert", cert);
      const result = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", `
          import { assertProductionDatabaseNotStamped } from './scripts/build-disposable-stamp-guard.mjs';
          try { await assertProductionDatabaseNotStamped(process.env.DATABASE_URL); }
          catch (error) { console.log(error.code); process.exitCode = 1; }
        `], { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: ["ignore", "pipe", "ignore"], timeout: 19_000 });
        let output = ""; child.stdout.on("data", (chunk) => { output += chunk; });
        child.on("error", reject); child.on("close", (code, signal) => resolve({ code, signal, output }));
      });
      assert.deepEqual(result, { code: 1, signal: null,
        output: phase === "handshake" ? "STAMP_CONNECTION_FAILED\n" : "STAMP_READ_FAILED\n" });
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
