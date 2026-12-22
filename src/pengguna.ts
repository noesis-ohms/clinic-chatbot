import { createHash, createHmac, randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// Dashboard accounts. Each person signs in with their own user name and password.
// Roles: masteradmin (everything, including accounts), manager (everything but accounts),
// staff (dashboard, Peti masuk and the staff action list; not Latih bot).
// The owner (pemilik) is the first account. There may be several master admins, but only the owner
// can make or change a master admin, and nobody else can change the owner's account.
// New people join through an invite link: a master admin picks the role, the person fills in the rest.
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
  /** The software's owner: the first account. */
  pemilik?: boolean;
  /** Who invited them. */
  dijemputOleh?: string;
}

export type PenggunaAwam = Omit<Pengguna, "hash" | "salt" | "versi">;

export const JEMPUTAN_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_JEMPUTAN = 50;

/** An invite link. Only a hash of its token is kept, so the link can be shown once only. */
export interface Jemputan {
  id: string;
  hash: string;
  peranan: Peranan;
  nota: string;
  oleh: string;
  dibuat: string;
  tamat: string;
}

export type JemputanAwam = Omit<Jemputan, "hash">;

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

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
  // The first passwords anyone guessing tries.
  const p = password.toLowerCase();
  if (/^(.)\1+$/.test(p) || "01234567890123456789".includes(p) || "98765432109876543210".includes(p) || "abcdefghijklmnopqrstuvwxyz".includes(p) || "qwertyuiopasdfghjklzxcvbnm".includes(p)
    || /^(password|passw0rd|katalaluan|klinik|clinic|admin|welcome|iloveyou|sayang|malaysia|teratai|tropika|alfatih|chatyclinic)\d{0,6}[!@#.]?$/.test(p)) {
    return "Kata laluan ini terlalu mudah diteka. Pilih yang lain.";
  }
  return null;
}

export class Akaun {
  private users: Pengguna[] = [];
  private invites: Jemputan[] = [];
  private readonly path: string | null;

  constructor(path: string | null) {
    this.path = path;
    if (path && existsSync(path)) {
      try {
        const data = JSON.parse(readFileSync(path, "utf8")) as { pengguna?: Pengguna[]; jemputan?: Jemputan[] };
        this.users = data.pengguna ?? [];
        this.invites = data.jemputan ?? [];
      } catch (error) {
        throw new Error(`Accounts file unreadable (${path}): ${error instanceof Error ? error.message : error}`);
      }
    }
    // Accounts made before owners existed: the first master admin is the owner.
    if (this.users.length && !this.users.some((u) => u.pemilik)) {
      const first = this.users.filter((u) => u.peranan === "masteradmin").sort((a, b) => a.dibuat.localeCompare(b.dibuat))[0];
      if (first) {
        first.pemilik = true;
        this.save();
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

  /** Returns the account when the user name and password match an active account.
   *  The hash runs off the main thread, so guessing passwords does not slow the dashboard for everyone else. */
  async login(username: string, password: string): Promise<Pengguna | null> {
    const user = this.find(username.trim().toLowerCase());
    // Hash even when there is no such user, so the answer takes as long either way.
    const hash = await new Promise<Buffer>((resolve, reject) =>
      scrypt(password, user?.salt ?? "0".repeat(32), 32, (error, key) => (error ? reject(error) : resolve(key))));
    if (!user || !user.aktif) return null;
    const stored = Buffer.from(user.hash, "hex");
    return hash.length === stored.length && timingSafeEqual(hash, stored) ? user : null;
  }

  /** Adds an account. The very first one is the owner. */
  add(input: { username: unknown; nama: unknown; peranan: unknown; password: unknown }, dijemputOleh?: string): string | null {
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
      ...(this.users.length === 0 ? { pemilik: true } : {}), ...(dijemputOleh ? { dijemputOleh } : {}),
    });
    this.save();
    return null;
  }

  /** Changes an account. With `oleh` (a master admin changing someone), the owner rules apply. */
  update(username: string, change: { nama?: unknown; peranan?: unknown; aktif?: unknown; password?: unknown }, oleh?: Pengguna): string | null {
    const user = this.find(username);
    if (!user) return "Akaun tiada.";
    if (oleh) {
      if (user.pemilik) return "Akaun pemilik hanya boleh diubah oleh pemilik sendiri, di Profil.";
      if (!oleh.pemilik && (user.peranan === "masteradmin" || change.peranan === "masteradmin")) {
        return "Hanya pemilik boleh tambah atau ubah master admin.";
      }
    }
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
    // The owner always stays an active master admin, so someone can always manage accounts.
    if (user.pemilik && (!next.aktif || next.peranan !== "masteradmin")) return "Pemilik sentiasa master admin yang aktif.";
    if (change.password !== undefined || next.aktif !== user.aktif || next.peranan !== user.peranan) next.versi = user.versi + 1;
    Object.assign(user, next);
    this.save();
    return null;
  }

  // ---------- Invite links ----------

  /** Pending invites, newest first. Expired ones are dropped. */
  jemputan(now = Date.now()): JemputanAwam[] {
    this.prune(now);
    return this.invites.map(({ hash: _h, ...rest }) => rest).reverse();
  }

  /** Makes an invite for a role. Returns the token, which goes in the link and is not kept. */
  jemput(peranan: unknown, nota: unknown, oleh: Pengguna, now = Date.now()): { token: string; jemputan: JemputanAwam } | string {
    if (!(PERANAN as readonly unknown[]).includes(peranan)) return "Pilih peranan.";
    if (peranan === "masteradmin" && !oleh.pemilik) return "Hanya pemilik boleh jemput master admin.";
    this.prune(now);
    if (this.invites.length >= MAX_JEMPUTAN) return "Terlalu banyak jemputan belum digunakan. Batalkan yang lama dahulu.";
    const token = randomBytes(24).toString("base64url");
    const invite: Jemputan = {
      id: randomBytes(6).toString("hex"), hash: tokenHash(token), peranan: peranan as Peranan,
      nota: String(nota ?? "").trim().replace(/\s+/g, " ").slice(0, 80), oleh: oleh.nama,
      dibuat: new Date(now).toISOString(), tamat: new Date(now + JEMPUTAN_MS).toISOString(),
    };
    this.invites.push(invite);
    this.save();
    const { hash: _h, ...awamInvite } = invite;
    return { token, jemputan: awamInvite };
  }

  /** The invite behind a link, while it is still valid. */
  semakJemputan(token: string, now = Date.now()): JemputanAwam | null {
    const hash = tokenHash(token);
    const invite = this.invites.find((i) => i.hash === hash && Date.parse(i.tamat) > now);
    if (!invite) return null;
    const { hash: _h, ...rest } = invite;
    return rest;
  }

  /** Uses an invite: makes the account with the invite's role, and the link stops working. */
  terimaJemputan(token: string, input: { username: unknown; nama: unknown; password: unknown }, now = Date.now()): Pengguna | string {
    const invite = this.semakJemputan(token, now);
    if (!invite) return "Pautan ini tidak sah atau sudah tamat. Minta pautan baru.";
    const error = this.add({ ...input, peranan: invite.peranan }, invite.oleh);
    if (error) return error;
    this.invites = this.invites.filter((i) => i.id !== invite.id);
    this.save();
    return this.find(String(input.username).trim().toLowerCase())!;
  }

  batalJemputan(id: string): boolean {
    const before = this.invites.length;
    this.invites = this.invites.filter((i) => i.id !== id);
    if (this.invites.length === before) return false;
    this.save();
    return true;
  }

  private prune(now: number): void {
    const before = this.invites.length;
    this.invites = this.invites.filter((i) => Date.parse(i.tamat) > now);
    if (this.invites.length !== before) this.save();
  }

  private save(): void {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify({ pengguna: this.users, jemputan: this.invites }, null, 1), { mode: 0o600 });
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
