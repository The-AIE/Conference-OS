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
import { TLSSocket, createSecureContext } from "node:tls";
import { test } from "node:test";
import { productionPrismaDatabaseUrl } from "./build-disposable-stamp-guard.mjs";

test("production CLI URL preserves target and translates verified TLS including private roots", () => {
  for (const ca of [null, "system", "/private/ca.pem"]) {
    const original = new URL("postgresql://reader@database.example:6543/app?sslmode=verify-full");
    if (ca) original.searchParams.set("sslrootcert", ca);
    const cli = new URL(productionPrismaDatabaseUrl(original.toString()));
    assert.equal(cli.host, original.host); assert.equal(cli.username, original.username);
    assert.equal(cli.pathname, original.pathname); assert.equal(cli.password, original.password);
    assert.equal(cli.searchParams.get("sslmode"), "require");
    assert.equal(cli.searchParams.get("sslaccept"), "strict");
    assert.equal(cli.searchParams.has("sslrootcert"), false);
    assert.equal(cli.searchParams.get("sslcert"), ca === "/private/ca.pem" ? ca : null);
  }
});

test("real Prisma CLI never sends startup without verified TLS", { timeout: 30_000 }, async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "cos-cli-tls-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const key = path.join(directory, "key.pem"), cert = path.join(directory, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key,
    "-out", cert, "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], { stdio: "ignore" });
  const secureContext = createSecureContext({ key: await readFile(key), cert: await readFile(cert) });
  const config = path.join(directory, "prisma.config.ts");
  await writeFile(config, `export default { schema: ${JSON.stringify(path.resolve("prisma/schema.prisma"))}, datasource: { url: process.env.DATABASE_URL } };\n`);
  for (const [name, tls, trusted, host, expectedStartup] of [
    ["TLS declined", false, false, "localhost", false],
    ["untrusted certificate", true, false, "localhost", false],
    ["hostname mismatch", true, true, "127.0.0.1", false],
    ["verified private root", true, true, "localhost", true],
  ]) await t.test(name, async () => {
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
          const secure = new TLSSocket(socket, { isServer: true, secureContext });
          sockets.add(secure); secure.on("error", () => {});
          secure.once("data", () => { startup = true; secure.destroy(); });
        }
      });
    });
    await new Promise((resolve) => server.listen(0, resolve));
    try {
      const url = new URL(`postgresql://reader@${host}:${server.address().port}/app?sslmode=verify-full&connect_timeout=2`);
      if (trusted) url.searchParams.set("sslrootcert", cert);
      const exit = await new Promise((resolve, reject) => {
        const child = spawn(path.resolve("node_modules/.bin/prisma"), ["migrate", "diff", "--from-config-datasource", "--to-empty", "--config", config], {
          env: { ...process.env, DATABASE_URL: productionPrismaDatabaseUrl(url.toString()) }, stdio: ["ignore", "ignore", "pipe"], timeout: 5_000,
        });
        let errors = ""; child.stderr.on("data", (chunk) => { errors += chunk.toString(); });
        child.on("error", reject); child.on("exit", (code, signal) => resolve({ code, signal, errors }));
      });
      assert.equal(exit.signal, null); assert.notEqual(exit.code, 0);
      assert.ok(requests > 0, exit.errors.replace(/postgres(?:ql)?:\/\/\S+/g, "[database]")); assert.equal(startup, expectedStartup);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
