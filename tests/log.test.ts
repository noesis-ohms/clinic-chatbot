import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appendRecord, readRecords, redactPatientText, redactReply, type ChatRecord } from "../src/log.ts";

const record: ChatRecord = {
  ts: "2026-12-11T02:00:00.000Z", conversationId: "c1", channel: "terminal", agentId: "kak-liza",
  question: "IC saya 900101-01-1234, telefon 012-345 6789, emel ali@contoh.my", reply: "Hubungi 07-000 0000. IC 900101011234 diterima.",
  kecemasan: false, maklumatTiada: false, perluStaf: false, refusal: false, fallbackUsed: false,
  latencyMs: 1200, usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
};

test("IC numbers, phone numbers and e-mails a patient types are masked", () => {
  assert.equal(redactPatientText(record.question), "IC saya [IC], telefon [telefon], emel [emel]");
  assert.equal(redactPatientText("+60123456789"), "[telefon]");
});

test("replies keep the clinic's phone number but mask IC numbers", () => {
  assert.equal(redactReply(record.reply), "Hubungi 07-000 0000. IC [IC] diterima.");
});

test("records are stored masked, readable only by the owner, and damaged lines are skipped", () => {
  const path = join(mkdtempSync(join(tmpdir(), "chatlog-")), "nested", "log.jsonl");
  appendRecord(path, record);
  appendFileSync(path, "{not json\n");
  appendRecord(path, { ...record, conversationId: "c2" });

  const read = readRecords(path);
  assert.deepEqual(read.map((r) => r.conversationId), ["c1", "c2"]);
  assert.doesNotMatch(readFileSync(path, "utf8"), /900101/);
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test("a missing log reads as empty", () => {
  assert.deepEqual(readRecords("no/such/file.jsonl"), []);
});
