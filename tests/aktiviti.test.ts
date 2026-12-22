import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bacaAktiviti, bezaBaris, catatAktiviti, hariMalaysia, ringkasAktiviti } from "../src/aktiviti.ts";

test("training activity is kept a line each and summed per person and per Malaysian day", () => {
  const path = join(mkdtempSync(join(tmpdir(), "aktiviti-")), "a.jsonl");
  const now = new Date("2026-12-20T15:30:00Z"); // 23:30 in Malaysia
  const at = (iso: string) => new Date(iso);
  catatAktiviti(path, { oleh: "siti", nama: "Siti", cawangan: "teratai", jenis: "tanya", ringkas: "  Macam mana   nak baiki\nbot?  " }, at("2026-12-19T16:10:00Z")); // 20 Dis 00:10 MY
  catatAktiviti(path, { oleh: "siti", nama: "Siti", cawangan: "teratai", jenis: "faq", ringkas: "Parkir", tambah: 3, buang: 1 }, at("2026-12-20T03:00:00Z"));
  catatAktiviti(path, { oleh: "ali", nama: "Ali", cawangan: "tropika", jenis: "otak_lulus", ringkas: "x".repeat(500) }, at("2026-12-18T03:00:00Z"));
  const semua = bacaAktiviti(path);
  assert.equal(semua[0]!.ringkas, "Macam mana nak baiki bot?");
  assert.equal(semua[2]!.ringkas.length, 300);
  assert.equal(hariMalaysia("2026-12-19T16:10:00Z"), "2026-12-20");

  const r = ringkasAktiviti(semua, 7, null, now);
  assert.deepEqual([r.dari, r.hingga, r.jumlah, r.hari.length], ["2026-12-14", "2026-12-20", 3, 7]);
  assert.deepEqual(r.orang.map((o) => [o.oleh, o.jumlah, o.ikut.tanya, o.ikut.kandungan, o.hariAktif, o.barisTambah]), [["siti", 2, 1, 1, 1, 3], ["ali", 1, 0, 0, 1, 0]]);
  assert.deepEqual(r.hari.at(-1), { tarikh: "2026-12-20", jumlah: 2, ikutOrang: { siti: 2 } });
  assert.equal(ringkasAktiviti(semua, 7, "tropika", now).jumlah, 1);
  assert.equal(ringkasAktiviti(semua, 1, null, now).jumlah, 2);
});

test("an edit is summed as lines added and removed, with the first lines added", () => {
  assert.deepEqual(bezaBaris("a\nb\nc", "a\nc\nd\ne\nf"), { tambah: 3, buang: 1, contoh: "d · e" });
  assert.deepEqual(bezaBaris("a", "a"), { tambah: 0, buang: 0, contoh: "" });
});
