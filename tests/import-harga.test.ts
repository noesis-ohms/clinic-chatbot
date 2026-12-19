import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatPrice, itemLines, mergeLines, parseCsv, parsePrice, renderGroups, replaceSection, serviceLines, type Skipped,
} from "../src/import-harga.ts";

const BRANCH = "KLINIK TERATAI AL-FATIH";
const at = (row: Record<string, unknown>, branch = BRANCH) => ({ branch, row });

test("parsePrice reads numbers, ranges and thousands", () => {
  assert.deepEqual(parsePrice(60), { min: 60, max: 60 });
  assert.deepEqual(parsePrice("110 - 150"), { min: 110, max: 150 });
  assert.deepEqual(parsePrice("1,400.00"), { min: 1400, max: 1400 });
  assert.equal(parsePrice(0), null);
  assert.equal(parsePrice(""), null);
});

test("formatPrice writes RM and ranges", () => {
  assert.equal(formatPrice(30, 30), "RM30");
  assert.equal(formatPrice(19.8, 19.8), "RM19.80");
  assert.equal(formatPrice(12, 20), "RM12 hingga RM20");
});

test("mergeLines joins duplicates into a range", () => {
  const merged = mergeLines([
    { group: "A", name: "URIC ACID", min: 12, max: 12 },
    { group: "A", name: "URIC ACID", min: 20, max: 20 },
  ]);
  assert.deepEqual(merged, [{ group: "A", name: "URIC ACID", min: 12, max: 20 }]);
});

test("serviceLines keeps one branch and drops panel, payment and zero-price lines", () => {
  const skipped: Skipped[] = [];
  const lines = serviceLines(
    [
      at({ Service: "CONSULTATION", Category: "CONSULTATION", "Cash Price": "25 - 100" }),
      at({ Service: "AIA CONSULTATION", Category: "CONSULTATION", "Cash Price": 30 }),
      at({ Service: "HCT CONSULTATION", Category: "CONSULTATION", "Cash Price": 30 }),
      at({ Service: "CO PAYMENT AIA", Category: "CONSULTATION", "Cash Price": 10 }),
      at({ Service: "ECG PROMOTION", Category: "INVESTIGATION", "Cash Price": 20 }),
      at({ Service: "INFLUENZA TEST", Category: "INVESTIGATION", "Cash Price": 0 }),
      at({ Service: "ECG", Category: "INVESTIGATION", "Cash Price": 40 }, "KLINIK TROPIKA AL FATIH"),
    ],
    BRANCH,
    skipped,
  );
  assert.deepEqual(lines.map((l) => l.name), ["CONSULTATION"]);
  assert.equal(lines[0]!.group, "Konsultasi dan caj am");
  assert.equal(skipped.length, 5);
});

test("itemLines keeps sellable, uncontrolled, priced items with unit and SST", () => {
  const skipped: Skipped[] = [];
  const base = { Type: "Stock", Category: "MEDICATION", Sellable: "Yes", "Controlled Medication?": "No", "Tax Rate": "6.00" };
  const lines = itemLines(
    [
      at({ ...base, Product: "CAP OMEPRAZOLE 20MG", "Selling Price": "10.00", "Dispensing UoM": "STRIP", "Storage UoM": "BOX" }),
      at({ ...base, Product: "BANDAGE", Category: "CONSUMABLE", "Tax Rate": "0.00", "Selling Price": "3.00", "Dispensing UoM": "-", "Storage UoM": "PCS" }),
      at({ ...base, Product: "TAB SERTRALINE", "Controlled Medication?": "Yes", "Selling Price": "5.00" }),
      at({ ...base, Product: "SAMPLE", Sellable: "No", "Selling Price": "5.00" }),
    ],
    BRANCH,
    skipped,
  );
  assert.equal(renderGroups(lines, ["Ubat dan vaksin", "Barang guna habis"]),
    "### Ubat dan vaksin\n\n- CAP OMEPRAZOLE 20MG: RM10 (sekeping strip) (SST)\n\n### Barang guna habis\n\n- BANDAGE: RM3 (seunit)");
  assert.deepEqual(skipped.map((s) => s.reason), ["ubat kawalan", "tidak dijual"]);
});

test("parseCsv handles quotes, commas and CRLF", () => {
  assert.deepEqual(parseCsv('a,"b, c","d ""e"""\r\n1,2,3\n'), [["a", "b, c", 'd "e"'], ["1", "2", "3"]]);
});

test("replaceSection swaps only the text between markers", () => {
  const doc = "top\n<!-- x:mula -->\nold\n<!-- x:tamat -->\nbottom";
  assert.equal(replaceSection(doc, "x", "new"), "top\n<!-- x:mula -->\nnew\n<!-- x:tamat -->\nbottom");
  assert.throws(() => replaceSection(doc, "y", "new"));
});
