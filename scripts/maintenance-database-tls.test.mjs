/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { TLSSocket, createSecureContext } from "node:tls";
import { test } from "node:test";
import pg from "pg";
import { connectAndApplyLedgerRenames } from "./migration-ledger-renames.mjs";
import { createPgClient, main as rollbackMain } from "./neon-rehearsal-rollback.mjs";

// Exercise the constructors used by each maintenance path, not just the helper.
async function driverConfig(maintenancePath, url) {
  let config;
  class RecordingClient {
    constructor(options) { config = options; }
    async connect() {}
    async query() { return { rows: [{ rel: null }] }; }
    async end() {}
  }
  if (maintenancePath === "ledger") {
    await connectAndApplyLedgerRenames(url, { Client: RecordingClient });
  } else {
    createPgClient(url, { ClientImpl: RecordingClient });
  }
  return config;
}

function certificateFixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "cos-maintenance-tls-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ca = path.join(dir, "ca.pem"), caKey = path.join(dir, "ca.key");
  const key = path.join(dir, "server.key"), csr = path.join(dir, "server.csr");
  const cert = path.join(dir, "server.pem"), extensions = path.join(dir, "extensions.cnf");
  const openssl = (args) => execFileSync("openssl", args, { stdio: "ignore" });
  openssl(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", caKey,
    "-out", ca, "-days", "1", "-subj", "/CN=Maintenance test CA", "-addext", "basicConstraints=critical,CA:TRUE"]);
  openssl(["req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", key,
    "-out", csr, "-subj", "/CN=localhost"]);
  writeFileSync(extensions, "subjectAltName=DNS:localhost\nbasicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\n");
  openssl(["x509", "-req", "-in", csr, "-CA", ca, "-CAkey", caKey, "-CAcreateserial",
    "-out", cert, "-days", "1", "-extfile", extensions]);
  return { ca, context: createSecureContext({ key: readFileSync(key), cert: readFileSync(cert) }) };
}

for (const maintenancePath of ["ledger", "rollback"]) {
  test(`${maintenancePath}: effective TLS driver configuration`, async (t) => {
    const fixture = certificateFixture(t);
    for (const [name, host, query, expected] of [
      ["plain remote", "database.example", "", true],
      ["prefer", "database.example", "sslmode=prefer", true],
      ["require", "database.example", "sslmode=require", true],
      ["verify-full", "database.example", "sslmode=verify-full", true],
      ["verify-ca", "database.example", "sslmode=verify-ca", "chain"],
      ["disable", "database.example", "sslmode=disable", false],
      ["local hostname", "localhost", "", false],
      ["local IPv4", "127.0.0.1", "", false],
      ["local IPv6", "[::1]", "", false],
      ["explicit local TLS", "localhost", "sslmode=require", true],
      ["postgres negotiation", "database.example", "sslnegotiation=postgres", true],
      ["direct negotiation", "database.example", "sslnegotiation=direct", true],
      ["private CA", "database.example", `sslmode=verify-full&sslrootcert=${encodeURIComponent(fixture.ca)}`, true],
      ["chain-only private CA", "database.example", `sslmode=verify-ca&sslrootcert=${encodeURIComponent(fixture.ca)}`, "chain"],
      ["system roots", "database.example", "sslmode=verify-full&sslrootcert=system", true],
    ]) await t.test(name, async () => {
      const config = await driverConfig(maintenancePath, `postgresql://reader@${host}:5432/app?${query}`);
      const parsed = new URL(config.connectionString);
      for (const parameter of ["sslmode", "sslrootcert", "sslnegotiation"]) assert.equal(parsed.searchParams.has(parameter), false);
      assert.equal(parsed.hostname, host);
      if (expected === false) assert.equal(config.ssl, false);
      else {
        assert.equal(config.ssl.rejectUnauthorized, true);
        assert.equal(typeof config.ssl.checkServerIdentity, expected === "chain" ? "function" : "undefined");
        if (expected === "chain") assert.equal(config.ssl.checkServerIdentity(), undefined);
        assert.equal(config.ssl.ca, query.includes(encodeURIComponent(fixture.ca)) ? readFileSync(fixture.ca, "utf8") : undefined);
      }
      assert.equal(config.sslnegotiation, new URLSearchParams(query).get("sslnegotiation") ?? undefined);
      // pg parses the URL after the explicit options; assert its resulting policy too.
      assert.deepEqual(new pg.Client(config).connectionParameters.ssl, config.ssl);
    });
    for (const query of ["sslmode=allow", "sslmode=no-verify", "sslmode=require&sslmode=disable",
      "ssl=true", "sslcert=unused", "sslkey=unused", "sslpassword=unused",
      "sslnegotiation=unknown", "sslmode=disable&sslnegotiation=direct",
      "sslmode=require&sslrootcert=unused", "host=other.example"]) {
      await t.test(`rejects ${query}`, async () => {
        await assert.rejects(driverConfig(maintenancePath, `postgresql://reader@database.example/app?${query}`),
          { code: "DATABASE_URL_TLS_AMBIGUOUS" });
      });
    }
    await assert.rejects(driverConfig(maintenancePath, "invalid"), { code: "DATABASE_URL_TLS_AMBIGUOUS" });
  });

  test(`${maintenancePath}: real pg TLS authenticates chain and hostname`, { timeout: 20_000 }, async (t) => {
    const fixture = certificateFixture(t);
    for (const [name, host, trusted, expectedStartup] of [
      ["trusted CA accepted", "localhost", true, true],
      ["wrong host refused", "127.0.0.1", true, false],
      ["untrusted CA refused", "localhost", false, false],
    ]) await t.test(name, async () => {
      let startup = false, sslRequests = 0;
      const sockets = new Set();
      const server = net.createServer((socket) => {
        sockets.add(socket);
        socket.on("error", () => {}); // Negative TLS cases intentionally close sockets.
        socket.once("data", (packet) => {
          assert.equal(packet.readInt32BE(4), 80877103);
          sslRequests++;
          socket.write("S");
          const secure = new TLSSocket(socket, { isServer: true, secureContext: fixture.context });
          sockets.add(secure);
          secure.on("error", () => {}); // Certificate refusal is asserted on the client.
          secure.once("data", () => { startup = true; secure.destroy(); });
        });
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      try {
        const url = new URL(`postgresql://reader@${host}:${server.address().port}/app?sslmode=verify-full`);
        if (trusted) url.searchParams.set("sslrootcert", fixture.ca);
        const config = await driverConfig(maintenancePath, url.toString());
        const client = new pg.Client({ ...config, connectionTimeoutMillis: 2_000 });
        try {
          // The fixture ends the connection after TLS and PostgreSQL startup.
          await assert.rejects(client.connect(), (error) => expectedStartup
            ? error.message === "Connection terminated unexpectedly"
            : error.code === (trusted ? "ERR_TLS_CERT_ALTNAME_INVALID" : "UNABLE_TO_VERIFY_LEAF_SIGNATURE"));
        } finally { await client.end(); }
        assert.equal(sslRequests, 1);
        assert.equal(startup, expectedStartup);
        if (!trusted) {
          await assert.rejects(rollbackMain(["capture"], { env: { DATABASE_URL: url.toString() } }),
            { message: "Database maintenance connection failed; check connectivity and TLS configuration." });
        }
      } finally {
        for (const socket of sockets) socket.destroy();
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });
}


test("ledger connection failures omit driver identity and certificate details", async () => {
  class RefusingClient {
    async connect() { throw new Error("private certificate identity details"); }
    async end() {}
  }
  await assert.rejects(connectAndApplyLedgerRenames("postgresql://reader@database.example/app", { Client: RefusingClient }),
    { message: "Migration ledger rename preflight failed: Database maintenance connection failed; check connectivity and TLS configuration." });
});

test("trusted rollback copy resolves drivers from the workspace", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "cos-pinned-rollback-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, "lib"));
  for (const file of ["neon-rehearsal-rollback.mjs", "schema-diff-guard.mjs", "lib/is-main.mjs"]) {
    cpSync(path.join("scripts", file), path.join(dir, file));
  }
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", `
    const { createPgClient } = await import(process.env.COPIED_MODULE);
    const client = createPgClient("postgresql://reader@database.example/app");
    if (client.connectionParameters.ssl.rejectUnauthorized !== true) process.exit(1);
  `], { encoding: "utf8", env: { ...process.env, COPIED_MODULE: path.join(dir, "neon-rehearsal-rollback.mjs") } });
  assert.equal(output, "");
});
