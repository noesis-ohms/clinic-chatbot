import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { arkibkan, HAD, saiz, semakStoran } from "../src/storan.ts";

test("storage sums each kind of data and warns as a file nears its limit", () => {
  const dir = mkdtempSync(join(tmpdir(), "storan-"));
  writeFileSync(join(dir, "log.jsonl"), `${JSON.stringify({ ts: "2026-01-05T00:00:00Z" })}\n`);
  mkdirSync(join(dir, "media"));
  writeFileSync(join(dir, "media", "a.jpg"), Buffer.alloc(1000));
  writeFileSync(join(dir, "faq.md"), "x".repeat(50));
  const c = [{ id: "teratai", nama: "Teratai", log: join(dir, "log.jsonl"), inbox: join(dir, "inbox.json"), media: join(dir, "media") }];
  const r = semakStoran(dir, c, new Date("2026-12-20T00:00:00Z"));
  const by = Object.fromEntries(r.item.map((i) => [i.id, i]));
  assert.deepEqual([by["media:teratai"]!.bait, by["media:teratai"]!.fail], [1000, 1]);
  assert.equal(by["log:teratai"]!.arkib!.rekodSejak, "2026-01-05T00:00:00Z");
  assert.equal(by["log:teratai"]!.nama, "Log chat");
  assert.equal(by["inbox:teratai"]!.bait, 0);
  assert.equal(by.lain!.bait, 50);
  assert.equal(r.jumlahData, saiz(dir).bait);
  assert.ok(r.cakera && r.cakera.jumlah > 0);

  // Past a limit (a tiny one here) it warns, and the worst decides the whole.
  const asal = { ...HAD.media };
  try {
    HAD.media.amaran = 500;
    HAD.media.kritikal = 5000;
    const w = semakStoran(dir, c);
    assert.equal(w.item.find((i) => i.id === "media:teratai")!.status, "amaran");
    if (w.cakera?.status === "ok") assert.equal(w.status, "amaran");
    HAD.media.kritikal = 900;
    assert.equal(semakStoran(dir, c).status, "kritikal");
  } finally {
    Object.assign(HAD.media, asal);
  }
});

test("archiving moves old lines to a gzip file and keeps the rest and damaged lines", () => {
  const dir = mkdtempSync(join(tmpdir(), "arkib-"));
  const path = join(dir, "aktiviti-latih.jsonl");
  const line = (ts: string, n: number) => `${JSON.stringify({ ts, n })}\n`;
  writeFileSync(path, line("2025-03-01T00:00:00Z", 1) + line("2025-11-30T00:00:00Z", 2) + "{rosak\n" + line("2026-07-01T00:00:00Z", 3));
  const r = arkibkan(path, join(dir, "arkib"), new Date("2026-06-01T00:00:00Z"), new Date("2026-12-20T00:00:00Z"));
  assert.deepEqual([r.dipindah, r.kekal], [2, 2]);
  assert.equal(readFileSync(path, "utf8"), "{rosak\n" + line("2026-07-01T00:00:00Z", 3));
  const [gz] = readdirSync(join(dir, "arkib"));
  assert.equal(gz, r.fail);
  assert.match(gz!, /^aktiviti-latih-sebelum-2026-06-01-.*\.jsonl\.gz$/);
  assert.equal(gunzipSync(readFileSync(join(dir, "arkib", gz!))).toString(), line("2025-03-01T00:00:00Z", 1) + line("2025-11-30T00:00:00Z", 2));

  // Nothing older: nothing changes, no file.
  appendFileSync(path, line("2026-12-01T00:00:00Z", 4));
  assert.deepEqual(arkibkan(path, join(dir, "arkib"), new Date("2026-06-01T00:00:00Z")), { dipindah: 0, kekal: 3, fail: null });
  assert.equal(readdirSync(join(dir, "arkib")).length, 1);
  assert.deepEqual(arkibkan(join(dir, "tiada.jsonl"), join(dir, "arkib"), new Date()), { dipindah: 0, kekal: 0, fail: null });
});
