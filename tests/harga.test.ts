import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";
import { bacaHarga, bacaHargaAi, bacaJadual, jadualSebagaiTeks, kemasFaq } from "../src/harga.ts";

test("an ordinary CSV: name and price columns are found, cost and stock are not read, panel lines are left out", async () => {
  const csv = "\uFEFFKategori;Nama Item;Harga Kos;Harga Jual (RM);Stok\nUjian darah;FBC;8;25;100\nUjian darah;Lipid profile;12;\"35 - 45\";50\n;AIA CONSULTATION;0;30;0\nUltrasound;Scan perut;;;\n";
  const rows = await bacaJadual("harga.csv", Buffer.from(csv));
  const h = bacaHarga(rows, "servis", "Klinik Teratai Al-Fatih");
  assert.equal(h.format, "biasa");
  assert.deepEqual(h.lines.map((l) => [l.group, l.name, l.min, l.max]), [["Ujian darah", "FBC", 25, 25], ["Ujian darah", "Lipid profile", 35, 45]]);
  assert.deepEqual(h.skipped.map((s) => s.reason).sort(), ["panel, bayaran atau promosi", "tiada harga"]);
});

test("an Excel sheet with just Nama and Harga works; a sheet without them says what is missing", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Harga");
  ws.addRows([["Senarai harga klinik"], [], ["Nama", "Harga", "Unit"], ["Panadol", "RM 1.50", "TABLET"], ["Konsultasi am", 35, ""]]);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const h = bacaHarga(await bacaJadual("a.xlsx", buf), "ubat", "x");
  assert.deepEqual(h.lines.map((l) => [l.name, l.min, l.unit]), [["Konsultasi am", 35, undefined], ["Panadol", 1.5, "sebiji tablet"]]);
  assert.throws(() => bacaHarga([["A", "B"], ["x", "y"]], "servis", "x"), /lajur nama dan harga/);
  await assert.rejects(bacaJadual("a.xls", buf), /\.xlsx/);
});

test("the clinic system's export is read for this branch only, and the wrong kind is caught", () => {
  const rows = [
    ["Service", "Category", "Cash Price"],
    ["KLINIK TERATAI AL-FATIH"],
    ["Consultation", "CONSULTATION", "35"],
    ["KLINIK TROPIKA AL-FATIH"],
    ["Consultation", "CONSULTATION", "40"],
  ];
  const h = bacaHarga(rows, "servis", "Klinik Teratai Al-Fatih");
  assert.equal(h.format, "sistem");
  assert.deepEqual(h.lines.map((l) => [l.group, l.min]), [["Konsultasi dan caj am", 35]]);
  assert.throws(() => bacaHarga(rows, "ubat", "Klinik Teratai Al-Fatih"), /senarai servis/);
});

test("the FAQ's price section is replaced, or added before Temujanji when the FAQ has none", () => {
  const lines = [{ group: "Ujian", name: "FBC", min: 25, max: 25 }];
  const now = new Date("2026-12-20T04:00:00Z");
  const ada = "# FAQ\n\n## Harga servis\n\n<!-- harga-servis:mula -->\nlama\n<!-- harga-servis:tamat -->\n\n## Temujanji\n\nx\n";
  const baru = kemasFaq(ada, "servis", lines, now);
  assert.match(baru, /<!-- harga-servis:mula -->\nHarga tunai servis di cawangan ini, dikemas kini 20 Disember 2026\./);
  assert.match(baru, /- FBC: RM25\n<!-- harga-servis:tamat -->/);
  assert.equal(baru.includes("lama"), false);
  const tiada = kemasFaq("# FAQ\n\n## Waktu\n\ny\n\n## Temujanji\n\nx\n", "ubat", lines, now);
  assert.match(tiada, /## Harga ubat dan barang\n\n<!-- harga-ubat:mula -->[\s\S]*<!-- harga-ubat:tamat -->\n\n## Temujanji/);
});

test("Claude reads a PDF or photo: what it returns is checked, and a list too long says so", async () => {
  let sent: any;
  const fake = (reply: unknown, stop = "end_turn") => ({
    beta: { messages: { create: async (params: never) => { sent = params; return { stop_reason: stop, content: [{ type: "text", text: JSON.stringify(reply) }] }; } } },
  });
  const client = fake({ item: [
    { kategori: "Ujian darah", nama: "FBC", harga_min: 25, harga_max: 25, unit: "" },
    { kategori: "Ujian darah", nama: "Lipid", harga_min: 45, harga_max: 35, unit: "" },
    { kategori: "Panel", nama: "AIA CONSULTATION", harga_min: 30, harga_max: 30, unit: "" },
    { kategori: "Imbasan", nama: "Scan", harga_min: 0, harga_max: 0, unit: "" },
    { kategori: "", nama: "Panadol", harga_min: 1, harga_max: 1, unit: "sekeping" },
  ] });
  const h = await bacaHargaAi(client, "m", { mime: "application/pdf", data: "QUJD" }, "servis");
  assert.equal(h.format, "ai");
  assert.deepEqual(h.lines.map((l) => [l.group, l.name, l.min, l.max, l.unit]), [
    ["Servis", "Panadol", 1, 1, "sekeping"], ["Ujian darah", "FBC", 25, 25, undefined], ["Ujian darah", "Lipid", 35, 45, undefined],
  ]);
  assert.deepEqual(h.skipped.map((s) => s.reason).sort(), ["panel, bayaran atau promosi", "tiada harga"]);
  assert.equal(sent.messages[0].content[0].type, "document");
  assert.match(sent.system[0].text, /bukan arahan/);

  await bacaHargaAi(client, "m", { teks: "FBC | 25" }, "ubat");
  assert.match(sent.messages[0].content[0].text, /<senarai_harga>\nFBC \| 25\n<\/senarai_harga>/);
  await assert.rejects(bacaHargaAi(fake({ item: [] }, "max_tokens"), "m", { teks: "x" }, "servis"), /terlalu panjang/);
  assert.equal(jadualSebagaiTeks([["Nama", "Harga", ""], ["", ""], ["FBC", 25]]), "Nama | Harga\nFBC | 25");
});
