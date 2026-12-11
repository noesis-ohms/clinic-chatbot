import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { isIP } from "node:net";
import { parseArgs } from "node:util";
import { loadAgentTeam, type AgentTeam } from "./agents.ts";
import { DEFAULT_LOG_PATH, readRecords } from "./log.ts";
import { computeStats, RANGES, type RangeKey } from "./stats.ts";

const PUBLIC_DIR = new URL("../public/", import.meta.url);
const STATIC_FILES: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/dashboard.css": { file: "dashboard.css", type: "text/css; charset=utf-8" },
  "/dashboard.js": { file: "dashboard.js", type: "text/javascript; charset=utf-8" },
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
}

export function createDashboardServer({ logPath, team, password }: DashboardOptions): Server {
  return createServer((req, res) => {
    if (password && !hasPassword(req.headers.authorization, password)) {
      res.writeHead(401, { ...SECURITY_HEADERS, "WWW-Authenticate": 'Basic realm="Dashboard chatbot", charset="UTF-8"' });
      res.end("Perlu kata laluan.");
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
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
    options: { log: { type: "string", default: DEFAULT_LOG_PATH }, agents: { type: "string", default: "agents" } },
  });
  const host = process.env.HOST ?? "127.0.0.1";
  const port = Number(process.env.PORT ?? 3001);
  const password = process.env.DASHBOARD_PASSWORD || undefined;
  if (!isLoopback(host) && !password) {
    console.error(`Refusing to open the dashboard on ${host} without DASHBOARD_PASSWORD: the chat log holds patients' messages.`);
    process.exit(1);
  }
  const server = createDashboardServer({ logPath: values.log, team: loadAgentTeam(values.agents), password });
  server.listen(port, host, () => {
    console.log(`Dashboard: http://${host.includes(":") ? `[${host}]` : host}:${port}  (log: ${values.log})`);
  });
}
