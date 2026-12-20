import ExcelJS from "exceljs";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

// Puts the clinic system's price lists into faq.md, for one branch:
//   npm run import-harga -- --cawangan "KLINIK TERATAI AL-FATIH" \
//     --servis service_listing_report.xlsx --ubat inventory_listing_report.csv --panel coverage_payor_report.xlsx
// Each list replaces the text between its markers in faq.md, so the rest of the file is kept.
// Cost prices, stock and staff incentives in the exports are never copied.

/** Lines billed to a panel (by full or short panel name), payment steps, and promotions or discounts that may have ended, and placeholder lines the clinic asked to leave out. Matched against the item name. */
export const NOT_FOR_PATIENTS =
  /\b(AIA|ASP|E-?MAS|FOMEMA|PMCARE|IHP(MY|SG)?|MHC|MEDKAD|MEDNEFITS|HEALTH ?CONNECT|HEALTH ?METRICS|IXCHANGE|MBIP|MBJB|RAFFLES|RED ?ALERT|TNB|UTM|MADANI|PROTECT HEALTH|ALPRO)\b|\b(JUBM|HCT|HMT|IXC|MED-?K|MEDI-?G|MEDN|MPP|RED-?A|RF) CONSULTATION\b|\bCONSULTATION (JUBM|PS)\b|^SPECIAL CONSULTATION$|CO[ -]?PAYMENT|BALANCE|DEPOSIT|PROMO|DISCOUNT|DISKAUN/i;

export const SERVICE_CATEGORIES: Record<string, string> = {
  CONSULTATION: "Konsultasi dan caj am",
  "MEDICAL CHECKUP": "Pemeriksaan kesihatan",
  "SEND TO LAB": "Pakej pemeriksaan (makmal luar)",
  INVESTIGATION: "Ujian dan X-ray",
  "BLOOD TAKING": "Ujian darah",
  "INHOUSE LAB TEST": "Ujian makmal klinik",
  STOOL: "Ujian najis dan spirometri",
  "JAUNDICE TEST": "Ujian kuning bayi dan kehamilan",
  ULTRASOUND: "Ultrasound",
  GYNAE: "Sakit puan (gynae)",
  "MINOR SURGERIES": "Pembedahan kecil dan berkhatan",
  "WOUND DRESSING": "Rawatan luka",
  THERAPY: "Rawatan dan prosedur",
  INTRAARTICULAR: "Suntikan sendi",
  INJECTION: "Suntikan",
  OHD: "Kesihatan pekerjaan (OHD)",
  ORS: "Caj lain",
};

export const UNITS: Record<string, string> = {
  STRIP: "sekeping strip", BOTTLE: "sebotol", BOX: "sekotak", VIALS: "satu vial", PCS: "seunit", UNIT: "seunit", TUBE: "satu tiub",
  TABLET: "sebiji tablet", SACHET: "satu sachet", CAPSULE: "sebiji kapsul", INJ: "satu suntikan", PATCH: "satu tampal",
  TIN: "satu tin", PACK: "satu pek", ML: "satu ml", AMPOULE: "satu ampul", SPRAY: "satu semburan",
};

export const ITEM_CATEGORIES: Record<string, string> = {
  MEDICATION: "Ubat dan vaksin",
  PRODUCT: "Produk",
  CONSUMABLE: "Barang guna habis",
};

export interface PriceLine {
  group: string;
  name: string;
  min: number;
  max: number;
  unit?: string;
  sst?: boolean;
}

/** Reads "60", 60, "110 - 150" or "1,400.00" as a low and high price. */
export function parsePrice(value: unknown): { min: number; max: number } | null {
  const numbers = String(value ?? "")
    .split("-")
    .map((part) => Number(part.replace(/,/g, "").trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
  return numbers.length ? { min: Math.min(...numbers), max: Math.max(...numbers) } : null;
}

export function formatPrice(min: number, max: number): string {
  const money = (n: number) => `RM${Number.isInteger(n) ? n : n.toFixed(2)}`;
  return min === max ? money(min) : `${money(min)} hingga ${money(max)}`;
}

/** Joins lines for the same item in the same group into one, widening the price range. */
export function mergeLines(lines: PriceLine[]): PriceLine[] {
  const merged = new Map<string, PriceLine>();
  for (const line of lines) {
    const key = `${line.group}\u0000${line.name.toUpperCase()}`;
    const seen = merged.get(key);
    if (!seen) merged.set(key, { ...line });
    else {
      seen.min = Math.min(seen.min, line.min);
      seen.max = Math.max(seen.max, line.max);
      if (line.sst) seen.sst = true;
      if (seen.unit !== line.unit) seen.unit = undefined;
    }
  }
  return [...merged.values()].sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
}

export function renderGroups(lines: PriceLine[], groupOrder: string[]): string {
  const groups = [...new Set([...groupOrder.filter((g) => lines.some((l) => l.group === g)), ...lines.map((l) => l.group)])];
  return groups
    .map((group) => {
      const rows = lines
        .filter((line) => line.group === group)
        .map((line) => `- ${line.name}: ${formatPrice(line.min, line.max)}${line.unit ? ` (${line.unit})` : ""}${line.sst ? " (SST)" : ""}`);
      return `### ${group}\n\n${rows.join("\n")}`;
    })
    .join("\n\n");
}

/** Minimal CSV reader for the clinic system's exports: quoted fields, commas and doubled quotes. */
export function parseCsv(text: string, delimiter = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** Rows under a header row, as objects, each tagged with the branch heading above it. */
export function tableWithBranches(rows: unknown[][], firstHeader: string): { branch: string; row: Record<string, unknown> }[] {
  const headerAt = rows.findIndex((row) => String(row[0] ?? "").replace(/^﻿/, "") === firstHeader);
  if (headerAt === -1) throw new Error(`No "${firstHeader}" header row found`);
  const header = rows[headerAt]!.map((cell) => String(cell ?? "").replace(/^﻿/, ""));
  const out: { branch: string; row: Record<string, unknown> }[] = [];
  let branch = "";
  for (const cells of rows.slice(headerAt + 1)) {
    const filled = cells.filter((cell) => cell !== null && cell !== undefined && String(cell) !== "");
    if (filled.length === 0) continue;
    if (filled.length === 1 && cells[0]) { branch = String(cells[0]).trim(); continue; }
    out.push({ branch, row: Object.fromEntries(header.map((name, i) => [name, cells[i]])) });
  }
  return out;
}

async function readSheet(path: string): Promise<unknown[][]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(path);
  const sheet = workbook.worksheets[0]!;
  const rows: unknown[][] = [];
  sheet.eachRow({ includeEmpty: true }, (row) => {
    const values = row.values as unknown[];
    rows.push(values.slice(1).map((v) => (v && typeof v === "object" && "result" in v ? (v as { result: unknown }).result : v)));
  });
  return rows;
}

const sameBranch = (a: string, b: string) => a.replace(/[^A-Z]/gi, "").toUpperCase() === b.replace(/[^A-Z]/gi, "").toUpperCase();

export interface Skipped { name: string; reason: string }

export function serviceLines(rows: { branch: string; row: Record<string, unknown> }[], branch: string, skipped: Skipped[]): PriceLine[] {
  const lines: PriceLine[] = [];
  for (const { branch: from, row } of rows) {
    if (!sameBranch(from, branch)) continue;
    const name = String(row["Service"] ?? "").trim();
    const price = parsePrice(row["Cash Price"]);
    if (!name) continue;
    if (NOT_FOR_PATIENTS.test(name)) { skipped.push({ name, reason: "panel, bayaran atau promosi" }); continue; }
    if (!price) { skipped.push({ name, reason: "tiada harga" }); continue; }
    const category = String(row["Category"] ?? "").trim();
    lines.push({ group: SERVICE_CATEGORIES[category] ?? category, name, ...price });
  }
  return mergeLines(lines);
}

export function itemLines(rows: { branch: string; row: Record<string, unknown> }[], branch: string, skipped: Skipped[]): PriceLine[] {
  const lines: PriceLine[] = [];
  for (const { branch: from, row } of rows) {
    if (!sameBranch(from, branch)) continue;
    const name = String(row["Product"] ?? "").trim();
    if (!name || !row["Type"]) continue;
    if (row["Sellable"] !== "Yes") { skipped.push({ name, reason: "tidak dijual" }); continue; }
    if (row["Controlled Medication?"] === "Yes") { skipped.push({ name, reason: "ubat kawalan" }); continue; }
    if (NOT_FOR_PATIENTS.test(name)) { skipped.push({ name, reason: "panel, bayaran atau promosi" }); continue; }
    const price = parsePrice(row["Selling Price"]);
    if (!price) { skipped.push({ name, reason: "tiada harga" }); continue; }
    const uom = [row["Dispensing UoM"], row["Storage UoM"]].map((v) => String(v ?? "").trim()).find((v) => v && v !== "-");
    const category = String(row["Category"] ?? "").trim();
    lines.push({
      group: ITEM_CATEGORIES[category] ?? category,
      name,
      ...price,
      unit: uom ? UNITS[uom] ?? uom.toLowerCase() : undefined,
      sst: Number(row["Tax Rate"] ?? 0) > 0,
    });
  }
  return mergeLines(lines);
}

export function panelNames(rows: unknown[][]): string[] {
  return tableWithBranches(rows, "Name")
    .map(({ row }) => row)
    .filter((row) => String(row["Status"] ?? "").trim() === "Active")
    .map((row) => String(row["Name"]).trim())
    .sort((a, b) => a.localeCompare(b));
}

/** Replaces the text between `<!-- id:mula -->` and `<!-- id:tamat -->`. */
export function replaceSection(doc: string, id: string, body: string): string {
  const start = `<!-- ${id}:mula -->`;
  const end = `<!-- ${id}:tamat -->`;
  const from = doc.indexOf(start);
  const to = doc.indexOf(end);
  if (from === -1 || to === -1 || to < from) throw new Error(`faq.md has no ${start} ... ${end} markers`);
  return `${doc.slice(0, from + start.length)}\n${body.trim()}\n${doc.slice(to)}`;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      cawangan: { type: "string" },
      servis: { type: "string" },
      ubat: { type: "string" },
      panel: { type: "string" },
      faq: { type: "string", default: "faq.md" },
    },
  });
  const branch = values.cawangan;
  if (!branch) throw new Error('Give the branch as it appears in the reports, e.g. --cawangan "KLINIK TERATAI AL-FATIH"');
  let doc = readFileSync(values.faq, "utf8");
  const skipped: Skipped[] = [];
  const date = new Date().toLocaleDateString("ms-MY", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "long", year: "numeric" });

  if (values.servis) {
    const lines = serviceLines(tableWithBranches(await readSheet(values.servis), "Service"), branch, skipped);
    if (!lines.length) throw new Error(`No services found for "${branch}" in ${values.servis}`);
    doc = replaceSection(doc, "harga-servis", `Harga tunai servis di cawangan ini, dikemas kini ${date}. Julat harga bermaksud harga sebenar bergantung pada rawatan yang diberi.\n\n${renderGroups(lines, Object.values(SERVICE_CATEGORIES))}`);
    console.log(`Servis: ${lines.length} baris`);
  }
  if (values.ubat) {
    const lines = itemLines(tableWithBranches(parseCsv(readFileSync(values.ubat, "utf8")), "Product"), branch, skipped);
    if (!lines.length) throw new Error(`No items found for "${branch}" in ${values.ubat}`);
    doc = replaceSection(doc, "harga-ubat", `Harga jualan seunit di cawangan ini, dikemas kini ${date}. Unit dalam kurungan ialah unit harga itu. Item bertanda (SST) dikenakan SST 6% bagi pesakit bukan warganegara.\n\n${renderGroups(lines, Object.values(ITEM_CATEGORIES))}`);
    console.log(`Ubat dan barang: ${lines.length} baris`);
  }
  if (values.panel) {
    const names = panelNames(await readSheet(values.panel));
    doc = replaceSection(doc, "panel", `Panel insurans dan syarikat yang aktif, dikemas kini ${date}:\n\n${names.map((n) => `- ${n}`).join("\n")}`);
    console.log(`Panel aktif: ${names.length}`);
  }
  writeFileSync(values.faq, doc);
  const counts = skipped.reduce<Record<string, number>>((acc, s) => ({ ...acc, [s.reason]: (acc[s.reason] ?? 0) + 1 }), {});
  console.log(`Tidak dimasukkan: ${JSON.stringify(counts)}`);
  for (const s of skipped) console.log(`  - ${s.name} (${s.reason})`);
}
