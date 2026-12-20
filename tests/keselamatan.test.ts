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
