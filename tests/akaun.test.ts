import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadAgentTeam } from "../src/agents.ts";
import { createDashboardServer } from "../src/dashboard.ts";
import { appendRecord } from "../src/log.ts";
import { Akaun, LoginLimiter, makeSession, readSession } from "../src/pengguna.ts";

const team = loadAgentTeam("agents");
const JSON_POST = { "Content-Type": "application/json", "X-Dashboard": "1" };

async function start(inbox?: { url: string; token: string }) {
  const dir = mkdtempSync(join(tmpdir(), "akaun-"));
  const logPath = join(dir, "log.jsonl");
  appendRecord(logPath, {
    ts: new Date().toISOString(), conversationId: "c1", channel: "whatsapp", agentId: "kak-liza", question: "Nak cakap dengan staf", reply: "Okay.",
    kecemasan: false, maklumatTiada: false, perluStaf: true, refusal: false, fallbackUsed: false, latencyMs: 900, telefon: "60123456789",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
  });
  const server = createDashboardServer({
    logPath, team, password: "rahsia-lama", usersPath: join(dir, "pengguna.json"), kesPath: join(dir, "kes.json"),
    secret: Buffer.alloc(32, 7), otakPath: join(dir, "otak.json"), dataDir: dir, inbox,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, dir, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

function cookieOf(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0]!;
}

async function post(base: string, path: string, body: unknown, cookie = "") {
  return fetch(`${base}${path}`, { method: "POST", headers: { ...JSON_POST, Cookie: cookie }, body: JSON.stringify(body) });
}

test("first sign-in creates the master admin with the old dashboard password", async () => {
  const { base, close } = await start();
  try {
    assert.equal((await fetch(`${base}/login.html`)).status, 200);
    assert.equal((await fetch(`${base}/privasi.html`)).status, 200);
    assert.equal((await fetch(`${base}/privasi.css`)).status, 200);
    const page = await fetch(`${base}/`, { redirect: "manual" });
    assert.equal(page.status, 302);
    assert.match(page.headers.get("location") ?? "", /^login\.html/);
    assert.equal((await fetch(`${base}/api/stats`)).status, 401);
    assert.deepEqual(await (await fetch(`${base}/api/masuk/status`)).json(), { perluMula: true });

    const account = { nama: "Farhan", username: "farhan", password: "kuat12345" };
    assert.equal((await post(base, "/api/masuk/mula", { ...account, kataLaluanLama: "salah" })).status, 401);
    const made = await post(base, "/api/masuk/mula", { ...account, kataLaluanLama: "rahsia-lama" });
    assert.equal(made.status, 201);
    const cookie = cookieOf(made);
    assert.match(made.headers.get("set-cookie") ?? "", /HttpOnly; SameSite=Strict/);

    // Only once.
    assert.equal((await post(base, "/api/masuk/mula", { ...account, username: "lain", kataLaluanLama: "rahsia-lama" })).status, 409);
    assert.deepEqual(await (await fetch(`${base}/api/masuk/status`)).json(), { perluMula: false });

    const saya = await (await fetch(`${base}/api/saya`, { headers: { Cookie: cookie } })).json();
    assert.equal(saya.peranan, "masteradmin");
    assert.equal((await fetch(`${base}/api/stats`, { headers: { Cookie: cookie } })).status, 200);

    // Wrong password, then the right one.
    assert.equal((await post(base, "/api/masuk", { username: "farhan", password: "salah123" })).status, 401);
    assert.equal((await post(base, "/api/masuk", { username: "farhan", password: "kuat12345" })).status, 200);
    // Sign-in needs the dashboard's own header.
    const bare = await fetch(`${base}/api/masuk`, { method: "POST", body: JSON.stringify({ username: "farhan", password: "kuat12345" }) });
    assert.equal(bare.status, 403);
  } finally {
    await close();
  }
});

/** A master admin makes an invite; the invited person opens it and makes their account. Returns their cookie. */
async function invite(base: string, admin: string, peranan: string, username: string) {
  const made = await post(base, "/api/pengguna/jemput", { peranan, nota: username }, admin);
  assert.equal(made.status, 201);
  const { token } = await made.json();
  const joined = await post(base, `/api/sertai/${token}`, { nama: username.toUpperCase(), username, password: "sendiri123" });
  assert.equal(joined.status, 201);
  return cookieOf(joined);
}

test("roles: staff cannot train the bot or manage accounts; manager cannot manage accounts", async () => {
  const { base, close } = await start();
  try {
    const admin = cookieOf(await post(base, "/api/masuk/mula", { nama: "Admin", username: "admin", password: "kuat12345", kataLaluanLama: "rahsia-lama" }));
    const staff = await invite(base, admin, "staff", "siti");
    const manager = await invite(base, admin, "manager", "ali");
    const users = await (await fetch(`${base}/api/pengguna`, { headers: { Cookie: admin } })).json();
    assert.equal(JSON.stringify(users).includes("hash"), false);
    assert.equal(users.pengguna.find((u: { username: string }) => u.username === "siti").dijemputOleh, "Admin");

    assert.equal((await fetch(`${base}/api/stats`, { headers: { Cookie: staff } })).status, 200);
    assert.equal((await fetch(`${base}/api/kandungan/faq`, { headers: { Cookie: staff } })).status, 403);
    assert.equal((await fetch(`${base}/api/otak`, { headers: { Cookie: staff } })).status, 403);
    assert.equal((await fetch(`${base}/api/log-mesej`, { headers: { Cookie: staff } })).status, 403);
    assert.equal((await fetch(`${base}/log-mesej.html`, { headers: { Cookie: staff }, redirect: "manual" })).status, 302);
    assert.equal((await fetch(`${base}/api/pengguna`, { headers: { Cookie: staff } })).status, 403);
    assert.equal((await post(base, "/api/pengguna/jemput", { peranan: "staff" }, staff)).status, 403);
    const latih = await fetch(`${base}/latih.html`, { headers: { Cookie: staff }, redirect: "manual" });
    assert.equal(latih.status, 302);

    assert.equal((await fetch(`${base}/api/otak`, { headers: { Cookie: manager } })).status, 200);
    assert.equal((await fetch(`${base}/latih.html`, { headers: { Cookie: manager } })).status, 200);
    assert.equal((await fetch(`${base}/api/pengguna`, { headers: { Cookie: manager } })).status, 403);

    // Turning an account off ends its session at once.
    assert.equal((await post(base, "/api/pengguna/siti", { aktif: false }, admin)).status, 200);
    assert.equal((await fetch(`${base}/api/stats`, { headers: { Cookie: staff } })).status, 401);
    assert.equal((await post(base, "/api/masuk", { username: "siti", password: "sendiri123" })).status, 401);
  } finally {
    await close();
  }
});

test("invite links: the role is set by the master admin, a link works once, and can be cancelled", async () => {
  const { base, close } = await start();
  try {
    const admin = cookieOf(await post(base, "/api/masuk/mula", { nama: "Admin", username: "admin", password: "kuat12345", kataLaluanLama: "rahsia-lama" }));
    const { token, jemputan } = await (await post(base, "/api/pengguna/jemput", { peranan: "manager", nota: "Kak Ana" }, admin)).json();
    assert.equal(jemputan.peranan, "manager");

    // The page sees the role before signing in; a wrong token does not.
    assert.deepEqual(Object.keys(await (await fetch(`${base}/api/sertai/${token}`)).json()).sort(), ["nota", "oleh", "peranan", "tamat"]);
    assert.equal((await fetch(`${base}/api/sertai/${"x".repeat(32)}`)).status, 404);
    assert.equal((await fetch(`${base}/jemput.html`)).status, 200);

    // The person cannot pick their own role.
    const joined = await post(base, `/api/sertai/${token}`, { nama: "Ana", username: "ana", password: "sendiri123", peranan: "masteradmin" });
    assert.equal(joined.status, 201);
    assert.equal((await (await fetch(`${base}/api/saya`, { headers: { Cookie: cookieOf(joined) } })).json()).peranan, "manager");

    // Once only.
    assert.equal((await post(base, `/api/sertai/${token}`, { nama: "Lain", username: "lain", password: "sendiri123" })).status, 400);

    // A cancelled invite stops working.
    const second = await (await post(base, "/api/pengguna/jemput", { peranan: "staff" }, admin)).json();
    let list = await (await fetch(`${base}/api/pengguna`, { headers: { Cookie: admin } })).json();
    assert.equal(list.jemputan.length, 1);
    assert.equal(JSON.stringify(list).includes(second.token), false);
    assert.equal((await post(base, `/api/pengguna/jemput/${second.jemputan.id}/batal`, {}, admin)).status, 200);
    assert.equal((await fetch(`${base}/api/sertai/${second.token}`)).status, 404);
    list = await (await fetch(`${base}/api/pengguna`, { headers: { Cookie: admin } })).json();
    assert.equal(list.jemputan.length, 0);
  } finally {
    await close();
  }
});

test("the owner: several master admins, but only the owner makes or changes them", async () => {
  const { base, close } = await start();
  try {
    const owner = cookieOf(await post(base, "/api/masuk/mula", { nama: "Farhan", username: "farhan", password: "kuat12345", kataLaluanLama: "rahsia-lama" }));
    assert.equal((await (await fetch(`${base}/api/saya`, { headers: { Cookie: owner } })).json()).pemilik, true);
    const admin2 = await invite(base, owner, "masteradmin", "admin2");
    const admin3 = await invite(base, owner, "masteradmin", "admin3");
    assert.equal((await (await fetch(`${base}/api/saya`, { headers: { Cookie: admin2 } })).json()).pemilik, false);

    // Another master admin can invite staff and managers, not master admins.
    assert.equal((await post(base, "/api/pengguna/jemput", { peranan: "masteradmin" }, admin2)).status, 400);
    const staff = await invite(base, admin2, "staff", "siti");
    assert.ok(staff);
    assert.equal((await post(base, "/api/pengguna/siti", { peranan: "manager" }, admin2)).status, 200);
    assert.equal((await post(base, "/api/pengguna/siti", { peranan: "masteradmin" }, admin2)).status, 400);

    // ...and cannot touch the owner or another master admin.
    for (const change of [{ aktif: false }, { peranan: "staff" }, { password: "rampas12345" }]) {
      assert.equal((await post(base, "/api/pengguna/farhan", change, admin2)).status, 400);
      assert.equal((await post(base, "/api/pengguna/admin3", change, admin2)).status, 400);
    }

    // The owner can change master admins, but not turn their own account off.
    assert.equal((await post(base, "/api/pengguna/admin3", { peranan: "manager" }, owner)).status, 200);
    assert.equal((await fetch(`${base}/api/pengguna`, { headers: { Cookie: admin3 } })).status, 401);
    assert.equal((await post(base, "/api/pengguna/farhan", { aktif: false }, owner)).status, 400);
  } finally {
    await close();
  }
});

test("accounts made before owners existed: the first master admin becomes the owner", () => {
  const dir = mkdtempSync(join(tmpdir(), "pemilik-"));
  const path = join(dir, "pengguna.json");
  const old = new Akaun(path);
  old.add({ username: "farhan", nama: "Farhan", peranan: "masteradmin", password: "kuat12345" });
  old.add({ username: "ali", nama: "Ali", peranan: "masteradmin", password: "kuat12345" });
  const data = JSON.parse(readFileSync(path, "utf8"));
  for (const user of data.pengguna) delete user.pemilik;
  writeFileSync(path, JSON.stringify(data));
  const akaun = new Akaun(path);
  assert.equal(akaun.find("farhan")?.pemilik, true);
  assert.equal(akaun.find("ali")?.pemilik, undefined);
});

test("profile: a user changes their own name and password", async () => {
  const { base, close } = await start();
  try {
    const cookie = cookieOf(await post(base, "/api/masuk/mula", { nama: "Admin", username: "admin", password: "kuat12345", kataLaluanLama: "rahsia-lama" }));
    assert.equal((await post(base, "/api/saya", { password: "baru12345", passwordLama: "salah" }, cookie)).status, 400);
    const changed = await post(base, "/api/saya", { nama: "Dr Admin", password: "baru12345", passwordLama: "kuat12345" }, cookie);
    assert.equal(changed.status, 200);
    // The old session ends with the old password; the reply carries a new one.
    assert.equal((await fetch(`${base}/api/stats`, { headers: { Cookie: cookie } })).status, 401);
    const fresh = cookieOf(changed);
    assert.equal((await (await fetch(`${base}/api/saya`, { headers: { Cookie: fresh } })).json()).nama, "Dr Admin");
    assert.equal((await post(base, "/api/masuk", { username: "admin", password: "baru12345" })).status, 200);
  } finally {
    await close();
  }
});

test("checklist: staff tick a case done with their name and a note", async () => {
  const { base, close } = await start();
  try {
    const cookie = cookieOf(await post(base, "/api/masuk/mula", { nama: "Kak Ana", username: "ana", password: "kuat12345", kataLaluanLama: "rahsia-lama" }));
    let stats = await (await fetch(`${base}/api/stats?range=today`, { headers: { Cookie: cookie } })).json();
    assert.equal(stats.flagged.length, 1);
    assert.equal(stats.flagged[0].status?.selesai, undefined);

    assert.equal((await post(base, "/api/kes/c1", { selesai: true, nota: "Dah telefon" }, cookie)).status, 200);
    stats = await (await fetch(`${base}/api/stats?range=today`, { headers: { Cookie: cookie } })).json();
    assert.equal(stats.flagged[0].status.selesai, true);
    assert.equal(stats.flagged[0].status.oleh, "Kak Ana");
    assert.equal(stats.flagged[0].status.nota, "Dah telefon");

    assert.equal((await post(base, "/api/kes/c1", { selesai: false }, cookie)).status, 200);
    stats = await (await fetch(`${base}/api/stats?range=today`, { headers: { Cookie: cookie } })).json();
    assert.equal(stats.flagged[0].status.selesai, false);
  } finally {
    await close();
  }
});

test("a staff reply from the inbox carries the staff member's name", async () => {
  let seen: unknown;
  const fake = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c)).on("end", () => {
      seen = JSON.parse(raw);
      res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  const { base, close } = await start({ url: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`, token: "t" });
  try {
    const cookie = cookieOf(await post(base, "/api/masuk/mula", { nama: "Kak Ana", username: "ana", password: "kuat12345", kataLaluanLama: "rahsia-lama" }));
    assert.equal((await post(base, "/api/inbox/60123456789/hantar", { teks: "Hai", oleh: "Orang lain" }, cookie)).status, 200);
    assert.deepEqual(seen, { teks: "Hai", oleh: "Kak Ana" });
  } finally {
    await close();
    await new Promise<void>((resolve) => fake.close(() => resolve()));
  }
});

test("passwords are hashed, sessions are signed, and sign-in failures are limited", async () => {
  const akaun = new Akaun(null);
  assert.equal(akaun.add({ username: "AB", nama: "x", peranan: "staff", password: "kuat12345" }) !== null, true);
  assert.equal(akaun.add({ username: "ali", nama: "Ali", peranan: "staff", password: "pendek" }) !== null, true);
  assert.equal(akaun.add({ username: "ali", nama: "Ali", peranan: "boss", password: "kuat12345" }) !== null, true);
  assert.equal(akaun.add({ username: "ali", nama: "Ali", peranan: "staff", password: "kuat12345" }), null);
  assert.equal((await akaun.login("ali", "kuat12345"))?.username, "ali");
  assert.equal(await akaun.login("ali", "salah"), null);

  const secret = Buffer.alloc(32, 1);
  const value = makeSession(secret, akaun.find("ali")!);
  assert.equal(readSession(secret, akaun, `klinik_sesi=${value}`)?.user.username, "ali");
  assert.equal(readSession(Buffer.alloc(32, 2), akaun, `klinik_sesi=${value}`), null);
  const tampered = value.slice(0, -2) + (value.endsWith("A") ? "BB" : "AA");
  assert.equal(readSession(secret, akaun, `klinik_sesi=${tampered}`), null);

  const limiter = new LoginLimiter();
  for (let i = 0; i < 10; i++) limiter.fail("1.2.3.4");
  assert.equal(limiter.blocked("1.2.3.4"), true);
  assert.equal(limiter.blocked("5.6.7.8"), false);
});

test("the accounts file keeps no plain passwords", async () => {
  const { base, dir, close } = await start();
  try {
    await post(base, "/api/masuk/mula", { nama: "Admin", username: "admin", password: "kuat12345", kataLaluanLama: "rahsia-lama" });
    const file = readFileSync(join(dir, "pengguna.json"), "utf8");
    assert.equal(file.includes("kuat12345"), false);
  } finally {
    await close();
  }
});

test("password guesses sent all at once are still limited", async () => {
  const { base, close } = await start();
  try {
    await post(base, "/api/masuk/mula", { nama: "Admin", username: "admin", password: "kuat12345", kataLaluanLama: "rahsia-lama" });
    const codes = await Promise.all(Array.from({ length: 30 }, (_, i) => post(base, "/api/masuk", { username: "admin", password: `salah${i}xx` }).then((r) => r.status)));
    assert.equal(codes.filter((c) => c === 401).length, 10);
    assert.equal(codes.filter((c) => c === 429).length, 20);
  } finally {
    await close();
  }
});

test("the monthly cost report and the bot's cost are for the owner only, other master admins included", async () => {
  const { base, close } = await start();
  try {
    const owner = cookieOf(await post(base, "/api/masuk/mula", { nama: "Farhan", username: "farhan", password: "kuat12345", kataLaluanLama: "rahsia-lama" }));
    const admin = await invite(base, owner, "masteradmin", "kedua");
    const manager = await invite(base, owner, "manager", "ali");
    for (const cookie of [admin, manager]) {
      assert.equal((await fetch(`${base}/api/laporan`, { headers: { Cookie: cookie } })).status, 403);
      assert.equal((await fetch(`${base}/laporan.html`, { headers: { Cookie: cookie }, redirect: "manual" })).status, 302);
      assert.equal((await (await fetch(`${base}/api/stats`, { headers: { Cookie: cookie } })).json()).totals.costUsd, null);
    }
    assert.equal(typeof (await (await fetch(`${base}/api/stats`, { headers: { Cookie: owner } })).json()).totals.costUsd, "number");
    const res = await fetch(`${base}/api/laporan?caj=20`, { headers: { Cookie: owner } });
    assert.equal(res.status, 200);
    const laporan = await res.json();
    assert.equal(laporan.mesej, 1);
    assert.equal(laporan.cajPeratus, 20);
    assert.equal(laporan.serverRm, 500);
    assert.equal(typeof laporan.token.input, "number");
    assert.equal((await (await fetch(`${base}/api/laporan?server=300`, { headers: { Cookie: owner } })).json()).serverRm, 300);
    assert.equal(laporan.olehNama, "Farhan");
    assert.equal((await fetch(`${base}/laporan.html`, { headers: { Cookie: owner } })).status, 200);
  } finally {
    await close();
  }
});

test("the owner sees who trained the bot and what they put in; nobody else does", async () => {
  const { base, close } = await start();
  try {
    const owner = cookieOf(await post(base, "/api/masuk/mula", { nama: "Farhan", username: "farhan", password: "kuat12345", kataLaluanLama: "rahsia-lama" }));
    const admin = await invite(base, owner, "masteradmin", "kedua");
    const manager = await invite(base, owner, "manager", "ali");
    const faq = (await (await fetch(`${base}/api/kandungan/faq`, { headers: { Cookie: manager } })).json()).teks as string;
    assert.equal((await post(base, "/api/kandungan/faq", { teks: `${faq}\n- Parkir percuma di depan klinik.` }, manager)).status, 200);
    assert.equal((await post(base, "/api/otak", { jenis: "jawapan", soalan: "Ada parkir?", jawapan: "Ada, percuma." }, manager)).status, 201);
    const lesson = (await (await fetch(`${base}/api/otak`, { headers: { Cookie: admin } })).json()).items[0];
    assert.equal((await post(base, `/api/otak/${lesson.id}`, { status: "tolak" }, admin)).status, 200);
    // Saving with nothing changed is not counted.
    const now = (await (await fetch(`${base}/api/kandungan/faq`, { headers: { Cookie: manager } })).json()).teks;
    assert.equal((await post(base, "/api/kandungan/faq", { teks: now }, manager)).status, 200);

    for (const cookie of [admin, manager]) {
      assert.equal((await fetch(`${base}/api/aktiviti`, { headers: { Cookie: cookie } })).status, 403);
      assert.equal((await fetch(`${base}/aktiviti.html`, { headers: { Cookie: cookie }, redirect: "manual" })).status, 302);
    }
    const res = await fetch(`${base}/api/aktiviti?hari=7`, { headers: { Cookie: owner } });
    assert.equal(res.status, 200);
    const a = await res.json();
    assert.equal(a.jumlah, 3);
    assert.deepEqual(a.orang.map((o: { nama: string; jumlah: number }) => [o.nama, o.jumlah]), [["ALI", 2], ["KEDUA", 1]]);
    assert.deepEqual(a.senarai.map((x: { jenis: string }) => x.jenis), ["otak_tolak", "otak_tambah", "faq"]);
    assert.match(a.senarai[2].ringkas, /Parkir percuma/);
    assert.equal(a.senarai[2].tambah, 1);
    assert.equal(a.hari.length, 7);
    assert.equal(a.hari.at(-1).jumlah, 3);
    assert.equal((await fetch(`${base}/aktiviti.html`, { headers: { Cookie: owner } })).status, 200);
  } finally {
    await close();
  }
});

test("only the owner sees storage, archives old chat-log months, and gets the menu warning", async () => {
  const { base, dir, close } = await start();
  try {
    const owner = cookieOf(await post(base, "/api/masuk/mula", { nama: "Farhan", username: "farhan", password: "kuat12345", kataLaluanLama: "rahsia-lama" }));
    const admin = await invite(base, owner, "masteradmin", "kedua");
    assert.equal((await fetch(`${base}/api/storan`, { headers: { Cookie: admin } })).status, 403);
    assert.equal((await post(base, "/api/storan/arkib", { sasaran: "aktiviti", bulan: 6 }, admin)).status, 403);
    assert.equal((await fetch(`${base}/storan.html`, { headers: { Cookie: admin }, redirect: "manual" })).status, 302);
    assert.equal((await (await fetch(`${base}/api/saya`, { headers: { Cookie: admin } })).json()).storan, undefined);
    assert.match((await (await fetch(`${base}/api/saya`, { headers: { Cookie: owner } })).json()).storan, /^(ok|amaran|kritikal)$/);

    const r = await (await fetch(`${base}/api/storan`, { headers: { Cookie: owner } })).json();
    assert.equal(r.status === "ok" || r.cakera?.status !== "ok", true);
    const log = r.item.find((i: { id: string }) => i.id.startsWith("log:"));
    assert.ok(log.bait > 0);
    assert.ok(log.arkib.rekodSejak);
    assert.equal((await post(base, "/api/storan/arkib", { sasaran: log.arkib.sasaran, bulan: 5 }, owner)).status, 400);
    assert.equal((await post(base, "/api/storan/arkib", { sasaran: "../x", bulan: 6 }, owner)).status, 400);

    // A year-old record goes to the archive; today's stays.
    appendRecord(join(dir, "log.jsonl"), {
      ts: "2025-01-02T03:00:00.000Z", conversationId: "lama", channel: "whatsapp", agentId: "kak-liza", question: "Lama", reply: "Ok",
      kecemasan: false, maklumatTiada: false, perluStaf: false, refusal: false, fallbackUsed: false, latencyMs: 1,
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
    });
    const a = await post(base, "/api/storan/arkib", { sasaran: log.arkib.sasaran, bulan: 6 }, owner);
    assert.equal(a.status, 200);
    assert.deepEqual(await a.json().then((x) => [x.dipindah, x.kekal]), [1, 1]);
    assert.doesNotMatch(readFileSync(join(dir, "log.jsonl"), "utf8"), /"lama"/);
    const lepas = await (await fetch(`${base}/api/storan`, { headers: { Cookie: owner } })).json();
    assert.equal(lepas.arkib.length, 1);
    assert.equal((await fetch(`${base}/storan.html`, { headers: { Cookie: owner } })).status, 200);
  } finally {
    await close();
  }
});

test("Jualan: managers see sales and edit packages; only the owner sets the report e-mail; staff see nothing", async () => {
  const { base, dir, close } = await start();
  try {
    const owner = cookieOf(await post(base, "/api/masuk/mula", { nama: "Farhan", username: "farhan", password: "kuat12345", kataLaluanLama: "rahsia-lama" }));
    const manager = await invite(base, owner, "manager", "ali");
    const staff = await invite(base, owner, "staff", "siti");
    assert.equal((await fetch(`${base}/api/jualan`, { headers: { Cookie: staff } })).status, 403);
    assert.equal((await post(base, "/api/jualan/pakej", { pakej: { nama: "X", harga: 1 } }, staff)).status, 403);
    assert.equal((await fetch(`${base}/jualan.html`, { headers: { Cookie: staff }, redirect: "manual" })).status, 302);

    const kosong = await (await fetch(`${base}/api/jualan?hari=7`, { headers: { Cookie: manager } })).json();
    assert.deepEqual([kosong.bilHari, kosong.pakej, kosong.tetapan.susulanAktif, kosong.bolehUbahEmel], [7, [], false, false]);

    assert.equal((await post(base, "/api/jualan/pakej", { pakej: { nama: "", harga: 1 } }, manager)).status, 400);
    const baru = await post(base, "/api/jualan/pakej", { pakej: { nama: "Saringan asas", harga: 120, termasuk: "Gula, kolesterol" } }, manager);
    assert.equal(baru.status, 201);
    const [p] = (await baru.json()).pakej;
    const ubah = await post(base, "/api/jualan/pakej", { pakej: { ...p, harga: 99, aktif: false } }, manager);
    assert.deepEqual((await ubah.json()).pakej.map((x: { id: string; harga: number; aktif: boolean }) => [x.id, x.harga, x.aktif]), [[p.id, 99, false]]);
    assert.equal(JSON.parse(readFileSync(join(dir, "pakej.json"), "utf8")).length, 1);

    // A manager turns the follow-up on, but cannot set where the report goes.
    const t = await (await post(base, "/api/jualan/tetapan", { susulanAktif: true, susulanSelepasJam: 2, laporanEmel: "orang@luar.com" }, manager)).json();
    assert.deepEqual([t.susulanAktif, t.susulanSelepasJam, t.laporanEmel], [true, 2, ""]);
    const o = await (await post(base, "/api/jualan/tetapan", { susulanAktif: true, susulanSelepasJam: 2, laporanEmel: "boss@klinik.my" }, owner)).json();
    assert.equal(o.laporanEmel, "boss@klinik.my");
    const dilihat = await (await fetch(`${base}/api/jualan`, { headers: { Cookie: manager } })).json();
    assert.equal(dilihat.tetapan.laporanEmel, "(ditetapkan oleh pemilik)");
    // Saving again as a manager keeps the owner's address.
    await post(base, "/api/jualan/tetapan", { susulanAktif: false, laporanEmel: "" }, manager);
    assert.equal(JSON.parse(readFileSync(join(dir, "tetapan-jualan.json"), "utf8")).laporanEmel, "boss@klinik.my");

    assert.equal((await post(base, "/api/jualan/pakej", { padam: p.id }, manager)).status, 200);
    assert.equal((await post(base, "/api/jualan/pakej", { padam: p.id }, manager)).status, 404);

    const aktiviti = await (await fetch(`${base}/api/aktiviti?hari=7`, { headers: { Cookie: owner } })).json();
    assert.deepEqual(aktiviti.senarai.map((a: { jenis: string }) => a.jenis), ["pakej", "jualan", "jualan", "jualan", "pakej", "pakej"]);
    assert.equal((await fetch(`${base}/jualan.html`, { headers: { Cookie: manager } })).status, 200);
  } finally {
    await close();
  }
});
