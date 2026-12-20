import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bacaLogMesej, LogMesej, nilaiRalat, RalatWhatsApp, ringkasLogMesej } from "../src/logmesej.ts";
import { parseStatuses } from "../src/whatsapp.ts";

test("Meta's errors become failed or blocked, with a reason in plain words", () => {
  const sekat = new RalatWhatsApp("WhatsApp send failed", 400, JSON.stringify({ error: { code: 131047, message: "(#131047) Re-engagement message" } }));
  assert.deepEqual(nilaiRalat(sekat), { status: "disekat", kod: 131047, sebab: "Lebih 24 jam sejak pesakit mesej: perlu templat" });
  const token = new RalatWhatsApp("WhatsApp send failed", 401, JSON.stringify({ error: { code: 190, message: "Error validating access token" } }));
  assert.equal(nilaiRalat(token).status, "gagal");
  assert.match(nilaiRalat(token).sebab, /Token/);
  assert.deepEqual(nilaiRalat(new RalatWhatsApp("x", 500, "not json")), { status: "gagal", sebab: "HTTP 500" });
  assert.equal(nilaiRalat(new Error("The operation was aborted due to timeout")).sebab, "Meta tidak menjawab (tamat masa)");
});

test("parseStatuses reads who, which clinic number, and Meta's error on a failure", () => {
  const r = parseStatuses({ entry: [{ changes: [{ value: { metadata: { phone_number_id: "111" }, statuses: [
    { id: "wamid.A", status: "failed", recipient_id: "60123", errors: [{ code: 131026, title: "Message undeliverable", error_data: { details: "Message Undeliverable." } }] },
    { id: "wamid.B", status: "read", recipient_user_id: "MY.ab12" },
  ] } }] }] });
  assert.deepEqual(r, [
    { id: "wamid.A", status: "failed", penerima: "60123", keNombor: "111", kod: 131026, tajuk: "Message Undeliverable." },
    { id: "wamid.B", status: "read", penerima: "MY.ab12", keNombor: "111" },
  ]);
});

test("the summary puts receipts on their message, counts per branch, and keeps 30 days when tidied", () => {
  const path = join(mkdtempSync(join(tmpdir(), "logm-")), "log-mesej.jsonl");
  let masa = new Date("2026-12-01T02:00:00Z");
  const log = new LogMesej(path, () => masa);
  log.catat({ cawangan: "teratai", arah: "keluar", telefon: "60123", jenis: "text", oleh: "bot", status: "dihantar", waId: "w1" });
  masa = new Date("2026-12-20T02:00:00Z");
  log.catat({ cawangan: "teratai", arah: "masuk", telefon: "60123", nama: "Ali", jenis: "text", oleh: "pesakit", status: "diterima", waId: "m1" });
  log.catat({ cawangan: "teratai", arah: "keluar", telefon: "60123", jenis: "text", oleh: "bot", status: "dihantar", waId: "w2" });
  log.catat({ cawangan: "tropika", arah: "masuk", telefon: "60999", jenis: "image", oleh: "pesakit", status: "diterima", waId: "m2" });
  log.resit({ id: "w2", status: "delivered" });
  log.resit({ id: "w2", status: "read" });
  log.resit({ id: "w2", status: "delivered" }); // late, out of order: stays read
  log.kemas("m2", "gagal", "Gambar tak dapat dimuat turun dari Meta");
  log.resit({ id: "tiada", status: "read" }); // a message not in the log: ignored

  const teratai = ringkasLogMesej(bacaLogMesej(path), 7, "teratai", masa);
  assert.deepEqual(teratai.jumlah, { semua: 2, masuk: 1, keluar: 1, sampai: 0, dibaca: 1, gagal: 0, disekat: 0 });
  assert.equal(teratai.senarai.find((m) => m.waId === "w2")?.status, "dibaca");
  assert.equal(teratai.hari.length, 7);
  const tropika = ringkasLogMesej(bacaLogMesej(path), 7, "tropika", masa);
  assert.equal(tropika.jumlah.gagal, 1);
  assert.deepEqual(tropika.sebab, [{ sebab: "Gambar tak dapat dimuat turun dari Meta", status: "gagal", bil: 1 }]);

  // Tidying only starts once the file is a few MB: pad it, then the December 1st line goes.
  writeFileSync(path, `${readFileSync(path, "utf8")}${"\n".repeat(4 * 1024 * 1024)}`);
  masa = new Date("2027-01-05T02:00:00Z"); // December 1st is now 35 days ago
  log.pangkas();
  const baki = bacaLogMesej(path);
  assert.equal(baki.length, 8);
  assert.ok(!baki.some((b) => "waId" in b && b.waId === "w1" && !("kemas" in b)));
});
