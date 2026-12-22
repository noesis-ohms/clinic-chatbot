import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ambilKadar, KADAR_ANGGARAN, loadKadar, saveKadar } from "../src/kadar.ts";

const now = new Date("2026-12-19T02:00:00Z");

test("takes the rate from the first service that answers", async () => {
  const asked: string[] = [];
  const fake = (async (url: string | URL | Request) => {
    asked.push(String(url));
    return new Response(JSON.stringify({ base: "USD", date: "2026-12-18", rates: { MYR: 4.21 } }));
  }) as typeof fetch;
  assert.deepEqual(await ambilKadar(fake, now), { myr: 4.21, masa: now.toISOString(), tarikh: "2026-12-18", sumber: "Frankfurter (ECB)", anggaran: false });
  assert.equal(asked.length, 1);
});

test("falls back to the second service, and refuses nonsense", async () => {
  const fake = (async (url: string | URL | Request) =>
    String(url).includes("frankfurter")
      ? new Response("down", { status: 503 })
      : new Response(JSON.stringify({ rates: { MYR: 4.19 }, time_last_update_utc: "Fri, 18 Dec 2026" }))) as typeof fetch;
  assert.equal((await ambilKadar(fake, now)).sumber, "ExchangeRate-API");
  const silly = (async () => new Response(JSON.stringify({ rates: { MYR: 4200 } }))) as typeof fetch;
  await assert.rejects(ambilKadar(silly, now), /kadar tidak sah/);
});

test("keeps the last rate on disk; an estimate until there is one", () => {
  const dir = mkdtempSync(join(tmpdir(), "kadar-"));
  const path = join(dir, "kadar.json");
  assert.equal(loadKadar(path), KADAR_ANGGARAN);
  writeFileSync(path, "rosak");
  assert.equal(loadKadar(path), KADAR_ANGGARAN);
  const k = { myr: 4.22, masa: now.toISOString(), tarikh: "2026-12-18", sumber: "x", anggaran: false };
  saveKadar(path, k);
  assert.deepEqual(loadKadar(path), k);
});
