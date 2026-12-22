import nodemailer from "nodemailer";
import type { SebabStaf, Susulan } from "./bot.ts";

// E-mails the clinic when a WhatsApp chat needs staff: once when the case opens, and again when the patient
// gives a full name and e-mail. Like Fatih's e-mails, they carry no health details and no message text:
// only who to contact, the kind of case, and a link to the chat in Peti masuk.

export interface StaffCase {
  jenis: "baru" | "butiran";
  telefon: string;
  /** The patient's WhatsApp profile name, when Meta sent it. */
  namaWhatsApp?: string;
  sebab: SebabStaf | null;
  kecemasan: boolean;
  susulan?: Susulan | null;
  masa: Date;
}

const SEBAB_LABEL: Record<SebabStaf, string> = {
  temujanji: "Temujanji (tukar, batal atau masalah)",
  aduan: "Aduan",
  keputusan_ujian: "Keputusan ujian",
  bercakap_staf: "Mahu bercakap dengan staf",
  lain: "Lain-lain",
};

const timeFormat = new Intl.DateTimeFormat("ms-MY", {
  timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function formatPhone(phone: string): string {
  // A WhatsApp username's id (no number): staff answer in Peti masuk.
  if (!/^\d+$/.test(phone)) return "Pengguna username WhatsApp (tiada nombor)";
  return phone.startsWith("60") ? `+60 ${phone.slice(2, 4)}-${phone.slice(4, 7)} ${phone.slice(7)}` : `+${phone}`;
}

/** The e-mail's subject and plain text. `dashboardUrl` ends with a slash, e.g. https://host/dashboard/ */
export function staffEmail(kes: StaffCase, dashboardUrl?: string): { subject: string; text: string } {
  const phone = formatPhone(kes.telefon);
  const jenis = kes.kecemasan ? "KECEMASAN (bot sudah suruh hubungi 999)" : SEBAB_LABEL[kes.sebab ?? "lain"];
  const subject = kes.jenis === "butiran"
    ? `[Chatbot] Butiran susulan: ${kes.susulan?.nama ?? phone}`
    : kes.kecemasan ? `[Chatbot] KECEMASAN: ${phone}` : `[Chatbot] Tindakan baru: ${SEBAB_LABEL[kes.sebab ?? "lain"]} · ${phone}`;
  const lines = [
    kes.jenis === "butiran" ? "Pesakit telah memberi butiran untuk susulan." : "Ada pesakit WhatsApp yang perlukan tindakan staf.",
    "",
    `Jenis: ${jenis}`,
    `Telefon: ${phone}`,
    kes.namaWhatsApp ? `Nama di WhatsApp: ${kes.namaWhatsApp}` : null,
    `Nama penuh: ${kes.susulan?.nama ?? "(belum diberi)"}`,
    `Email: ${kes.susulan?.email ?? "(belum diberi)"}`,
    `Masa: ${timeFormat.format(kes.masa)}`,
    "",
    dashboardUrl ? `Baca dan balas chat: ${dashboardUrl}peti-masuk.html#${kes.telefon}` : "Baca dan balas chat di Peti masuk, dashboard chatbot.",
    "",
    "Email ini dihantar automatik oleh chatbot klinik. Isi chat tidak dimasukkan dalam email.",
  ];
  return { subject, text: lines.filter((line) => line !== null).join("\n") };
}

export interface SmtpOptions {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  to: string;
}

/** Sends through an SMTP account (for Gmail: smtp.gmail.com, port 465, and an app password). */
export function smtpMailer(options: SmtpOptions) {
  const transport = nodemailer.createTransport({
    host: options.host,
    port: options.port,
    secure: options.port === 465,
    auth: { user: options.user, pass: options.pass },
    connectionTimeout: 15_000,
  });
  return async (subject: string, text: string): Promise<void> => {
    await transport.sendMail({ from: options.from, to: options.to, subject, text });
  };
}
