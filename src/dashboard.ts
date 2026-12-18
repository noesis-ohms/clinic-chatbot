import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { loadAgentTeam, type AgentTeam } from "./agents.ts";
import { DEFAULT_MODEL } from "./bot.ts";
import { loadFaq } from "./faq.ts";
import { DEFAULT_LOG_PATH, readRecords } from "./log.ts";
import { addSuggestions, DEFAULT_OTAK_PATH, loadOtak, newItem, removeItem, saveOtak, SUGGEST_EVERY_MS, suggestLessons, updateItem, type OtakItem } from "./otak.ts";
import { computeStats, RANGES, type RangeKey } from "./stats.ts";

const PUBLIC_DIR = new URL("../public/", import.meta.url);
const STATIC_FILES: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/dashboard.css": { file: "dashboard.css", type: "text/css; charset=utf-8" },
  "/dashboard.js": { file: "dashboard.js", type: "text/javascript; charset=utf-8" },
  "/peti-masuk.html": { file: "peti-masuk.html", type: "text/html; charset=utf-8" },
  "/inbox.css": { file: "inbox.css", type: "text/css; charset=utf-8" },
  "/inbox.js": { file: "inbox.js", type: "text/javascript; charset=utf-8" },
};
const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'",
};

export interface DashboardOptions {
  logPath: string;
  team: AgentTeam;
  /** When set, the browser must sign in with this password (any user name). */
  password?: string;
  /** The bot's brain (src/otak.ts). */
  otakPath?: string;
  /** Asks Claude for new lessons from recent chats. Missing when no Claude API key is set. */
  suggest?: () => Promise<OtakItem[]>;
  /** The WhatsApp service's inbox API (src/inbox.ts). Without it the inbox page says it is off. */
  inbox?: { url: string; token: string };
}

/** Passes an inbox request on to the WhatsApp service, which holds the chats and the WhatsApp key. */
async function forwardInbox(res: ServerResponse, inbox: DashboardOptions["inbox"], path: string, body?: unknown): Promise<void> {
  if (!inbox) return sendJson(res, 503, { ralat: "Peti masuk belum aktif: bot WhatsApp perlu berjalan dengan INBOX_TOKEN." });
  try {
    const response = await fetch(`${inbox.url.replace(/\/$/, "")}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${inbox.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    sendJson(res, response.status, await response.json().catch(() => ({ ralat: "Jawapan tidak sah." })));
  } catch {
    sendJson(res, 502, { ralat: "Tidak dapat menghubungi bot WhatsApp. Pastikan ia berjalan." });
  }
}

const MAX_BODY = 64 * 1024;
const STATUS_ORDER = { cadangan: 0, lulus: 1, tolak: 2 } as const;

function sendJson(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) return null;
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

export function createDashboardServer({ logPath, team, password, otakPath = DEFAULT_OTAK_PATH, suggest, inbox }: DashboardOptions): Server {
  let suggesting = false;
  return createServer(async (req, res) => {
    if (password && !hasPassword(req.headers.authorization, password)) {
      res.writeHead(401, { ...SECURITY_HEADERS, "WWW-Authenticate": 'Basic realm="Dashboard chatbot", charset="UTF-8"' });
      res.end("Perlu kata laluan.");
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/api/inbox" && req.method === "GET") return forwardInbox(res, inbox, "/chats");
    const inboxMatch = /^\/api\/inbox\/(\d{6,20})(?:\/(hantar|ambil|baca))?$/.exec(url.pathname);
    if (inboxMatch && !inboxMatch[2] && req.method === "GET") return forwardInbox(res, inbox, `/chats/${inboxMatch[1]}`);
    if (inboxMatch?.[2] && req.method === "POST") {
      if (!fromDashboard(req)) return sendJson(res, 403, { ralat: "Ditolak." });
      const body = await readJson(req);
      if (!body) return sendJson(res, 400, { ralat: "Data tidak sah." });
      return forwardInbox(res, inbox, `/chats/${inboxMatch[1]}/${inboxMatch[2]}`, body);
    }
    if (url.pathname === "/api/otak" && req.method === "GET") {
      const otak = loadOtak(otakPath);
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
          sendJson(res, 200, { tambah: await runSuggest(otakPath, suggest) });
        } catch (error) {
          console.error(`Otak suggestions failed: ${error instanceof Error ? error.message : error}`);
          sendJson(res, 502, { ralat: "Gagal mendapatkan cadangan daripada Claude. Cuba lagi nanti." });
        } finally {
          suggesting = false;
        }
        return;
      }
      const otak = loadOtak(otakPath);
      if (url.pathname === "/api/otak") {
        const item = newItem(body as { jenis: unknown }, "staf");
        if (!item) return sendJson(res, 400, { ralat: "Isi soalan dan jawapan." });
        if (!item.jawapan) return sendJson(res, 400, { ralat: "Isi jawapan." });
        otak.items.push(item);
        saveOtak(otakPath, otak);
        return sendJson(res, 201, item);
      }
      const match = /^\/api\/otak\/([0-9a-f-]{36})(\/padam)?$/.exec(url.pathname);
      if (!match) return sendJson(res, 404, { ralat: "Tiada." });
      if (match[2]) {
        if (!removeItem(otak, match[1]!)) return sendJson(res, 404, { ralat: "Tiada." });
        saveOtak(otakPath, otak);
        return sendJson(res, 200, { ok: true });
      }
      const error = updateItem(otak, match[1]!, body);
      if (error) return sendJson(res, error === "Tiada." ? 404 : 400, { ralat: error });
      saveOtak(otakPath, otak);
      return sendJson(res, 200, otak.items.find((i) => i.id === match[1]));
    }
    if (req.method !== "GET") {
      res.writeHead(405, SECURITY_HEADERS).end();
      return;
    }
    if (url.pathname === "/api/stats") {
      const param = url.searchParams.get("range") ?? "7d";
      const range: RangeKey = param in RANGES ? (param as RangeKey) : "7d";
      const stats = computeStats(readRecords(logPath), team.agents, range);
      res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(stats));
      return;
    }
    const asset = STATIC_FILES[url.pathname];
    if (!asset) {
      res.writeHead(404, SECURITY_HEADERS).end("Tiada.");
      return;
    }
    res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": asset.type });
    res.end(readFileSync(new URL(asset.file, PUBLIC_DIR)));
  });
}

/** A custom header and a JSON body: a form on another site cannot send these with the saved password. */
function fromDashboard(req: IncomingMessage): boolean {
  return req.headers["x-dashboard"] === "1" && String(req.headers["content-type"] ?? "").startsWith("application/json");
}

function hasPassword(header: string | undefined, password: string): boolean {
  const match = /^Basic (.+)$/i.exec(header ?? "");
  if (!match) return false;
  const decoded = Buffer.from(match[1]!, "base64").toString("utf8");
  const given = Buffer.from(decoded.slice(decoded.indexOf(":") + 1));
  const expected = Buffer.from(password);
  return given.length === expected.length && timingSafeEqual(given, expected);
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
      faq: { type: "string", default: "faq.md" },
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
  const suggest = client
    ? () => suggestLessons({ client, model, faq: loadFaq(values.faq), otak: loadOtak(values.otak), records: readRecords(values.log) })
    : undefined;
  const inbox = process.env.INBOX_URL && process.env.INBOX_TOKEN ? { url: process.env.INBOX_URL, token: process.env.INBOX_TOKEN } : undefined;
  const server = createDashboardServer({ logPath: values.log, team: loadAgentTeam(values.agents), password, otakPath: values.otak, suggest, inbox });
  if (suggest) {
    // Once a week, by itself: checked every 6 hours, so a restart doesn't skip a week.
    const weekly = () => {
      const last = loadOtak(values.otak).cadanganTerakhir;
      if (last && Date.now() - Date.parse(last) < SUGGEST_EVERY_MS) return;
      runSuggest(values.otak, suggest)
        .then((added) => console.log(`Otak: ${added} new suggestion(s)`))
        .catch((error) => console.error(`Otak suggestions failed: ${error instanceof Error ? error.message : error}`));
    };
    setTimeout(weekly, 60_000).unref();
    setInterval(weekly, 6 * 60 * 60 * 1000).unref();
  }
  server.listen(port, host, () => {
    console.log(`Dashboard: http://${host.includes(":") ? `[${host}]` : host}:${port}  (log: ${values.log})`);
  });
}
