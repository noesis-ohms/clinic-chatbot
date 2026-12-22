import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFaq, unfilledPlaceholders } from "../src/faq.ts";

test("the FAQ template loads and lists what the clinic still has to fill in", () => {
  const faq = loadFaq("faq.md");
  assert.ok(unfilledPlaceholders(faq).length > 0);
});

test("placeholders are found only where they are", () => {
  assert.deepEqual(unfilledPlaceholders("Sabtu: [ISI: waktu]\nAhad: tutup"), ["[ISI: waktu]"]);
  assert.deepEqual(unfilledPlaceholders("Ahad: tutup"), []);
});

test("an empty FAQ file is refused", () => {
  assert.throws(() => loadFaq("tests/fixtures/empty.md"), /empty/);
});
