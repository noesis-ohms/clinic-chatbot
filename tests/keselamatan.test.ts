import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadAgentTeam } from "../src/agents.ts";
import { createDashboardServer } from "../src/dashboard.ts";
import { Akaun, checkPassword } from "../src/pengguna.ts";

// Findings from the pen test (docs/pentest-20261221.md), kept fixed.

const J = { "Content-Type": "application/json", "X-Dashboard": "1" };

async function start() {
  const dir = mkdtempSync(join(tmpdir(), "selamat-"));
  const usersPath = join(dir, "pengguna.json");
  new Akaun(usersPath).add({ username: "pemilik", nama: "Pemilik", peranan: "masteradmin", password: "Biru-Laut-88" });
  const server = createDashboardServer({
    logPath: join(dir, "log.jsonl"), team: loadAgentTeam("agents"), password: "lama", usersPath, kesPath: join(dir, "kes.json"),
    secret: Buffer.alloc(32, 3), otakPath: join(dir, "otak.json"), dataDir: dir,
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test("the sign-in limit holds when X-Forwarded-For is changed each try: only the proxy's own entry counts", async () => {
  const { base, close } = await start();
  try {
    const cuba = (i: number) => fetch(`${base}/api/masuk`, {
      method: "POST", headers: { ...J, "X-Forwarded-For": `10.0.0.${i}, 203.0.113.7` }, body: JSON.stringify({ username: "pemilik", password: `salah${i}` }),
    });
    const status = [];
    for (let i = 0; i < 12; i++) status.push((await cuba(i)).status);
    assert.deepEqual(status.slice(0, 10), Array(10).fill(401));
    assert.deepEqual(status.slice(10), [429, 429]);
    // Someone else, at another address, is not locked out.
    const lain = await fetch(`${base}/api/masuk`, { method: "POST", headers: { ...J, "X-Forwarded-For": "198.51.100.9" }, body: JSON.stringify({ username: "pemilik", password: "Biru-Laut-88" }) });
    assert.equal(lain.status, 200);
  } finally {
    await close();
  }
});

test("security headers: HSTS over https, a tighter CSP, no camera or microphone", async () => {
  const { base, close } = await start();
  try {
    const biasa = await fetch(`${base}/login.html`);
    assert.equal(biasa.headers.get("strict-transport-security"), null);
    assert.match(biasa.headers.get("content-security-policy") ?? "", /base-uri 'none'; form-action 'self'/);
    assert.match(biasa.headers.get("permissions-policy") ?? "", /camera=\(\), microphone=\(\)/);
    const https = await fetch(`${base}/login.html`, { headers: { "X-Forwarded-Proto": "https" } });
    assert.equal(https.headers.get("strict-transport-security"), "max-age=31536000");
  } finally {
    await close();
  }
});

test("passwords anyone would guess first are refused", () => {
  for (const p of ["12345678", "123456789", "87654321", "aaaaaaaa", "password", "Password123", "katalaluan1", "klinik2026", "qwertyuiop", "abcdefgh", "Teratai123!", "KataLaluan123"]) {
    assert.ok(checkPassword(p), p);
  }
  for (const p of ["kuat12345", "Biru-Laut-88", "sendiri123"]) assert.equal(checkPassword(p), null, p);
});

test("the privacy page: the clinic's own name for another install, escaped", async () => {
  const asal = { ...process.env };
  const { createDashboardServer } = await import("../src/dashboard.ts");
  const { loadAgentTeam } = await import("../src/agents.ts");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "privasi-"));
  const server = createDashboardServer({ logPath: join(dir, "log.jsonl"), team: loadAgentTeam("agents"), dataDir: dir, kesPath: join(dir, "k.json"), otakPath: join(dir, "o.json"), password: "rahsia-lama", usersPath: join(dir, "p.json"), secret: Buffer.alloc(32, 3) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  try {
    const teratai = await (await fetch(`${base}/privasi.html`)).text();
    assert.match(teratai, /Klinik Teratai Al-Fatih/);
    assert.match(teratai, /satu mesej\s+susulan/);
    Object.assign(process.env, { NAMA_PASANG: "amal", KLINIK_NAMA: "Klinik <Amal>", KLINIK_TELEFON: "011-111 2222", KLINIK_ALAMAT: "Jalan 1, Johor" });
    const amal = await (await fetch(`${base}/privasi.html`)).text();
    assert.doesNotMatch(amal, /Teratai|Tropika|9784|__[A-Z]+__/);
    assert.match(amal, /Klinik &#60;Amal&#62;/);
    assert.match(amal, /"PADAM DATA SAYA" kepada 011-111 2222/);
    assert.match(amal, /Jalan 1, Johor/);
  } finally {
    for (const k of ["NAMA_PASANG", "KLINIK_NAMA", "KLINIK_TELEFON", "KLINIK_ALAMAT"]) if (asal[k] === undefined) delete process.env[k]; else process.env[k] = asal[k];
    await new Promise<void>((r) => server.close(() => r()));
  }
});
