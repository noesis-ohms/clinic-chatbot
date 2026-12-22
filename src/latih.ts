import type { MessagesClient } from "./bot.ts";
import { applyEdit, type Kandungan } from "./kandungan.ts";
import type { ChatRecord } from "./log.ts";

// "Latih bot": staff chat with Claude about how to improve the WhatsApp bot.
// Claude sees the FAQ, the reply style, the locked safety rules, the approved lessons and last week's chats,
// answers in plain Malay and may propose find-and-replace changes to the FAQ or the reply style.
// Nothing changes until staff press "Guna" on a proposal.

export interface LatihTurn {
  role: "user" | "assistant";
  text: string;
}

export interface Cadangan {
  fail: Kandungan;
  cari: string;
  ganti: string;
  sebab: string;
  /** False when the text to find no longer matches the file exactly once. */
  boleh: boolean;
}

export interface LatihReply {
  balasan: string;
  cadangan: Cadangan[];
}

const MAX_TURNS = 20;
const MAX_TURN_TEXT = 6000;
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

const SCHEMA = {
  type: "object",
  properties: {
    balasan: { type: "string" },
    cadangan: {
      type: "array",
      items: {
        type: "object",
        properties: {
          fail: { type: "string", enum: ["faq", "gaya"] },
          cari: { type: "string" },
          ganti: { type: "string" },
          sebab: { type: "string" },
        },
        required: ["fail", "cari", "ganti", "sebab"],
        additionalProperties: false,
      },
    },
  },
  required: ["balasan", "cadangan"],
  additionalProperties: false,
};

const RULES = `Anda pembantu yang membantu staf sebuah klinik di Malaysia memperbaiki chatbot WhatsApp klinik mereka. Staf bukan orang teknikal: jawab dalam bahasa Melayu yang mudah, ringkas dan terus ke inti. Gunakan poin pendek jika ada beberapa perkara.

Apa yang anda ada (dalam konteks di bawah):
- faq: FAQ klinik, satu-satunya sumber fakta bot (waktu, harga, doktor, alamat dan lain-lain). Boleh diubah.
- gaya: panduan gaya balasan bot (panjang, nada, bentuk). Boleh diubah.
- peraturan_keselamatan: peraturan tetap bot (soalan perubatan, kecemasan, privasi). TIDAK boleh diubah dari sini.
- pelajaran: pelajaran yang staf sudah luluskan di menu Otak.
- chat_minggu_lalu: mesej pesakit 7 hari lalu dengan balasan bot, dengan tanda [tiada dalam FAQ], [perlu staf], [kecemasan].

Cara membantu:
- Bila ditanya cara memperbaiki bot, rujuk chat sebenar: sebut corak yang anda nampak (contohnya soalan yang bot tak dapat jawab, balasan terlalu panjang) dan cadangkan pembaikan.
- Jika perlu ubah faq atau gaya, isi "cadangan". Setiap cadangan ialah cari-dan-ganti: "cari" disalin TEPAT daripada fail semasa (termasuk jarak dan baris baru), cukup panjang supaya muncul sekali sahaja, dan "ganti" ialah teks baharunya. Untuk menambah bahagian baru di hujung fail, biarkan "cari" kosong. Pastikan format sama dengan fail (tajuk "##" dan poin "- " dalam faq).
- Jangan reka fakta klinik (harga, waktu, nama doktor, panel, alamat). Jika staf belum beri faktanya, tanya dahulu dan jangan buat cadangan untuknya.
- Jangan cadangkan nasihat perubatan, diagnosis, ubat atau dos dalam faq atau gaya, dan jangan cadangkan apa-apa yang melemahkan peraturan keselamatan. Jika staf minta begitu, terangkan dengan baik kenapa tidak boleh.
- Jangan masukkan maklumat peribadi pesakit (nama, nombor telefon, IC) ke dalam faq atau gaya.
- Paling banyak 5 cadangan setiap jawapan. Dalam "balasan", terangkan apa yang anda cadangkan dalam satu dua ayat; staf akan nampak setiap cadangan dengan butang Guna.
- Jika tiada perubahan diperlukan, "cadangan" ialah senarai kosong.`;

function chatLines(records: ChatRecord[], now: number): string {
  const recent = records.filter((r) => !r.error && now - Date.parse(r.ts) < RECENT_MS).slice(-150);
  if (!recent.length) return "(tiada chat dalam 7 hari lalu)";
  return recent.map((r) => {
    const tags = [r.kecemasan && "[kecemasan]", r.maklumatTiada && "[tiada dalam FAQ]", r.perluStaf && "[perlu staf]"].filter(Boolean).join(" ");
    return `${tags ? `${tags} ` : ""}Pesakit: ${r.question.slice(0, 300)}\nBot: ${r.reply.slice(0, 300)}`;
  }).join("\n---\n");
}

/** Staff's chat so far, cut to the last turns, starting with staff and alternating. */
function cleanTurns(turns: unknown): LatihTurn[] {
  const list = Array.isArray(turns) ? turns : [];
  const result: LatihTurn[] = [];
  for (const raw of list.slice(-MAX_TURNS)) {
    const turn = raw as { role?: unknown; text?: unknown };
    if ((turn.role !== "user" && turn.role !== "assistant") || typeof turn.text !== "string" || !turn.text.trim()) continue;
    const text = turn.text.trim().slice(0, MAX_TURN_TEXT);
    if (!result.length && turn.role !== "user") continue;
    const last = result.at(-1);
    if (last && last.role === turn.role) last.text += `\n\n${text}`;
    else result.push({ role: turn.role, text });
  }
  return result;
}

export async function askLatih(opts: {
  client: MessagesClient;
  model: string;
  turns: unknown;
  faq: string;
  gaya: string;
  rules: string;
  otak: string;
  records: ChatRecord[];
  now?: number;
}): Promise<LatihReply> {
  const turns = cleanTurns(opts.turns);
  if (!turns.length || turns.at(-1)!.role !== "user") throw new Error("Tulis soalan dahulu.");
  const context = `<faq>\n${opts.faq}\n</faq>\n\n<gaya>\n${opts.gaya}\n</gaya>\n\n<peraturan_keselamatan>\n${opts.rules}\n</peraturan_keselamatan>\n\n<pelajaran>\n${opts.otak || "(tiada)"}\n</pelajaran>\n\n<chat_minggu_lalu>\n${chatLines(opts.records, opts.now ?? Date.now())}\n</chat_minggu_lalu>`;
  const response = (await opts.client.beta.messages.create({
    model: opts.model,
    max_tokens: 16000,
    stream: false,
    output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
    system: [
      { type: "text", text: RULES },
      { type: "text", text: context, cache_control: { type: "ephemeral" } },
    ],
    messages: turns.map((t) => ({ role: t.role, content: t.text })),
  })) as { stop_reason: string | null; content: { type: string; text?: string }[] };

  if (response.stop_reason === "refusal") return { balasan: "Maaf, saya tidak dapat membantu dengan permintaan itu.", cadangan: [] };
  if (response.stop_reason === "max_tokens") return { balasan: "Jawapan terlalu panjang. Cuba minta satu perubahan pada satu masa.", cadangan: [] };
  const text = response.content.flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join("");
  let parsed: { balasan?: unknown; cadangan?: unknown };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    return { balasan: "Maaf, jawapan tidak dapat dibaca. Cuba lagi.", cadangan: [] };
  }
  const files: Record<Kandungan, string> = { faq: opts.faq, gaya: opts.gaya };
  const cadangan = (Array.isArray(parsed.cadangan) ? parsed.cadangan : []).slice(0, 5).flatMap((raw): Cadangan[] => {
    const c = raw as { fail?: unknown; cari?: unknown; ganti?: unknown; sebab?: unknown };
    if ((c.fail !== "faq" && c.fail !== "gaya") || typeof c.cari !== "string" || typeof c.ganti !== "string") return [];
    const sebab = typeof c.sebab === "string" ? c.sebab : "";
    return [{ fail: c.fail, cari: c.cari, ganti: c.ganti, sebab, boleh: "teks" in applyEdit(files[c.fail], { cari: c.cari, ganti: c.ganti }) }];
  });
  return { balasan: typeof parsed.balasan === "string" && parsed.balasan.trim() ? parsed.balasan.trim() : "Okay.", cadangan };
}
