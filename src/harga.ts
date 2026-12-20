import ExcelJS from "exceljs";
import {
  ITEM_CATEGORIES, itemLines, mergeLines, NOT_FOR_PATIENTS, parseCsv, parsePrice, renderGroups, replaceSection,
  SERVICE_CATEGORIES, serviceLines, tableWithBranches, UNITS, type PriceLine, type Skipped,
} from "./import-harga.ts";

// "Muat naik senarai harga" in Latih bot: staff upload a price list (Excel or CSV) and it replaces
// the service or medicine prices in the branch's FAQ. Two kinds of file are read:
// - the clinic system's own exports (Service / Product reports), as `npm run import-harga` reads them;
// - an ordinary sheet with a name column and a price column, and optionally a category and a unit.
// Cost prices, stock and the like are never read: only columns that look like a selling price.

export type JenisHarga = "servis" | "ubat";
export const MAX_FAIL_HARGA = 4 * 1024 * 1024;
const MAX_BARIS = 5000;

export interface HasilHarga {
  format: "sistem" | "biasa";
  lines: PriceLine[];
  skipped: Skipped[];
}

const TAJUK: Record<JenisHarga, string> = { servis: "Harga servis", ubat: "Harga ubat dan barang" };
const PENANDA: Record<JenisHarga, string> = { servis: "harga-servis", ubat: "harga-ubat" };

/** A sheet's rows as plain values, from an .xlsx or a .csv file. */
export async function bacaJadual(namaFail: string, data: Buffer): Promise<unknown[][]> {
  if (/\.xlsx$/i.test(namaFail)) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(data as unknown as ArrayBuffer);
    const sheet = workbook.worksheets[0];
    if (!sheet) throw new Error("Fail Excel ini kosong.");
    const rows: unknown[][] = [];
    sheet.eachRow({ includeEmpty: true }, (row) => {
      if (rows.length >= MAX_BARIS) return;
      const values = row.values as unknown[];
      rows.push(values.slice(1).map((v) => {
        if (v && typeof v === "object") {
          if ("result" in v) return (v as { result: unknown }).result;
          if ("richText" in v) return (v as { richText: { text: string }[] }).richText.map((t) => t.text).join("");
          if ("text" in v) return (v as { text: unknown }).text;
        }
        return v;
      }));
    });
    return rows;
  }
  if (/\.csv$/i.test(namaFail)) {
    const text = data.toString("utf8").replace(/^\uFEFF/, "");
    const first = text.split(/\r?\n/, 1)[0] ?? "";
    const count = (c: string) => first.split(c).length - 1;
    const delimiter = [",", ";", "\t"].sort((a, b) => count(b) - count(a))[0]!;
    return parseCsv(text, delimiter).slice(0, MAX_BARIS);
  }
  throw new Error("Hanya fail Excel (.xlsx) atau CSV (.csv). Untuk .xls lama, simpan semula sebagai .xlsx dahulu.");
}

const teks = (v: unknown) => String(v ?? "").replace(/^\uFEFF/, "").trim();
const NAMA = /^(nama|name|item|perkara|servis|service|perkhidmatan|rawatan|ujian|produk|product|ubat|barang|description|keterangan|penerangan)\b/i;
const HARGA = /harga|price|rm\b|jualan|selling|cash|tunai|caj|fee|yuran/i;
const BUKAN_HARGA = /kos|cost|modal|beli|purchase|insentif|incentive|komisen|commission|stok|stock|baki|qty|kuantiti|quantity|panel|cukai|tax|sst|kod|code|margin|untung|profit/i;
const KUMPULAN = /^(kategori|category|jenis|kumpulan|group|type|bahagian)\b/i;
const UNIT = /^(unit|uom|satuan)\b|dispensing uom/i;

/** The header row of an ordinary price sheet and its columns. The price column prefers a selling or cash price. */
function cariLajur(rows: unknown[][]): { at: number; nama: number; harga: number; kumpulan: number; unit: number } | null {
  for (let at = 0; at < Math.min(rows.length, 15); at++) {
    const header = rows[at]!.map(teks);
    const nama = header.findIndex((h) => NAMA.test(h));
    const calon = header.map((h, i) => ({ h, i })).filter(({ h, i }) => i !== nama && HARGA.test(h) && !BUKAN_HARGA.test(h));
    const harga = (calon.find(({ h }) => /jual|selling|cash|tunai/i.test(h)) ?? calon[0])?.i ?? -1;
    if (nama !== -1 && harga !== -1) {
      return { at, nama, harga, kumpulan: header.findIndex((h) => KUMPULAN.test(h)), unit: header.findIndex((h) => UNIT.test(h)) };
    }
  }
  return null;
}

/** Reads the price lines in a sheet, for one branch when the clinic system's export holds several. */
export function bacaHarga(rows: unknown[][], jenis: JenisHarga, cawangan: string): HasilHarga {
  const skipped: Skipped[] = [];
  const pertama = rows.findIndex((r) => ["Service", "Product"].includes(teks(r[0])));
  if (pertama !== -1) {
    // The clinic system's export: rows grouped under branch headings.
    const kind = teks(rows[pertama]![0]);
    if ((kind === "Service") !== (jenis === "servis")) {
      throw new Error(jenis === "servis" ? "Fail ini senarai ubat dan barang. Pilih “Harga ubat dan barang”." : "Fail ini senarai servis. Pilih “Harga servis”.");
    }
    const table = tableWithBranches(rows, kind);
    const adaCawangan = table.some((t) => t.branch);
    const nama = adaCawangan ? cawangan : "";
    const lines = kind === "Service" ? serviceLines(table, nama, skipped) : itemLines(table, nama, skipped);
    if (!lines.length && adaCawangan) throw new Error(`Tiada harga untuk cawangan "${cawangan}" dalam fail ini.`);
    return { format: "sistem", lines, skipped };
  }

  const lajur = cariLajur(rows);
  if (!lajur) throw new Error("Tak jumpa lajur nama dan harga. Pastikan baris pertama ada tajuk, contohnya “Nama” dan “Harga”.");
  const lines: PriceLine[] = [];
  const umum = jenis === "servis" ? "Servis" : "Ubat dan barang";
  for (const row of rows.slice(lajur.at + 1)) {
    const name = teks(row[lajur.nama]).replace(/\s+/g, " ");
    if (!name) continue;
    if (NOT_FOR_PATIENTS.test(name)) { skipped.push({ name, reason: "panel, bayaran atau promosi" }); continue; }
    const price = parsePrice(teks(row[lajur.harga]).replace(/rm/gi, ""));
    if (!price) { skipped.push({ name, reason: "tiada harga" }); continue; }
    const kumpulan = lajur.kumpulan === -1 ? "" : teks(row[lajur.kumpulan]);
    const unit = lajur.unit === -1 ? "" : teks(row[lajur.unit]);
    const peta = jenis === "servis" ? SERVICE_CATEGORIES : ITEM_CATEGORIES;
    lines.push({
      group: peta[kumpulan.toUpperCase()] ?? (kumpulan || umum),
      name: name.slice(0, 200),
      ...price,
      ...(unit && unit !== "-" ? { unit: UNITS[unit.toUpperCase()] ?? unit.toLowerCase() } : {}),
    });
  }
  return { format: "biasa", lines: mergeLines(lines), skipped };
}

/** The FAQ with this kind of price replaced; the section is added before "## Temujanji" (or at the end) if it is missing. */
export function kemasFaq(faq: string, jenis: JenisHarga, lines: PriceLine[], now = new Date()): string {
  const date = now.toLocaleDateString("ms-MY", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "long", year: "numeric" });
  const order = Object.values(jenis === "servis" ? SERVICE_CATEGORIES : ITEM_CATEGORIES);
  const intro = jenis === "servis"
    ? `Harga tunai servis di cawangan ini, dikemas kini ${date}. Julat harga bermaksud harga sebenar bergantung pada rawatan yang diberi.`
    : `Harga jualan seunit di cawangan ini, dikemas kini ${date}. Unit dalam kurungan ialah unit harga itu.`;
  const body = `${intro}\n\n${renderGroups(lines, order)}`;
  const id = PENANDA[jenis];
  if (faq.includes(`<!-- ${id}:mula -->`) && faq.includes(`<!-- ${id}:tamat -->`)) return replaceSection(faq, id, body);
  const section = `## ${TAJUK[jenis]}\n\n<!-- ${id}:mula -->\n${body}\n<!-- ${id}:tamat -->\n\n`;
  const at = faq.search(/^## Temujanji/m);
  return at === -1 ? `${faq.trimEnd()}\n\n${section}` : `${faq.slice(0, at)}${section}${faq.slice(at)}`;
}
