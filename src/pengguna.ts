import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// Dashboard accounts. Each person signs in with their own user name and password.
// Roles: masteradmin (everything, including accounts), manager (everything but accounts),
// staff (dashboard, Peti masuk and the staff action list; not Latih bot).
// Passwords are kept as scrypt hashes. A signed cookie holds the session; it stops working when the
// account is turned off or its password changes.

export const PERANAN = ["masteradmin", "manager", "staff"] as const;
export type Peranan = (typeof PERANAN)[number];
export const DEFAULT_USERS_PATH = "data/pengguna.json";
export const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
export const COOKIE = "klinik_sesi";

export interface Pengguna {
  username: string;
  nama: string;
  peranan: Peranan;
  hash: string;
  salt: string;
  /** Goes up when the password changes or the account is turned off: older sessions stop working. */
  versi: number;
  aktif: boolean;
  dibuat: string;
}

export type PenggunaAwam = Omit<Pengguna, "hash" | "salt" | "versi">;

export function awam({ hash: _h, salt: _s, versi: _v, ...rest }: Pengguna): PenggunaAwam {
  return rest;
}

/** Who may do what. */
export function boleh(peranan: Peranan, perkara: "latih" | "akaun"): boolean {
  if (perkara === "akaun") return peranan === "masteradmin";
  return peranan === "masteradmin" || peranan === "manager";
}

const USERNAME = /^[a-z0-9._-]{3,30}$/;

function hashPassword(password: string, salt = randomBytes(16).toString("hex")): { hash: string; salt: string } {
  return { hash: scryptSync(password, salt, 32).toString("hex"), salt };
}

export function checkPassword(password: string): string | null {
  if (password.length < 8) return "Kata laluan sekurang-kurangnya 8 aksara.";
  if (password.length > 200) return "Kata laluan terlalu panjang.";
  return null;
}

export class Akaun {
  private users: Pengguna[] = [];
  private readonly path: string | null;

  constructor(path: string | null) {
    this.path = path;
    if (path && existsSync(path)) {
      try {
        this.users = (JSON.parse(readFileSync(path, "utf8")) as { pengguna?: Pengguna[] }).pengguna ?? [];
      } catch (error) {
        throw new Error(`Accounts file unreadable (${path}): ${error instanceof Error ? error.message : error}`);
      }
    }
  }

  get kosong(): boolean {
    return this.users.length === 0;
  }

  list(): PenggunaAwam[] {
    return this.users.map(awam).sort((a, b) => PERANAN.indexOf(a.peranan) - PERANAN.indexOf(b.peranan) || a.nama.localeCompare(b.nama));
  }

  find(username: string): Pengguna | undefined {
    return this.users.find((u) => u.username === username);
  }

  /** Returns the account when the user name and password match an active account. */
  login(username: string, password: string): Pengguna | null {
    const user = this.find(username.trim().toLowerCase());
    // Hash even when there is no such user, so the answer takes as long either way.
    const { hash } = hashPassword(password, user?.salt ?? "0".repeat(32));
    if (!user || !user.aktif) return null;
    const a = Buffer.from(hash, "hex");
    const b = Buffer.from(user.hash, "hex");
    return a.length === b.length && timingSafeEqual(a, b) ? user : null;
  }

  add(input: { username: unknown; nama: unknown; peranan: unknown; password: unknown }): string | null {
    const username = String(input.username ?? "").trim().toLowerCase();
    const nama = String(input.nama ?? "").trim().replace(/\s+/g, " ");
    const password = String(input.password ?? "");
    if (!USERNAME.test(username)) return "Nama pengguna 3 hingga 30 aksara: huruf kecil, nombor, titik, sengkang.";
    if (this.find(username)) return "Nama pengguna sudah digunakan.";
    if (nama.length < 2 || nama.length > 80) return "Isi nama.";
    if (!(PERANAN as readonly unknown[]).includes(input.peranan)) return "Peranan tidak sah.";
    const weak = checkPassword(password);
    if (weak) return weak;
    this.users.push({
      username, nama, peranan: input.peranan as Peranan, ...hashPassword(password), versi: 1, aktif: true, dibuat: new Date().toISOString(),
    });
    this.save();
    return null;
  }

  /** Changes another account (masteradmin) or one's own name and password. */
  update(username: string, change: { nama?: unknown; peranan?: unknown; aktif?: unknown; password?: unknown }): string | null {
    const user = this.find(username);
    if (!user) return "Akaun tiada.";
    const next = { ...user };
    if (change.nama !== undefined) {
      const nama = String(change.nama).trim().replace(/\s+/g, " ");
      if (nama.length < 2 || nama.length > 80) return "Isi nama.";
      next.nama = nama;
    }
    if (change.peranan !== undefined) {
      if (!(PERANAN as readonly unknown[]).includes(change.peranan)) return "Peranan tidak sah.";
      next.peranan = change.peranan as Peranan;
    }
    if (change.aktif !== undefined) next.aktif = change.aktif === true;
    if (change.password !== undefined) {
      const weak = checkPassword(String(change.password));
      if (weak) return weak;
      Object.assign(next, hashPassword(String(change.password)));
    }
    // There must always be one active masteradmin, or nobody could manage accounts.
    const admins = this.users.filter((u) => u.username !== username && u.aktif && u.peranan === "masteradmin").length;
    if (!admins && (!next.aktif || next.peranan !== "masteradmin") && user.aktif && user.peranan === "masteradmin") {
      return "Mesti ada sekurang-kurangnya seorang master admin yang aktif.";
    }
    if (change.password !== undefined || next.aktif !== user.aktif || next.peranan !== user.peranan) next.versi = user.versi + 1;
    Object.assign(user, next);
    this.save();
    return null;
  }

  private save(): void {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify({ pengguna: this.users }, null, 1), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}

// ---------- Sessions ----------

/** The key that signs session cookies, kept in the data folder so sessions survive a restart. */
export function sessionSecret(path: string): Buffer {
  if (existsSync(path)) return Buffer.from(readFileSync(path, "utf8").trim(), "hex");
  mkdirSync(dirname(path), { recursive: true });
  const secret = randomBytes(32);
  writeFileSync(path, secret.toString("hex"), { mode: 0o600 });
  return secret;
}

function sign(secret: Buffer, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function makeSession(secret: Buffer, user: Pengguna, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ u: user.username, v: user.versi, e: now + SESSION_MS })).toString("base64url");
  return `${payload}.${sign(secret, payload)}`;
}

/** The signed-in account, or null when the cookie is missing, forged, expired or out of date. */
export function readSession(secret: Buffer, akaun: Akaun, cookieHeader: string | undefined, now = Date.now()): { user: Pengguna; renew: boolean } | null {
  const value = (cookieHeader ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  if (!value) return null;
  const [payload, mac] = value.split(".");
  if (!payload || !mac) return null;
  const expected = Buffer.from(sign(secret, payload));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  let data: { u?: unknown; v?: unknown; e?: unknown };
  try {
    data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof data.e !== "number" || data.e < now) return null;
  const user = akaun.find(String(data.u));
  if (!user || !user.aktif || user.versi !== data.v) return null;
  return { user, renew: data.e - now < SESSION_MS / 2 };
}

export function sessionCookie(value: string, secure: boolean): string {
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${secure ? "; Secure" : ""}`;
}

export function clearCookie(secure: boolean): string {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`;
}

/** Slows down password guessing: after 10 wrong tries from one address, wait 15 minutes. */
export class LoginLimiter {
  private readonly fails = new Map<string, { count: number; until: number }>();
  blocked(ip: string, now = Date.now()): boolean {
    const entry = this.fails.get(ip);
    return Boolean(entry && entry.count >= 10 && entry.until > now);
  }
  fail(ip: string, now = Date.now()): void {
    const entry = this.fails.get(ip);
    const fresh = !entry || entry.until < now;
    this.fails.set(ip, { count: fresh ? 1 : entry.count + 1, until: now + 15 * 60 * 1000 });
    if (this.fails.size > 10_000) this.fails.clear();
  }
  ok(ip: string): void {
    this.fails.delete(ip);
  }
}
