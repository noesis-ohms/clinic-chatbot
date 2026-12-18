import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { appointmentUpdateText, bookingContext, bookingReply, dayLabel, fatihBooker, validBookingDate } from "../src/fatih.ts";

const tempahan = { tarikh: "2026-12-21", masa: "petang" as const, nama: "Ali", sebab: "Demam", doktor: null };

test("dates are from tomorrow to under a year, in Malaysian time", () => {
  const now = new Date("2026-12-18T17:00:00Z"); // 19 Dec, 1 a.m. in Malaysia
  assert.equal(validBookingDate("2026-12-19", now), false);
  assert.equal(validBookingDate("2026-12-20", now), true);
  assert.equal(validBookingDate("2027-12-18", now), true);
  assert.equal(validBookingDate("2027-12-19", now), false);
  assert.equal(validBookingDate("2027-02-30", now), false);
  assert.match(bookingContext(now).today, /\(2026-12-19\)$/);
  assert.match(dayLabel("2026-12-21"), /Isnin.*21.*Disember.*2026/);
});

test("each status gets a reply that never says the appointment is confirmed", () => {
  for (const status of ["requested", "duplicate", "staff_followup", "already_waiting", "invalid", "error"] as const) {
    const text = bookingReply(status, tempahan);
    assert.ok(text.length > 20);
    assert.doesNotMatch(text, /sudah disahkan|telah disahkan/);
  }
  assert.match(bookingReply("requested", tempahan), /Isnin.*waktu petang.*belum disahkan/);
  assert.match(bookingReply("error", tempahan), /012-600 9784/);
});

test("the booker sends the request to Fatih with the token and reads its answer", async () => {
  const seen: { auth?: string; body?: Record<string, unknown> }[] = [];
  const answers = [[200, { status: "requested" }], [422, { message: "bad date" }], [500, {}], [200, { status: "odd" }]] as const;
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    seen.push({ auth: req.headers.authorization, body: JSON.parse(raw) });
    const [code, body] = answers[seen.length - 1]!;
    res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const book = fatihBooker({ baseUrl: base, token: "t0k", branchId: 3 });
  const errors = console.error;
  console.error = () => {};
  try {
    assert.equal(await book("60123456789", "wamid.1", tempahan), "requested");
    assert.equal(await book("60123456789", "wamid.2", tempahan), "invalid");
    assert.equal(await book("60123456789", "wamid.3", tempahan), "error");
    assert.equal(await book("60123456789", "wamid.4", tempahan), "error");
    assert.equal(seen[0]!.auth, "Bearer t0k");
    assert.deepEqual(seen[0]!.body, {
      message_id: "wamid.1", phone: "60123456789", branch_id: 3, date: "2026-12-21", time: "petang", name: "Ali", reason: "Demam", doctor: null,
    });
    server.close();
    assert.equal(await book("60123456789", "wamid.5", tempahan), "error"); // Fatih unreachable
  } finally {
    console.error = errors;
    server.close();
  }
});

test("the bot's fixed messages stay within 50 words", () => {
  const words = (text: string) => text.split(/\s+/).length;
  for (const status of ["requested", "duplicate", "staff_followup", "already_waiting", "invalid", "error"] as const) {
    assert.ok(words(bookingReply(status, tempahan)) <= 50, status);
  }
  for (const status of ["booked", "declined"] as const) {
    const update = { appointmentId: 1, status, phone: "60123456789", date: "2026-12-21", time: "10:30", branch: "Klinik Teratai", branchPhone: "012-600 9784" };
    assert.ok(words(appointmentUpdateText(update).text) <= 50, status);
  }
});
