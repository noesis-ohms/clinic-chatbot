import { randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import { join } from "node:path";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { loadAgentTeam, type AgentTeam } from "./agents.ts";
import { DEFAULT_MODEL } from "./bot.ts";
import { applyEdit, kandunganPaths, kandunganReader, readKandungan, restoreVersion, saveKandungan, versions, type Kandungan } from "./kandungan.ts";
import { askLatih, type LatihReply } from "./latih.ts";
import { DEFAULT_LOG_PATH, readRecords, recordsReader, type ChatRecord } from "./log.ts";
import { addSuggestions, buildOtakPrompt, DEFAULT_OTAK_PATH, loadOtak, newItem, removeItem, saveOtak, SUGGEST_EVERY_MS, suggestLessons, updateItem, type OtakItem } from "./otak.ts";
import { DEFAULT_KES_PATH, KesStore } from "./kes.ts";
import {
  Akaun, awam, boleh, clearCookie, DEFAULT_USERS_PATH, LoginLimiter, makeSession, readSession, sessionCookie, sessionSecret, type Pengguna,
} from "./pengguna.ts";
import { bacaHarga, bacaHargaAi, bacaJadual, jadualSebagaiTeks, kemasFaq, MAX_FAIL_HARGA, type BahanHarga, type HasilHarga, type JenisHarga } from "./harga.ts";
import { jenisSebenar } from "./media.ts";
import { formatPrice } from "./import-harga.ts";
import { bulanAda, CAJ_LALAI, laporanBulan, SERVER_LALAI } from "./laporan.ts";
import { bacaAktiviti, bezaBaris, catatAktiviti, ringkasAktiviti, type JenisAktiviti } from "./aktiviti.ts";
import { bacaLogMesej, ringkasLogMesej } from "./logmesej.ts";
import { arkibkan, semakStoran, type LaporanStoran } from "./storan.ts";
import { ringkasJualan } from "./jualan.ts";
import { bacaPakej, bacaTetapanJualan, bersihPakej, bersihTetapan, MAKS_PAKEJ, pakejPath, simpanPakej, simpanTetapanJualan, tetapanJualanPath } from "./pakej.ts";
import { bacaProspek, prospekPath, ringkasSusulan } from "./susul.ts";
import { ambilKadar, KADAR_SETIAP_MS, loadKadar, saveKadar } from "./kadar.ts";
import { bacaExcelRoster, gabung, loadRoster, saveRoster, segerakKlinikOS, tarikhMalaysia, type KlinikOSOptions } from "./roster.ts";
import { computeStats, RANGES, type RangeKey } from "./stats.ts";
import { analisaChat, ANALISIS_SETIAP_MS, eksportCsv, loadAnalisis, mingguLepas, simpanAnalisis, type Analisis } from "./analisis.ts";
import { cawanganReader, laluan, pasangLain, saveCawangan, semakCawangan, UTAMA, type Cawangan, type Laluan } from "./cawangan.ts";

const PUBLIC_DIR = new URL("../public/", import.meta.url);
const STATIC_FILES: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/dashboard.css": { file: "dashboard.css", type: "text/css; charset=utf-8" },
  "/dashboard.js": { file: "dashboard.js", type: "text/javascript; charset=utf-8" },
  "/peti-masuk.html": { file: "peti-masuk.html", type: "text/html; charset=utf-8" },
  "/inbox.css": { file: "inbox.css", type: "text/css; charset=utf-8" },
  "/inbox.js": { file: "inbox.js", type: "text/javascript; charset=utf-8" },
  "/latih.html": { file: "latih.html", type: "text/html; charset=utf-8" },
  "/latih.css": { file: "latih.css", type: "text/css; charset=utf-8" },
  "/latih.js": { file: "latih.js", type: "text/javascript; charset=utf-8" },
  "/akaun.html": { file: "akaun.html", type: "text/html; charset=utf-8" },
  "/akaun.js": { file: "akaun.js", type: "text/javascript; charset=utf-8" },
  "/login.html": { file: "login.html", type: "text/html; charset=utf-8" },
  "/login.js": { file: "login.js", type: "text/javascript; charset=utf-8" },
  "/akaun.css": { file: "akaun.css", type: "text/css; charset=utf-8" },
  "/sesi.js": { file: "sesi.js", type: "text/javascript; charset=utf-8" },
  "/rangka.css": { file: "rangka.css", type: "text/css; charset=utf-8" },
  "/jemput.html": { file: "jemput.html", type: "text/html; charset=utf-8" },
  "/privasi.html": { file: "privasi.html", type: "text/html; charset=utf-8" },
  "/privasi.css": { file: "privasi.css", type: "text/css; charset=utf-8" },
  "/jemput.js": { file: "jemput.js", type: "text/javascript; charset=utf-8" },
  "/fon/figtree.woff2": { file: "fon/figtree.woff2", type: "font/woff2" },
  "/jadual.html": { file: "jadual.html", type: "text/html; charset=utf-8" },
  "/jadual.css": { file: "jadual.css", type: "text/css; charset=utf-8" },
  "/jadual.js": { file: "jadual.js", type: "text/javascript; charset=utf-8" },
  "/laporan.html": { file: "laporan.html", type: "text/html; charset=utf-8" },
  "/laporan.css": { file: "laporan.css", type: "text/css; charset=utf-8" },
  "/laporan.js": { file: "laporan.js", type: "text/javascript; charset=utf-8" },
  "/aktiviti.html": { file: "aktiviti.html", type: "text/html; charset=utf-8" },
  "/log-mesej.html": { file: "log-mesej.html", type: "text/html; charset=utf-8" },
  "/storan.html": { file: "storan.html", type: "text/html; charset=utf-8" },
  "/jualan.html": { file: "jualan.html", type: "text/html; charset=utf-8" },
  "/jualan.css": { file: "jualan.css", type: "text/css; charset=utf-8" },
  "/jualan.js": { file: "jualan.js", type: "text/javascript; charset=utf-8" },
  "/storan.css": { file: "storan.css", type: "text/css; charset=utf-8" },
  "/storan.js": { file: "storan.js", type: "text/javascript; charset=utf-8" },
  "/log-mesej.css": { file: "log-mesej.css", type: "text/css; charset=utf-8" },
  "/log-mesej.js": { file: "log-mesej.js", type: "text/javascript; charset=utf-8" },
  "/aktiviti.css": { file: "aktiviti.css", type: "text/css; charset=utf-8" },
  "/aktiviti.js": { file: "aktiviti.js", type: "text/javascript; charset=utf-8" },
  "/cawangan.html": { file: "cawangan.html", type: "text/html; charset=utf-8" },
  "/cawangan.js": { file: "cawangan.js", type: "text/javascript; charset=utf-8" },
  "/analisis.html": { file: "analisis.html", type: "text/html; charset=utf-8" },
  "/analisis.css": { file: "analisis.css", type: "text/css; charset=utf-8" },
  "/analisis.js": { file: "analisis.js", type: "text/javascript; charset=utf-8" },
  "/logo-mark.png": { file: "logo-mark.png", type: "image/png" },
  "/favicon.png": { file: "favicon.png", type: "image/png" },
};
/** Reachable before signing in. */
// The privacy policy is public: Meta links to it from the app.
const PUBLIC_FILES = new Set(["/privasi.html", "/privasi.css", "/login.html", "/login.js", "/akaun.css", "/rangka.css", "/jemput.html", "/jemput.js", "/fon/figtree.woff2", "/logo-mark.png", "/favicon.png"]);
const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  // blob: pictures are the staff's own file, shown before it is sent.
  "Content-Security-Policy": "default-src 'self'; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "Cross-Origin-Opener-Policy": "same-origin",
};

export interface DashboardOptions {
  logPath: string;
  team: AgentTeam;
  /** When set, everyone signs in with their own account. This password (DASHBOARD_PASSWORD) is used once,
   *  to create the first master admin. Without it (local use) there is no sign-in. */
  password?: string;
  /** Accounts file, the key that signs sessions, and the staff checklist. */
  usersPath?: string | null;
  secret?: Buffer;
  kesPath?: string | null;
  /** The bot's brain (src/otak.ts). */
  otakPath?: string;
  /** Asks Claude for new lessons from recent chats. Missing when no Claude API key is set. */
  suggest?: (cawangan: Laluan) => Promise<OtakItem[]>;
  /** The WhatsApp service's inbox API (src/inbox.ts). Without it the inbox page says it is off. */
  inbox?: { url: string; token: string };
  /** Where staff's edited FAQ and reply style live (default "data"), and the repository's copies (default "."). */
  dataDir?: string;
  baseDir?: string;
  /** The "Latih bot" assistant. Missing when no Claude API key is set. */
  latih?: (turns: unknown, cawangan: Laluan) => Promise<LatihReply>;
  /** Claude reads a price list the column finder can't (PDFs, photos, odd sheets). */
  bacaHargaAi?: (bahan: BahanHarga, jenis: JenisHarga) => Promise<HasilHarga>;
  /** The doctor roster file (src/roster.ts). Default: <dataDir>/roster.json. */
  rosterPath?: string;
  /** KlinikOS's roster feed. When set, the roster is fetched now and then every 30 minutes. */
  klinikos?: KlinikOSOptions;
  /** Fetches the USD to RM rate for costs (src/kadar.ts). Off when null, as in tests. */
  kadarFetch?: typeof fetch | null;
  /** The weekly chat analysis (src/analisis.ts). Missing when no Claude API key is set. */
  analisa?: Analisa;
}

export type Analisa = (cawangan: Laluan, dari: string, hingga: string) => Promise<{ analisis: Analisis; pelajaran: OtakItem[] }>;

/** Runs one analysis, sends its lessons to Otak bot as suggestions, and keeps it. */
export async function runAnalisis(l: Laluan, analisa: Analisa, dari: string, hingga: string): Promise<Analisis> {
  const { analisis, pelajaran } = await analisa(l, dari, hingga);
  const otak = loadOtak(l.otak); // read after the slow call, so edits made meanwhile are kept
  const terakhir = otak.cadanganTerakhir; // keeps Otak bot's own weekly round on its schedule
  const hantar = addSuggestions(otak, pelajaran);
  otak.cadanganTerakhir = terakhir;
  saveOtak(l.otak, otak);
  const simpan = { ...analisis, pelajaranDihantar: hantar };
  simpanAnalisis(`${l.data}/analisis.json`, simpan);
  return simpan;
}

const ROSTER_SETIAP_MS = 30 * 60 * 1000;
/** A roster Excel is small; base64 makes it a third bigger. */
const MAX_ROSTER_BODY = 3 * 1024 * 1024;

/** Passes an inbox request on to the WhatsApp service, which holds the chats and the WhatsApp key. */
async function forwardInbox(res: ServerResponse, inbox: DashboardOptions["inbox"], path: string, cawangan: string, body?: unknown, ubah?: (data: unknown) => unknown, masaMs = 20_000): Promise<void> {
  if (!inbox) return sendJson(res, 503, { ralat: "Peti masuk belum aktif: bot WhatsApp perlu berjalan dengan INBOX_TOKEN." });
  try {
    const pilih = cawangan === UTAMA ? "" : `?cawangan=${encodeURIComponent(cawangan)}`;
    const response = await fetch(`${inbox.url.replace(/\/$/, "")}${path}${pilih}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${inbox.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(masaMs),
    });
    const data: unknown = await response.json().catch(() => ({ ralat: "Jawapan tidak sah." }));
    sendJson(res, response.status, ubah && response.ok ? ubah(data) : data);
  } catch {
    sendJson(res, 502, { ralat: "Tidak dapat menghubungi bot WhatsApp. Pastikan ia berjalan." });
  }
}

/** Inbox data as staff other than the owner see it: every reply's cost taken out, wherever it sits. */
export function buangKosJejak(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(buangKosJejak);
  if (!data || typeof data !== "object") return data;
  return Object.fromEntries(Object.entries(data).filter(([k]) => k !== "kosUsd").map(([k, v]) => [k, buangKosJejak(v)]));
}

/** A picture or sticker from the inbox, passed on as it is. Only signed-in staff reach this. */
async function forwardMedia(res: ServerResponse, inbox: { url: string; token: string } | undefined, path: string, cawangan: string): Promise<void> {
  if (!inbox) return sendJson(res, 503, { ralat: "Peti masuk belum disambung." });
  try {
    const pilih = cawangan === UTAMA ? "" : `?cawangan=${encodeURIComponent(cawangan)}`;
    const response = await fetch(`${inbox.url.replace(/\/$/, "")}${path}${pilih}`, {
      headers: { Authorization: `Bearer ${inbox.token}` },
      signal: AbortSignal.timeout(20_000),
    });
    const type = response.headers.get("content-type") ?? "";
    if (!response.ok || !/^image\/(jpeg|png|webp|gif)$/.test(type)) return sendJson(res, 404, { ralat: "Gambar tiada atau sudah dipadam." });
    const data = Buffer.from(await response.arrayBuffer());
    res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": type, "Content-Length": data.length });
    res.end(data);
  } catch {
    sendJson(res, 502, { ralat: "Tidak dapat menghubungi bot WhatsApp." });
  }
}

const MAX_BODY = 64 * 1024;
/** A picture staff send from the inbox: 5 MB as base64 in JSON. */
const MAX_GAMBAR_BODY = 7 * 1024 * 1024;
const STATUS_ORDER = { cadangan: 0, lulus: 1, tolak: 2 } as const;

function sendJson(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage, limit = MAX_BODY): Promise<Record<string, unknown> | null> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) return null;
    chunks.push(chunk as Buffer);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Runs one suggestion round and saves what Claude suggested. Returns how many were new. */
export async function runSuggest(otakPath: string, suggest: () => Promise<OtakItem[]>): Promise<number> {
  const items = await suggest();
  const otak = loadOtak(otakPath); // read after the slow call, so edits made meanwhile are kept
  const added = addSuggestions(otak, items);
  saveOtak(otakPath, otak);
  return added;
}

export function createDashboardServer({
  logPath, team, password, otakPath = DEFAULT_OTAK_PATH, suggest, inbox, dataDir = "data", baseDir = ".", latih,
  usersPath = DEFAULT_USERS_PATH, secret, kesPath = DEFAULT_KES_PATH, rosterPath = `${dataDir}/roster.json`, klinikos, kadarFetch = null, analisa, bacaHargaAi: ai,
}: DashboardOptions): Server {
  let suggesting = false;
  // Price lists read but not yet saved: Guna saves exactly what the preview showed, without reading again.
  const drafHarga = new Map<string, { cawangan: string; jenis: JenisHarga; hasil: HasilHarga; tamat: number; nama: string }>();
  // Who trained the bot and what they put in, for the owner's page (aktiviti.html).
  const aktivitiPath = `${dataDir}/aktiviti-latih.jsonl`;
  // Every WhatsApp message in and out, written by the WhatsApp service into the shared data folder (log-mesej.html).
  const logMesejPath = `${dataDir}/log-mesej.jsonl`;
  let menganalisa = false;
  // Branches (src/cawangan.ts): each request names one with ?cawangan=<id>; without it, the main branch.
  const cawanganPath = `${dataDir}/cawangan.json`;
  const senaraiCawangan = cawanganReader(cawanganPath);
  const laluanUtama = { log: logPath, otak: otakPath, roster: rosterPath };
  type Cab = { cawangan: Cawangan; laluan: Laluan; readLog: () => readonly ChatRecord[]; statsCache: Map<RangeKey, { key: string; stats: ReturnType<typeof computeStats> }> };
  const cabang = new Map<string, Cab>();
  const cabFor = (id: string): Cab | null => {
    const cawangan = senaraiCawangan().find((c) => c.id === id);
    if (!cawangan) return null;
    const ada = cabang.get(id);
    if (ada) return { ...ada, cawangan };
    const tempat = laluan(id, dataDir, baseDir, laluanUtama);
    const baru: Cab = { cawangan, laluan: tempat, readLog: recordsReader(tempat.log), statsCache: new Map() };
    cabang.set(id, baru);
    return baru;
  };
  // Storan & database (storan.html): what each kind of data takes, checked at most every 10 minutes for the menu's warning.
  const storanSekarang = (): LaporanStoran => semakStoran(dataDir, senaraiCawangan().flatMap((c) => {
    const cab = cabFor(c.id);
    return cab ? [{ id: c.id, nama: c.nama, log: cab.laluan.log, inbox: cab.laluan.inbox, media: join(cab.laluan.data, "media") }] : [];
  }));
  let storanCache: { masa: number; status: LaporanStoran["status"] } | null = null;
  const statusStoran = (): LaporanStoran["status"] => {
    if (!storanCache || Date.now() - storanCache.masa > 10 * 60_000) {
      try {
        storanCache = { masa: Date.now(), status: storanSekarang().status };
      } catch {
        storanCache = { masa: Date.now(), status: "ok" };
      }
    }
    return storanCache.status;
  };
  const akaun = new Akaun(password ? usersPath : null);
  const key = secret ?? (password && usersPath ? sessionSecret(`${dataDir}/.rahsia-sesi`) : Buffer.alloc(32));
  const limiter = new LoginLimiter();
  const kes = new KesStore(kesPath);
  // KlinikOS roster: fetched now and every 30 minutes; staff can also ask for it on the Jadual doktor page.
  const segerak: { masa: string | null; ralat: string | null; berjalan: Promise<void> | null } = { masa: null, ralat: null, berjalan: null };
  const segerakKini = (): Promise<void> => {
    if (!klinikos) return Promise.resolve();
    const sasaran = senaraiCawangan().map((c) => ({ path: laluan(c.id, dataDir, baseDir, laluanUtama).roster, kod: c.klinikosBranch }));
    segerak.berjalan ??= segerakKlinikOS(sasaran, klinikos)
      .then(() => { segerak.ralat = null; })
      .catch((error: unknown) => {
        segerak.ralat = error instanceof Error ? error.message : String(error);
        console.error(`KlinikOS roster: ${segerak.ralat}`);
      })
      .finally(() => { segerak.masa = new Date().toISOString(); segerak.berjalan = null; });
    return segerak.berjalan;
  };
  // USD to RM, for the cost tile: kept on disk, refreshed every 6 hours.
  const kadarPath = `${dataDir}/kadar.json`;
  let kadar = loadKadar(kadarPath);
  if (kadarFetch) {
    const kemasKadar = () => ambilKadar(kadarFetch)
      .then((k) => { kadar = k; saveKadar(kadarPath, k); })
      .catch((error: unknown) => console.error(`USD/RM rate: ${error instanceof Error ? error.message : error}`));
    if (!kadar.masa || Date.now() - Date.parse(kadar.masa) > KADAR_SETIAP_MS) setTimeout(kemasKadar, 1_000).unref();
    setInterval(kemasKadar, KADAR_SETIAP_MS).unref();
  }
  if (klinikos) {
    setTimeout(() => void segerakKini(), 2_000).unref();
    setInterval(() => void segerakKini(), ROSTER_SETIAP_MS).unref();
  }
  // Many staff open the dashboard at once: the same numbers are worked out once per new message, per minute.
  // Errors staff marked as dealt with, up to a time, per branch.
  const ralatPath = (cab: Cab) => `${cab.laluan.data}/ralat-selesai.json`;
  const ralatSelesai = (cab: Cab): { hingga: string; oleh: string } | null => {
    try {
      const v = JSON.parse(readFileSync(ralatPath(cab), "utf8")) as { hingga?: unknown; oleh?: unknown };
      return typeof v.hingga === "string" ? { hingga: v.hingga, oleh: String(v.oleh ?? "") } : null;
    } catch {
      return null;
    }
  };
  const statsFor = (cab: Cab, range: RangeKey) => {
    const records = cab.readLog();
    const hingga = ralatSelesai(cab)?.hingga ?? null;
    const key = `${records.length}:${Math.floor(Date.now() / 60_000)}:${hingga}`;
    const hit = cab.statsCache.get(range);
    if (hit?.key === key) return hit.stats;
    const stats = computeStats(records, team.agents, range, new Date(), hingga);
    cab.statsCache.set(range, { key, stats });
    return stats;
  };
  /** Without a password (local use) everyone is a master admin and nobody signs in. */
  const LOCAL: Pengguna = { username: "tempatan", nama: "Tempatan", peranan: "masteradmin", hash: "", salt: "", versi: 0, aktif: true, dibuat: "" };

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const secure = req.headers["x-forwarded-proto"] === "https";
    // The address Traefik saw: the LAST entry of X-Forwarded-For. Earlier entries come from the browser and can be
    // anything, so trusting them would let someone dodge the sign-in limit by changing the header each try.
    const ip = String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim() || req.socket.remoteAddress || "?";
    if (secure) res.setHeader("Strict-Transport-Security", "max-age=31536000");
    const signIn = (user: Pengguna, code: number, body: unknown) => {
      res.setHeader("Set-Cookie", sessionCookie(makeSession(key, user), secure));
      sendJson(res, code, body);
    };

    // ---------- Signing in (no session needed) ----------
    if (url.pathname === "/api/masuk/status" && req.method === "GET") return sendJson(res, 200, { perluMula: Boolean(password) && akaun.kosong });
    if ((url.pathname === "/api/masuk" || url.pathname === "/api/masuk/mula") && req.method === "POST") {
      if (!password) return sendJson(res, 400, { ralat: "Dashboard ini tidak perlu log masuk." });
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      if (limiter.blocked(ip)) return sendJson(res, 429, { ralat: "Terlalu banyak cubaan. Cuba lagi selepas 15 minit." });
      const body = await readJson(req);
      if (!body) return sendJson(res, 400, { ralat: "Data tidak sah." });
      if (url.pathname === "/api/masuk/mula") {
        // First time only: the old shared password proves this is the owner, who then becomes master admin.
        if (!akaun.kosong) return sendJson(res, 409, { ralat: "Akaun pertama sudah dicipta. Log masuk biasa." });
        if (!sameText(String(body.kataLaluanLama ?? ""), password)) {
          limiter.fail(ip);
          return sendJson(res, 401, { ralat: "Kata laluan dashboard lama salah." });
        }
        const error = akaun.add({ username: body.username, nama: body.nama, password: body.password, peranan: "masteradmin" });
        if (error) return sendJson(res, 400, { ralat: error });
        limiter.ok(ip);
        return signIn(akaun.find(String(body.username).trim().toLowerCase())!, 201, { ok: true });
      }
      // Counted before checking, so guesses sent all at once are limited too.
      limiter.fail(ip);
      const user = await akaun.login(String(body.username ?? ""), String(body.password ?? ""));
      if (!user) return sendJson(res, 401, { ralat: "Nama pengguna atau kata laluan salah." });
      limiter.ok(ip);
      return signIn(user, 200, { ok: true });
    }
    // An invite link: anyone holding it may see its role and make their account, once.
    const sertaiMatch = /^\/api\/sertai\/([\w-]{20,64})$/.exec(url.pathname);
    if (sertaiMatch && password) {
      if (limiter.blocked(ip)) return sendJson(res, 429, { ralat: "Terlalu banyak cubaan. Cuba lagi selepas 15 minit." });
      if (req.method === "GET") {
        const invite = akaun.semakJemputan(sertaiMatch[1]!);
        if (!invite) {
          limiter.fail(ip);
          return sendJson(res, 404, { ralat: "Pautan ini tidak sah atau sudah tamat. Minta pautan baru daripada master admin." });
        }
        return sendJson(res, 200, { peranan: invite.peranan, nota: invite.nota, oleh: invite.oleh, tamat: invite.tamat });
      }
      if (req.method === "POST") {
        if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
        const body = await readJson(req);
        if (!body) return sendJson(res, 400, { ralat: "Data tidak sah." });
        const result = akaun.terimaJemputan(sertaiMatch[1]!, { username: body.username, nama: body.nama, password: body.password });
        if (typeof result === "string") {
          if (!akaun.semakJemputan(sertaiMatch[1]!)) limiter.fail(ip);
          return sendJson(res, 400, { ralat: result });
        }
        return signIn(result, 201, { ok: true });
      }
    }
    if (url.pathname === "/api/keluar" && req.method === "POST") {
      res.setHeader("Set-Cookie", clearCookie(secure));
      return sendJson(res, 200, { ok: true });
    }
    if (PUBLIC_FILES.has(url.pathname) && req.method === "GET") return sendFile(res, url.pathname);

    // ---------- Everything else needs a signed-in account ----------
    let user = LOCAL;
    if (password) {
      const session = readSession(key, akaun, req.headers.cookie);
      if (!session) {
        if (url.pathname.startsWith("/api/")) return sendJson(res, 401, { ralat: "Sila log masuk." });
        const back = url.pathname === "/" ? "" : `?ke=${encodeURIComponent(url.pathname.slice(1))}`;
        res.writeHead(302, { ...SECURITY_HEADERS, Location: `login.html${back}` }).end();
        return;
      }
      user = session.user;
      if (session.renew) res.setHeader("Set-Cookie", sessionCookie(makeSession(key, user), secure));
    }
    const needs = (perkara: "latih" | "akaun") => !boleh(user.peranan, perkara);
    if (["/api/otak", "/api/kandungan", "/api/harga", "/api/latih", "/api/analisis", "/api/eksport", "/api/log-mesej", "/api/jualan"].some((p) => url.pathname.startsWith(p)) && needs("latih")) {
      return sendJson(res, 403, { ralat: "Peranan anda tidak dibenarkan mengubah bot." });
    }
    if (url.pathname.startsWith("/api/pengguna") && needs("akaun")) return sendJson(res, 403, { ralat: "Hanya master admin boleh urus akaun." });
    if ((url.pathname === "/latih.html" || url.pathname === "/analisis.html" || url.pathname === "/log-mesej.html" || url.pathname === "/jualan.html") && needs("latih")) {
      res.writeHead(302, { ...SECURITY_HEADERS, Location: "./" }).end();
      return;
    }

    // ---------- Branches ----------
    const cab = cabFor(url.searchParams.get("cawangan") || UTAMA);
    if (!cab) return sendJson(res, 400, { ralat: "Cawangan ini tiada. Muat semula halaman." });
    const paths = (name: Kandungan) => cab.laluan[name];
    if (url.pathname === "/api/cawangan" && req.method === "GET") {
      const urus = boleh(user.peranan, "akaun");
      return sendJson(res, 200, {
        senarai: senaraiCawangan().map((c) => (urus ? c : { id: c.id, nama: c.nama })),
        bolehUrus: urus, utama: UTAMA,
      });
    }
    if (url.pathname.startsWith("/api/cawangan") && req.method === "POST") {
      if (!boleh(user.peranan, "akaun")) return sendJson(res, 403, { ralat: "Hanya master admin boleh urus cawangan." });
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      const body = await readJson(req);
      if (!body) return sendJson(res, 400, { ralat: "Data tidak sah." });
      const senarai = senaraiCawangan();
      const match = /^\/api\/cawangan(?:\/([a-z0-9-]{2,30})(\/padam)?)?$/.exec(url.pathname);
      if (!match) return sendJson(res, 404, { ralat: "Tiada." });
      if (match[2]) {
        if (match[1] === UTAMA) return sendJson(res, 400, { ralat: "Cawangan utama tidak boleh dibuang." });
        if (!senarai.some((c) => c.id === match[1])) return sendJson(res, 404, { ralat: "Cawangan tiada." });
        saveCawangan(cawanganPath, senarai.filter((c) => c.id !== match[1]));
        return sendJson(res, 200, { ok: true });
      }
      const result = semakCawangan(match[1] ? { ...body, id: match[1] } : body, senarai, !match[1]);
      if (typeof result === "string") return sendJson(res, 400, { ralat: result });
      saveCawangan(cawanganPath, match[1] ? senarai.map((c) => (c.id === result.id ? result : c)) : [...senarai, result]);
      return sendJson(res, match[1] ? 200 : 201, result);
    }

    // ---------- Own profile and accounts ----------
    if (url.pathname === "/api/saya" && req.method === "GET") {
      return sendJson(res, 200, {
        ...awam(user), pemilik: Boolean(password ? user.pemilik : true),
        bolehLatih: boleh(user.peranan, "latih"), bolehAkaun: boleh(user.peranan, "akaun"), logMasuk: Boolean(password),
        // The owner sees a mark on the menu when the server's storage needs attention.
        ...((password ? user.pemilik : true) ? { storan: statusStoran() } : {}),
      });
    }
    if (url.pathname === "/api/saya" && req.method === "POST") {
      if (!password) return sendJson(res, 400, { ralat: "Tiada akaun dalam mod tempatan." });
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      const body = await readJson(req);
      if (!body) return sendJson(res, 400, { ralat: "Data tidak sah." });
      if (body.password !== undefined && !(await akaun.login(user.username, String(body.passwordLama ?? "")))) {
        return sendJson(res, 400, { ralat: "Kata laluan semasa salah." });
      }
      const error = akaun.update(user.username, { nama: body.nama, password: body.password });
      if (error) return sendJson(res, 400, { ralat: error });
      return signIn(akaun.find(user.username)!, 200, { ok: true }); // a new password ends other sessions, not this one
    }
    if (url.pathname === "/api/pengguna" && req.method === "GET") return sendJson(res, 200, { pengguna: akaun.list(), jemputan: akaun.jemputan() });
    if (url.pathname.startsWith("/api/pengguna/") && req.method === "POST") {
      if (!password) return sendJson(res, 400, { ralat: "Tiada akaun dalam mod tempatan." });
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      const body = await readJson(req);
      if (!body) return sendJson(res, 400, { ralat: "Data tidak sah." });
      if (url.pathname === "/api/pengguna/jemput") {
        const result = akaun.jemput(body.peranan, body.nota, user);
        if (typeof result === "string") return sendJson(res, 400, { ralat: result });
        return sendJson(res, 201, result);
      }
      const batal = /^\/api\/pengguna\/jemput\/([a-f0-9]{12})\/batal$/.exec(url.pathname);
      if (batal) return akaun.batalJemputan(batal[1]!) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { ralat: "Jemputan tiada." });
      const akaunMatch = /^\/api\/pengguna\/([a-z0-9._-]{3,30})$/.exec(url.pathname);
      if (!akaunMatch) return sendJson(res, 404, { ralat: "Tiada." });
      const error = akaun.update(akaunMatch[1]!, { peranan: body.peranan, aktif: body.aktif, password: body.password }, user);
      if (error) return sendJson(res, 400, { ralat: error });
      return sendJson(res, 200, { ok: true });
    }

    // ---------- Doctor roster ----------
    if (url.pathname === "/api/jadual" && req.method === "GET") {
      const roster = loadRoster(cab.laluan.roster);
      const dari = `${tarikhMalaysia(new Date()).slice(0, 7)}-01`;
      return sendJson(res, 200, {
        syif: roster.syif.filter((s) => s.tarikh >= dari),
        hariIni: tarikhMalaysia(new Date()),
        klinikos: { disambung: Boolean(klinikos), terakhir: roster.klinikos?.masa ?? null, cubaan: segerak.masa, ralat: segerak.ralat },
        muatNaik: roster.muatNaik ?? null,
        bolehUrus: boleh(user.peranan, "latih"),
      });
    }
    if (url.pathname.startsWith("/api/jadual/") && req.method === "POST") {
      if (!boleh(user.peranan, "latih")) return sendJson(res, 403, { ralat: "Hanya pengurus dan master admin boleh ubah jadual." });
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      if (url.pathname === "/api/jadual/segerak") {
        if (!klinikos) return sendJson(res, 400, { ralat: "KlinikOS belum disambung." });
        await segerakKini();
        return segerak.ralat ? sendJson(res, 502, { ralat: segerak.ralat }) : sendJson(res, 200, { ok: true });
      }
      if (url.pathname === "/api/jadual/muat-naik") {
        const body = await readJson(req, MAX_ROSTER_BODY);
        if (!body || typeof body.data !== "string") return sendJson(res, 400, { ralat: "Fail terlalu besar atau tidak sah." });
        const fail = String(body.fail ?? "roster.xlsx").slice(0, 120);
        let baru;
        try {
          baru = await bacaExcelRoster(Buffer.from(body.data, "base64"));
        } catch {
          return sendJson(res, 400, { ralat: "Fail ini bukan Excel (.xlsx) yang boleh dibaca." });
        }
        if (baru.length === 0) return sendJson(res, 400, { ralat: "Tiada jadual dijumpai. Guna fail roster doktor dari KlinikOS (lajur DAY, DATE, AM, PM)." });
        const roster = loadRoster(cab.laluan.roster);
        const now = new Date();
        saveRoster(cab.laluan.roster, { ...roster, syif: gabung(roster.syif, baru, now), muatNaik: { masa: now.toISOString(), oleh: user.nama, fail } });
        const bulan = [...new Set(baru.map((s) => s.tarikh.slice(0, 7)))];
        return sendJson(res, 200, { ok: true, bilangan: baru.length, bulan });
      }
      return sendJson(res, 404, { ralat: "Tiada." });
    }

    // ---------- Errors dealt with ----------
    // ---------- Chat export and weekly analysis (manager and up) ----------
    if (url.pathname === "/api/eksport" && req.method === "GET") {
      const dari = url.searchParams.get("dari") ?? "";
      const hingga = url.searchParams.get("hingga") ?? "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dari) || !/^\d{4}-\d{2}-\d{2}$/.test(hingga) || dari > hingga) {
        return sendJson(res, 400, { ralat: "Pilih tarikh mula dan tarikh akhir." });
      }
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="chat-${cab.cawangan.id}-${dari}-${hingga}.csv"`,
      });
      res.end(eksportCsv(cab.readLog(), dari, hingga));
      return;
    }
    if (url.pathname === "/api/analisis" && req.method === "GET") {
      return sendJson(res, 200, { senarai: loadAnalisis(`${cab.laluan.data}/analisis.json`), bolehJana: Boolean(analisa), sedangJana: menganalisa, ...mingguLepas() });
    }
    if (url.pathname === "/api/analisis/jana" && req.method === "POST") {
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      const body = await readJson(req);
      if (!body) return sendJson(res, 400, { ralat: "Data tidak sah." });
      if (!analisa) return sendJson(res, 503, { ralat: "Kunci Claude API belum ditetapkan untuk dashboard." });
      const tarikh = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
      const lalai = mingguLepas();
      const dari = tarikh(body.dari) ?? lalai.dari;
      const hingga = tarikh(body.hingga) ?? lalai.hingga;
      if (dari > hingga) return sendJson(res, 400, { ralat: "Tarikh mula selepas tarikh akhir." });
      if (menganalisa) return sendJson(res, 409, { ralat: "Analisis sedang berjalan. Cuba sebentar lagi." });
      menganalisa = true;
      try {
        return sendJson(res, 200, await runAnalisis(cab.laluan, analisa, dari, hingga));
      } catch (error) {
        console.error(`Chat analysis failed: ${error instanceof Error ? error.message : error}`);
        return sendJson(res, 502, { ralat: "Gagal mendapatkan analisis daripada Claude. Cuba lagi nanti." });
      } finally {
        menganalisa = false;
      }
    }
    if (url.pathname === "/api/ralat/selesai" && req.method === "POST") {
      if (!boleh(user.peranan, "latih")) return sendJson(res, 403, { ralat: "Hanya pengurus dan master admin boleh tandakan ralat selesai." });
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      const tmp = `${ralatPath(cab)}.tmp`;
      writeFileSync(tmp, JSON.stringify({ hingga: new Date().toISOString(), oleh: user.nama }), { mode: 0o600 });
      renameSync(tmp, ralatPath(cab));
      return sendJson(res, 200, { ok: true });
    }

    // ---------- Staff checklist ----------
    const kesMatch = /^\/api\/kes\/([\w-]{1,80})$/.exec(url.pathname);
    if (kesMatch && req.method === "POST") {
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      const body = await readJson(req);
      if (!body) return sendJson(res, 400, { ralat: "Data tidak sah." });
      kes.set(kesMatch[1]!, body.selesai === true, user.nama, body.nota);
      return sendJson(res, 200, kes.get(kesMatch[1]!));
    }

    // What the bot costs (RM, tokens) is for the software owner only.
    const pemilik = !password || user.pemilik === true;
    const tanpaKos = pemilik ? undefined : buangKosJejak;
    const catat = (jenis: JenisAktiviti, ringkas: string, baris?: { tambah: number; buang: number }) => {
      try {
        catatAktiviti(aktivitiPath, { oleh: user.username, nama: user.nama, cawangan: cab.cawangan.id, jenis, ringkas, ...(baris ? { tambah: baris.tambah, buang: baris.buang } : {}) });
      } catch (error) {
        console.error(`Training activity not recorded: ${error instanceof Error ? error.message : error}`);
      }
    };

    if (url.pathname === "/api/inbox" && req.method === "GET") return forwardInbox(res, inbox, "/chats", cab.cawangan.id, undefined, tanpaKos);
    const mediaMatch = /^\/api\/inbox\/media\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (mediaMatch && req.method === "GET") return forwardMedia(res, inbox, `/media/${mediaMatch[1]}`, cab.cawangan.id);
    // The clinic's stickers: listed, shown, added (from a file or a patient's sticker) and removed.
    if (url.pathname === "/api/inbox/pelekat" && req.method === "GET") return forwardInbox(res, inbox, "/pelekat", cab.cawangan.id);
    const pelekatMatch = /^\/api\/inbox\/pelekat\/([0-9a-f-]{36})(\/buang)?$/.exec(url.pathname);
    if (pelekatMatch && !pelekatMatch[2] && req.method === "GET") return forwardMedia(res, inbox, `/pelekat/${pelekatMatch[1]}`, cab.cawangan.id);
    if ((url.pathname === "/api/inbox/pelekat" || pelekatMatch?.[2]) && req.method === "POST") {
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      const body = await readJson(req, MAX_GAMBAR_BODY);
      if (!body) return sendJson(res, 400, { ralat: "Gambar terlalu besar (had 5 MB) atau data tidak sah." });
      return forwardInbox(res, inbox, pelekatMatch ? `/pelekat/${pelekatMatch[1]}/buang` : "/pelekat", cab.cawangan.id, body, undefined, 45_000);
    }
    const inboxMatch = /^\/api\/inbox\/(\d{6,20}|[A-Za-z]{2}\.[A-Za-z0-9_-]{1,128})(?:\/(hantar|ambil|baca|tanda|gambar|pelekat|reaksi))?$/.exec(url.pathname);
    if (inboxMatch && !inboxMatch[2] && req.method === "GET") return forwardInbox(res, inbox, `/chats/${inboxMatch[1]}`, cab.cawangan.id, undefined, tanpaKos);
    if (inboxMatch?.[2] && req.method === "POST") {
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      const besar = inboxMatch[2] === "gambar";
      const body = await readJson(req, besar ? MAX_GAMBAR_BODY : undefined);
      if (!body) return sendJson(res, 400, { ralat: besar ? "Gambar terlalu besar (had 5 MB)." : "Data tidak sah." });
      // The inbox shows which staff member wrote each reply. A picture goes to Meta first, so it may take longer.
      return forwardInbox(res, inbox, `/chats/${inboxMatch[1]}/${inboxMatch[2]}`, cab.cawangan.id, { ...body, oleh: user.nama }, tanpaKos,
        besar || inboxMatch[2] === "pelekat" ? 60_000 : 20_000);
    }
    const kandungan = /^\/api\/kandungan\/(faq|gaya)(?:\/(pulih|guna))?$/.exec(url.pathname);
    if (kandungan) {
      const name = kandungan[1] as Kandungan;
      const action = kandungan[2];
      if (req.method === "GET" && !action) {
        return sendJson(res, 200, { ...readKandungan(paths(name)), sejarah: versions(name, paths(name)) });
      }
      if (req.method !== "POST") return sendJson(res, 405, { ralat: "Tidak dibenarkan." });
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      const body = await readJson(req, 400 * 1024);
      if (!body) return sendJson(res, 400, { ralat: "Data tidak sah atau terlalu besar." });
      let error: string | null;
      const lama = readKandungan(paths(name)).teks;
      if (action === "pulih") {
        error = restoreVersion(name, paths(name), String(body.id ?? ""));
      } else if (action === "guna") {
        const result = applyEdit(readKandungan(paths(name)).teks, { cari: String(body.cari ?? ""), ganti: String(body.ganti ?? "") });
        error = "ralat" in result ? result.ralat : saveKandungan(name, paths(name), result.teks);
      } else {
        error = saveKandungan(name, paths(name), typeof body.teks === "string" ? body.teks : "");
      }
      if (error) return sendJson(res, 400, { ralat: error });
      const beza = bezaBaris(lama, readKandungan(paths(name)).teks);
      const fail = name === "faq" ? "FAQ" : "Gaya balasan";
      if (action === "pulih") catat("pulih", `${fail} dipulihkan ke versi lama`, beza);
      else if (beza.tambah || beza.buang) {
        catat(action === "guna" ? "guna" : name, beza.contoh || `${beza.buang} baris dibuang`, beza);
      }
      return sendJson(res, 200, { ok: true });
    }
    // A price list for the FAQ: first read and shown as a draft, then, with its id, saved as a new FAQ version.
    if (url.pathname === "/api/harga" && req.method === "POST") {
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      const body = await readJson(req, Math.ceil(MAX_FAIL_HARGA * 1.4));
      if (!body) return sendJson(res, 400, { ralat: "Fail terlalu besar (had 4 MB) atau data tidak sah." });
      const jenis: JenisHarga | null = body.jenis === "ubat" ? "ubat" : body.jenis === "servis" ? "servis" : null;
      if (!jenis) return sendJson(res, 400, { ralat: "Pilih jenis harga." });
      const nama = String(body.nama ?? "");
      const data = Buffer.from(typeof body.data === "string" ? body.data : "", "base64");
      if (!data.length || data.length > MAX_FAIL_HARGA) return sendJson(res, 400, { ralat: "Fail kosong atau terlalu besar (had 4 MB)." });
      let hasil: HasilHarga;
      try {
        if (/\.(pdf|png|jpe?g|webp)$/i.test(nama)) {
          if (!ai) return sendJson(res, 400, { ralat: "Untuk PDF atau gambar, dashboard perlukan kunci Claude API. Guna Excel atau CSV dahulu." });
          const mime = data.subarray(0, 5).toString("latin1") === "%PDF-" ? "application/pdf" : jenisSebenar(data);
          if (!mime || mime === "image/gif") return sendJson(res, 400, { ralat: "Fail ini bukan PDF atau gambar yang boleh dibaca." });
          hasil = await ai({ mime, data: data.toString("base64") }, jenis);
        } else {
          const rows = await bacaJadual(nama, data);
          if (body.ai === true && ai) hasil = await ai({ teks: jadualSebagaiTeks(rows) }, jenis);
          else {
            try {
              hasil = bacaHarga(rows, jenis, cab.cawangan.nama);
              if (!hasil.lines.length) throw new Error("Tak jumpa harga");
            } catch (error) {
              // Columns the finder can't read: Claude reads the sheet instead, when it can.
              const message = error instanceof Error ? error.message : "";
              if (!ai || !/^Tak jumpa/.test(message)) throw error;
              hasil = await ai({ teks: jadualSebagaiTeks(rows) }, jenis);
            }
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (!/^(Fail|Hanya|Tak|Tiada|Senarai)/.test(message)) console.error(`Price list not read: ${message}`);
        // Our own messages are in Malay; anything else is a file the reader could not open.
        return sendJson(res, 400, { ralat: /^(Fail|Hanya|Tak|Tiada|Senarai)/.test(message) ? message : "Fail ini tak dapat dibaca. Cuba simpan semula sebagai .xlsx atau .csv." });
      }
      if (!hasil.lines.length) return sendJson(res, 400, { ralat: "Tiada baris harga yang boleh digunakan dalam fail ini." });
      const id = randomUUID();
      for (const [k, d] of drafHarga) if (d.tamat < Date.now() || drafHarga.size > 20) drafHarga.delete(k);
      drafHarga.set(id, { cawangan: cab.cawangan.id, jenis, hasil, tamat: Date.now() + 30 * 60_000, nama: nama.slice(0, 80) });
      const kumpulan = [...new Set(hasil.lines.map((l) => l.group))].map((n) => ({ nama: n, n: hasil.lines.filter((l) => l.group === n).length }));
      const dilangkau = hasil.skipped.reduce<Record<string, number>>((acc, x) => ({ ...acc, [x.reason]: (acc[x.reason] ?? 0) + 1 }), {});
      return sendJson(res, 200, {
        id, jenis, format: hasil.format, baris: hasil.lines.length, kumpulan, dilangkau, bolehAi: Boolean(ai),
        senarai: hasil.lines.map((l) => ({ kumpulan: l.group, nama: l.name, harga: formatPrice(l.min, l.max), unit: l.unit ?? "" })),
      });
    }
    if (url.pathname === "/api/harga/guna" && req.method === "POST") {
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      const body = await readJson(req);
      const draf = drafHarga.get(String(body?.id ?? ""));
      if (!draf || draf.tamat < Date.now() || draf.cawangan !== cab.cawangan.id) return sendJson(res, 400, { ralat: "Pratonton sudah tamat. Pilih fail sekali lagi." });
      const lamaFaq = readKandungan(paths("faq")).teks;
      const error = saveKandungan("faq", paths("faq"), kemasFaq(lamaFaq, draf.jenis, draf.hasil.lines));
      if (error) return sendJson(res, 400, { ralat: error });
      drafHarga.delete(String(body?.id));
      catat("harga", `${draf.hasil.lines.length} ${draf.jenis === "servis" ? "harga servis" : "harga ubat dan barang"}${draf.hasil.format === "ai" ? ", dibaca bot" : ""}${draf.nama ? ` (${draf.nama})` : ""}`,
        bezaBaris(lamaFaq, readKandungan(paths("faq")).teks));
      return sendJson(res, 200, { ok: true, baris: draf.hasil.lines.length });
    }
    if (url.pathname === "/api/latih" && req.method === "POST") {
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      if (!latih) return sendJson(res, 503, { ralat: "Kunci Claude API belum ditetapkan untuk dashboard." });
      const body = await readJson(req, 200 * 1024);
      if (!body) return sendJson(res, 400, { ralat: "Data tidak sah atau terlalu besar." });
      try {
        const jawapan = await latih(body.mesej, cab.laluan);
        const soalan = Array.isArray(body.mesej) ? (body.mesej as { role?: unknown; text?: unknown }[]).findLast((m) => m?.role === "user")?.text : undefined;
        if (typeof soalan === "string" && soalan.trim()) catat("tanya", soalan);
        return sendJson(res, 200, jawapan);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message === "Tulis soalan dahulu.") return sendJson(res, 400, { ralat: message });
        console.error(`Latih bot failed: ${message}`);
        return sendJson(res, 502, { ralat: "Tidak dapat menghubungi Claude. Cuba lagi sebentar." });
      }
    }
    if (url.pathname === "/api/latih" && req.method === "GET") return sendJson(res, 200, { aktif: Boolean(latih) });
    if (url.pathname === "/api/otak" && req.method === "GET") {
      const otak = loadOtak(cab.laluan.otak);
      const items = [...otak.items].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.dibuat.localeCompare(a.dibuat));
      sendJson(res, 200, { items, cadanganTerakhir: otak.cadanganTerakhir, bolehCadang: Boolean(suggest), sedangCadang: suggesting });
      return;
    }
    if (url.pathname.startsWith("/api/otak") && req.method === "POST") {
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      const body = await readJson(req);
      if (!body) {
        sendJson(res, 400, { ralat: "Data tidak sah." });
        return;
      }
      if (url.pathname === "/api/otak/cadang") {
        if (!suggest) return sendJson(res, 503, { ralat: "Kunci Claude API belum ditetapkan untuk dashboard." });
        if (suggesting) return sendJson(res, 409, { ralat: "Sedang menjana cadangan. Cuba sebentar lagi." });
        suggesting = true;
        try {
          const tambah = await runSuggest(cab.laluan.otak, () => suggest(cab.laluan));
          catat("otak_cadang", `${tambah} cadangan baru daripada chat`);
          sendJson(res, 200, { tambah });
        } catch (error) {
          console.error(`Otak suggestions failed: ${error instanceof Error ? error.message : error}`);
          sendJson(res, 502, { ralat: "Gagal mendapatkan cadangan daripada Claude. Cuba lagi nanti." });
        } finally {
          suggesting = false;
        }
        return;
      }
      const otak = loadOtak(cab.laluan.otak);
      if (url.pathname === "/api/otak") {
        const item = newItem(body as { jenis: unknown }, "staf");
        if (!item) return sendJson(res, 400, { ralat: "Isi soalan dan jawapan." });
        if (!item.jawapan) return sendJson(res, 400, { ralat: "Isi jawapan." });
        otak.items.push(item);
        saveOtak(cab.laluan.otak, otak);
        catat("otak_tambah", item.soalan ? `${item.soalan} → ${item.jawapan}` : item.jawapan);
        return sendJson(res, 201, item);
      }
      const match = /^\/api\/otak\/([0-9a-f-]{36})(\/padam)?$/.exec(url.pathname);
      if (!match) return sendJson(res, 404, { ralat: "Tiada." });
      const sebelum = otak.items.find((i) => i.id === match[1]);
      const teksItem = (i: { soalan?: string; jawapan: string }) => (i.soalan ? `${i.soalan} → ${i.jawapan}` : i.jawapan);
      if (match[2]) {
        if (!removeItem(otak, match[1]!)) return sendJson(res, 404, { ralat: "Tiada." });
        saveOtak(cab.laluan.otak, otak);
        if (sebelum) catat("otak_padam", teksItem(sebelum));
        return sendJson(res, 200, { ok: true });
      }
      const statusLama = sebelum?.status;
      const teksLama = sebelum ? teksItem(sebelum) : "";
      const error = updateItem(otak, match[1]!, body);
      if (error) return sendJson(res, error === "Tiada." ? 404 : 400, { ralat: error });
      saveOtak(cab.laluan.otak, otak);
      const selepas = otak.items.find((i) => i.id === match[1])!;
      if (selepas.status !== statusLama && selepas.status !== "cadangan") catat(selepas.status === "lulus" ? "otak_lulus" : "otak_tolak", teksItem(selepas));
      else if (teksItem(selepas) !== teksLama) catat("otak_ubah", teksItem(selepas));
      return sendJson(res, 200, selepas);
    }
    if (url.pathname === "/api/jualan/pakej" && req.method === "POST") {
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      const body = await readJson(req);
      const path = pakejPath(cab.laluan.data);
      const senarai = bacaPakej(path);
      if (typeof body?.padam === "string") {
        const ada = senarai.find((p) => p.id === body.padam);
        if (!ada) return sendJson(res, 404, { ralat: "Pakej tiada." });
        simpanPakej(path, senarai.filter((p) => p.id !== body.padam));
        catat("pakej", `Padam: ${ada.nama}`);
        return sendJson(res, 200, { pakej: bacaPakej(path) });
      }
      const kiriman = (body?.pakej ?? null) as { id?: unknown } | null;
      const id = typeof kiriman?.id === "string" && senarai.some((p) => p.id === kiriman.id) ? kiriman.id : undefined;
      const pakej = bersihPakej(kiriman, id);
      if (!pakej) return sendJson(res, 400, { ralat: "Isi nama dan harga pakej." });
      if (!id && senarai.length >= MAKS_PAKEJ) return sendJson(res, 400, { ralat: `Paling banyak ${MAKS_PAKEJ} pakej.` });
      simpanPakej(path, id ? senarai.map((p) => (p.id === id ? pakej : p)) : [...senarai, pakej]);
      catat("pakej", `${id ? "Ubah" : "Tambah"}: ${pakej.nama} RM${pakej.harga}${pakej.aktif ? "" : " (tutup)"}`);
      return sendJson(res, id ? 200 : 201, { pakej: bacaPakej(path) });
    }
    if (url.pathname === "/api/jualan/tetapan" && req.method === "POST") {
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      const body = await readJson(req);
      if (!body) return sendJson(res, 400, { ralat: "Data tidak sah." });
      const path = tetapanJualanPath(cab.laluan.data);
      const lama = bacaTetapanJualan(path);
      const baru = bersihTetapan({ ...body, laporanEmel: pemilik && typeof body.laporanEmel === "string" ? body.laporanEmel : lama.laporanEmel }, lama);
      simpanTetapanJualan(path, baru);
      catat("jualan", `Susulan bot ${baru.susulanAktif ? `hidup (${baru.susulanSelepasJam} jam)` : "tutup"}${pemilik && baru.laporanEmel !== lama.laporanEmel ? "; emel laporan ditukar" : ""}`);
      return sendJson(res, 200, pemilik ? baru : { ...baru, laporanEmel: baru.laporanEmel ? "(ditetapkan oleh pemilik)" : "" });
    }

    // ---------- Storan & database: the software owner only ----------
    if ((url.pathname === "/storan.html" || url.pathname.startsWith("/api/storan")) && !pemilik) {
      if (url.pathname.startsWith("/api/storan")) return sendJson(res, 403, { ralat: "Hanya pemilik boleh lihat storan." });
      res.writeHead(302, { ...SECURITY_HEADERS, Location: "./" }).end();
      return;
    }
    if (url.pathname === "/api/storan" && req.method === "GET") {
      const laporan = storanSekarang();
      storanCache = { masa: Date.now(), status: laporan.status };
      return sendJson(res, 200, laporan);
    }
    if (url.pathname === "/api/storan/arkib" && req.method === "POST") {
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      const body = await readJson(req);
      const bulan = Number(body?.bulan);
      if (![3, 6, 12].includes(bulan)) return sendJson(res, 400, { ralat: "Pilih 3, 6 atau 12 bulan." });
      const sasaran = String(body?.sasaran ?? "");
      const logCawangan = /^log:([a-z0-9-]{1,40})$/.exec(sasaran);
      const cabArkib = logCawangan ? cabFor(logCawangan[1]!) : null;
      const fail = sasaran === "aktiviti" ? aktivitiPath : cabArkib?.laluan.log;
      if (!fail) return sendJson(res, 400, { ralat: "Tiada data itu." });
      // Everything before the 1st of the month, `bulan` months ago, Malaysia time.
      const kini = new Date(Date.now() + 8 * 3_600_000);
      const sebelum = new Date(Date.UTC(kini.getUTCFullYear(), kini.getUTCMonth() - bulan, 1) - 8 * 3_600_000);
      try {
        const hasil = arkibkan(fail, join(dataDir, "arkib"), sebelum);
        // The chat log was shortened: read it afresh, from the start.
        if (logCawangan && hasil.dipindah) cabang.delete(logCawangan[1]!);
        storanCache = null;
        return sendJson(res, 200, { ...hasil, sebelum: sebelum.toISOString() });
      } catch (error) {
        console.error(`Archive failed: ${error instanceof Error ? error.message : error}`);
        return sendJson(res, 500, { ralat: "Tidak dapat mengarkibkan. Cuba lagi." });
      }
    }

    if (req.method !== "GET") {
      res.writeHead(405, SECURITY_HEADERS).end();
      return;
    }
    if (url.pathname === "/api/kadar" && req.method === "GET") return sendJson(res, 200, kadar);

    // ---------- Log mesej: every WhatsApp message in and out, and what became of it ----------
    if (url.pathname === "/api/log-mesej" && req.method === "GET") {
      const hari = Number(url.searchParams.get("hari") ?? 7);
      const bil = [1, 7, 30].includes(hari) ? hari : 7;
      const r = ringkasLogMesej(bacaLogMesej(logMesejPath), bil, cab.cawangan.id);
      const HAD = 3000;
      return sendJson(res, 200, { ...r, senarai: r.senarai.slice(0, HAD), terpotong: r.senarai.length > HAD, bilHari: bil });
    }

    // ---------- Jualan: leads, bookings, packages, follow-ups (owner and managers) ----------
    if (url.pathname === "/api/jualan" && req.method === "GET") {
      const hari = Number(url.searchParams.get("hari") ?? 30);
      const bil = [7, 30, 90].includes(hari) ? hari : 30;
      const tetapan = bacaTetapanJualan(tetapanJualanPath(cab.laluan.data));
      const r = ringkasJualan(cab.readLog(), bil);
      const susul = ringkasSusulan(bacaProspek(prospekPath(cab.laluan.data)), Date.now() - bil * 86_400_000, tetapan);
      return sendJson(res, 200, {
        ...r, prestasiPakej: r.pakej, pakej: bacaPakej(pakejPath(cab.laluan.data)), bilHari: bil, susul,
        // Who the weekly report goes to is the owner's to see and set.
        tetapan: pemilik ? tetapan : { ...tetapan, laporanEmel: tetapan.laporanEmel ? "(ditetapkan oleh pemilik)" : "" },
        bolehUbahEmel: pemilik, smtp: Boolean(process.env.SMTP_USER),
      });
    }
    // ---------- Who trained the bot: the software owner only ----------
    if ((url.pathname === "/aktiviti.html" || url.pathname === "/api/aktiviti") && !pemilik) {
      if (url.pathname === "/api/aktiviti") return sendJson(res, 403, { ralat: "Hanya pemilik boleh lihat aktiviti latihan." });
      res.writeHead(302, { ...SECURITY_HEADERS, Location: "./" }).end();
      return;
    }
    if (url.pathname === "/api/aktiviti" && req.method === "GET") {
      const hari = Number(url.searchParams.get("hari") ?? 30);
      const bil = [7, 30, 90, 365].includes(hari) ? hari : 30;
      const pilih = url.searchParams.get("tapis") ?? "semua";
      const cawangan = senaraiCawangan().find((c) => c.id === pilih)?.id ?? null;
      return sendJson(res, 200, {
        ...ringkasAktiviti(bacaAktiviti(aktivitiPath), bil, cawangan), bilHari: bil,
        cawanganSenarai: senaraiCawangan().map((c) => ({ id: c.id, nama: c.nama })), tapis: cawangan ?? "semua",
      });
    }

    // ---------- Monthly cost report: the software owner's claim ----------
    if ((url.pathname === "/laporan.html" || url.pathname === "/api/laporan") && !pemilik) {
      if (url.pathname === "/api/laporan") return sendJson(res, 403, { ralat: "Hanya pemilik boleh lihat laporan kos." });
      res.writeHead(302, { ...SECURITY_HEADERS, Location: "./" }).end();
      return;
    }
    if (url.pathname === "/api/laporan" && req.method === "GET") {
      const records = cab.readLog();
      const ada = bulanAda(records);
      const semasa = tarikhMalaysia(new Date()).slice(0, 7);
      const diminta = url.searchParams.get("bulan") ?? "";
      const bulan = /^\d{4}-\d{2}$/.test(diminta) ? diminta : (ada[0] ?? semasa);
      const caj = Number(url.searchParams.get("caj") ?? CAJ_LALAI);
      const peratus = Number.isFinite(caj) && caj >= 0 && caj <= 100 ? caj : CAJ_LALAI;
      const pelayan = Number(url.searchParams.get("server") ?? SERVER_LALAI);
      const serverRm = Number.isFinite(pelayan) && pelayan >= 0 && pelayan <= 100_000 ? pelayan : SERVER_LALAI;
      return sendJson(res, 200, {
        ...laporanBulan(records, bulan, kadar.myr, peratus, serverRm),
        bulanAda: ada.includes(semasa) ? ada : [semasa, ...ada],
        kadarInfo: kadar, olehNama: user.nama, dibuat: new Date().toISOString(), cawangan: cab.cawangan.nama,
      });
    }
    if (url.pathname === "/api/ejen" && req.method === "GET") {
      return sendJson(res, 200, { ejen: team.agents.map((a) => ({ id: a.id, nama: a.nama, peranan: a.peranan })) });
    }
    if (url.pathname === "/api/stats") {
      const param = url.searchParams.get("range") ?? "7d";
      const range: RangeKey = param in RANGES ? (param as RangeKey) : "7d";
      const stats = statsFor(cab, range);
      const flagged = stats.flagged.map((row) => ({ ...row, status: kes.get(row.conversationId) }));
      res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8" });
      const totals = pemilik ? stats.totals : { ...stats.totals, costUsd: null };
      res.end(JSON.stringify({ ...stats, totals, flagged, kadar, ralatSelesai: ralatSelesai(cab) }));
      return;
    }
    sendFile(res, url.pathname);
  });
}

/** A custom header and a JSON body: a form on another site cannot send these with the saved password. */
function fromDashboard(req: IncomingMessage): boolean {
  return req.headers["x-dashboard"] === "1" && String(req.headers["content-type"] ?? "").startsWith("application/json");
}

function sameText(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function sendFile(res: ServerResponse, pathname: string): void {
  const asset = STATIC_FILES[pathname];
  if (!asset) {
    res.writeHead(404, SECURITY_HEADERS).end("Tiada.");
    return;
  }
  res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": asset.type });
  if (pathname === "/privasi.html" && pasangLain()) {
    // Another clinic's install: the same policy with its own name, number and address (KLINIK_* in .env).
    const esc = (v: string | undefined, asal: string) => (v?.trim() || asal).slice(0, 200).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    res.end(readFileSync(new URL("privasi-umum.html", PUBLIC_DIR), "utf8")
      .replaceAll("__KLINIK__", esc(process.env.KLINIK_NAMA, "klinik ini"))
      .replaceAll("__TELEFON__", esc(process.env.KLINIK_TELEFON, "nombor WhatsApp klinik"))
      .replaceAll("__ALAMAT__", esc(process.env.KLINIK_ALAMAT, "")));
    return;
  }
  res.end(readFileSync(new URL(asset.file, PUBLIC_DIR)));
}

function isLoopback(host: string): boolean {
  return host === "localhost" || host === "::1" || (isIP(host) === 4 && host.startsWith("127."));
}

// Run as `npm run dashboard`, optionally with --log <file> and --agents <folder>.
if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      log: { type: "string", default: DEFAULT_LOG_PATH },
      agents: { type: "string", default: "agents" },
      data: { type: "string", default: "data" },
      otak: { type: "string", default: DEFAULT_OTAK_PATH },
    },
  });
  const host = process.env.HOST ?? "127.0.0.1";
  const port = Number(process.env.PORT ?? 3001);
  const password = process.env.DASHBOARD_PASSWORD || undefined;
  if (!isLoopback(host) && !password) {
    console.error(`Refusing to open the dashboard on ${host} without DASHBOARD_PASSWORD: the chat log holds patients' messages.`);
    process.exit(1);
  }
  // Suggestions need the Claude API key. Without it the brain still works: staff add lessons themselves.
  const client = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;
  const model = process.env.CLAUDE_MODEL || DEFAULT_MODEL;
  const team = loadAgentTeam(values.agents);
  const readGaya = kandunganReader(kandunganPaths("gaya", values.data));
  const faqOf = (l: Laluan) => readKandungan(l.faq).teks.trim();
  const suggest = client
    ? (l: Laluan) => suggestLessons({ client, model, faq: faqOf(l), otak: loadOtak(l.otak), records: readRecords(l.log) })
    : undefined;
  const latih = client
    ? (turns: unknown, l: Laluan) => askLatih({
      client, model, turns, faq: faqOf(l), gaya: readGaya(), rules: team.sharedRules,
      otak: buildOtakPrompt(loadOtak(l.otak)), records: readRecords(l.log),
    })
    : undefined;
  const analisa: Analisa | undefined = client
    ? (l, dari, hingga) => analisaChat({ client, model: process.env.ANALISIS_MODEL || model, faq: faqOf(l), records: readRecords(l.log), dari, hingga })
    : undefined;
  const inbox = process.env.INBOX_URL && process.env.INBOX_TOKEN ? { url: process.env.INBOX_URL, token: process.env.INBOX_TOKEN } : undefined;
  const server = createDashboardServer({ logPath: values.log, team, password, otakPath: values.otak, suggest, inbox, dataDir: values.data, latih,
    usersPath: `${values.data}/pengguna.json`, kesPath: `${values.data}/kes.json`,
    klinikos: process.env.KLINIKOS_ROSTER_TOKEN
      ? { url: process.env.KLINIKOS_URL || "https://klinikosjhr.app", token: process.env.KLINIKOS_ROSTER_TOKEN }
      : undefined,
    kadarFetch: fetch,
    analisa,
    bacaHargaAi: client ? (bahan, jenis) => bacaHargaAi(client, model, bahan, jenis) : undefined,
  });
  if (suggest) {
    // Once a week for each branch, by itself: checked every 6 hours, so a restart doesn't skip a week.
    const senarai = cawanganReader(`${values.data}/cawangan.json`);
    const weekly = async () => {
      for (const c of senarai()) {
        const l = laluan(c.id, values.data, ".", { log: values.log, otak: values.otak });
        const last = loadOtak(l.otak).cadanganTerakhir;
        if (last && Date.now() - Date.parse(last) < SUGGEST_EVERY_MS) continue;
        if (readRecords(l.log).length === 0) continue;
        await runSuggest(l.otak, () => suggest(l))
          .then((added) => console.log(`Otak (${c.nama}): ${added} new suggestion(s)`))
          .catch((error) => console.error(`Otak suggestions failed: ${error instanceof Error ? error.message : error}`));
      }
    };
    setTimeout(weekly, 60_000).unref();
    setInterval(weekly, 6 * 60 * 60 * 1000).unref();
  }
  if (analisa) {
    // The chat analysis, once a week for each branch with chats.
    const senarai = cawanganReader(`${values.data}/cawangan.json`);
    const mingguan = async () => {
      for (const c of senarai()) {
        const l = laluan(c.id, values.data, ".", { log: values.log, otak: values.otak });
        const akhir = loadAnalisis(`${l.data}/analisis.json`)[0]?.dibuat;
        if (akhir && Date.now() - Date.parse(akhir) < ANALISIS_SETIAP_MS) continue;
        if (readRecords(l.log).length === 0) continue;
        const { dari, hingga } = mingguLepas();
        await runAnalisis(l, analisa, dari, hingga)
          .then(() => console.log(`Analisis (${c.nama}): done`))
          .catch((error) => console.error(`Chat analysis failed: ${error instanceof Error ? error.message : error}`));
      }
    };
    setTimeout(mingguan, 90_000).unref();
    setInterval(mingguan, 6 * 60 * 60 * 1000).unref();
  }
  server.listen(port, host, () => {
    console.log(`Dashboard: http://${host.includes(":") ? `[${host}]` : host}:${port}  (log: ${values.log})`);
  });
}
