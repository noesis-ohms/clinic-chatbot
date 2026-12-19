import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// The checklist for chats that need staff: a case (one conversation) is ticked off when it is settled,
// with who did it, when, and an optional note.

export const DEFAULT_KES_PATH = "data/kes.json";

export interface KesStatus {
  selesai: boolean;
  oleh: string;
  masa: string;
  nota: string;
}

export class KesStore {
  private kes: Record<string, KesStatus> = {};
  private readonly path: string | null;

  constructor(path: string | null) {
    this.path = path;
    if (path && existsSync(path)) {
      try {
        this.kes = (JSON.parse(readFileSync(path, "utf8")) as { kes?: Record<string, KesStatus> }).kes ?? {};
      } catch {
        this.kes = {};
      }
    }
  }

  get(conversationId: string): KesStatus | null {
    return this.kes[conversationId] ?? null;
  }

  set(conversationId: string, selesai: boolean, oleh: string, nota: unknown, now = new Date()): void {
    this.kes[conversationId] = { selesai, oleh, masa: now.toISOString(), nota: typeof nota === "string" ? nota.trim().slice(0, 500) : "" };
    this.save();
  }

  private save(): void {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify({ kes: this.kes }), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}
