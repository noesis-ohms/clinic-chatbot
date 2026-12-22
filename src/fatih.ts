import type { BookingContext, Tempahan } from "./bot.ts";

// Appointment requests go to the clinic system Fatih (fatihclinic.app): POST /webhooks/chatbot/appointments.
// Fatih matches the patient by their WhatsApp number, saves a "requested" appointment and emails the staff
// and the doctor in charge. Staff confirm the day and time in Fatih.

/** What Fatih did with a request. "error": Fatih could not be reached or refused it. */
/** no_phone: the patient uses a WhatsApp username, so the clinic has no number to book under; staff follow up in the chat. */
export type BookingStatus = "requested" | "already_waiting" | "staff_followup" | "duplicate" | "invalid" | "error" | "no_phone";

const TIME_ZONE = "Asia/Kuala_Lumpur";

export interface FatihOptions {
  /** e.g. https://fatihclinic.app */
  baseUrl: string;
  token: string;
  branchId: number;
}

/** Sends a confirmed request to Fatih. Never throws: a failure comes back as "error" or "invalid". */
export function fatihBooker({ baseUrl, token, branchId }: FatihOptions) {
  const url = `${baseUrl.replace(/\/+$/, "")}/webhooks/chatbot/appointments`;
  return async (from: string, messageId: string, t: Tempahan): Promise<BookingStatus> => {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          message_id: messageId, phone: from, branch_id: branchId, date: t.tarikh,
          time: t.masa, name: t.nama, reason: t.sebab, doctor: t.doktor,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 422) return "invalid";
      if (!response.ok) {
        console.error(`Fatih booking failed (${response.status})`);
        return "error";
      }
      const body = (await response.json()) as { status?: unknown };
      const known: BookingStatus[] = ["requested", "already_waiting", "staff_followup", "duplicate"];
      return known.includes(body.status as BookingStatus) ? (body.status as BookingStatus) : "error";
    } catch (error) {
      console.error(`Fatih booking failed: ${error instanceof Error ? error.message : error}`);
      return "error";
    }
  };
}

/** Today in Malaysia, in words and as YYYY-MM-DD, for the bot to turn "Isnin depan" into a date. */
export function bookingContext(now: Date = new Date()): BookingContext {
  const words = new Intl.DateTimeFormat("ms-MY", { timeZone: TIME_ZONE, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(now);
  return { today: `${words} (${isoDate(now)})` };
}

/** YYYY-MM-DD in Malaysia. */
export function isoDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** "2026-12-21" → "Isnin, 21 Disember 2026". */
export function dayLabel(tarikh: string): string {
  const [y, m, d] = tarikh.split("-").map(Number);
  return new Intl.DateTimeFormat("ms-MY", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" })
    .format(new Date(Date.UTC(y!, m! - 1, d!)));
}

/** The date must be from tomorrow, in Malaysia, and within a year (Fatih checks the same). */
export function validBookingDate(tarikh: string, now: Date = new Date()): boolean {
  const [y, m, d] = tarikh.split("-").map(Number);
  const day = new Date(Date.UTC(y!, m! - 1, d!));
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== tarikh) return false; // e.g. 30 February
  const today = isoDate(now);
  const yearAhead = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`;
  return tarikh > today && tarikh < yearAhead;
}

const CLINIC_CONTACT = "WhatsApp 012-600 9784";

/** The message the patient gets once the request has gone to the clinic (or not). At most 20 words. */
export function bookingReply(status: BookingStatus, t: Tempahan): string {
  const when = `${dayLabel(t.tarikh)}${t.masa ? `, ${t.masa}` : ""}`;
  switch (status) {
    case "requested":
    case "duplicate":
      return `Okay, permintaan untuk ${when} dah dihantar. Staf akan sahkan slot dan maklumkan anda.`;
    case "staff_followup":
      return `Okay, permintaan untuk ${when} dah dihantar. Staf akan call nombor ini untuk sahkan.`;
    case "no_phone":
      return `Okay, permintaan untuk ${when} dah diterima. Staf akan sahkan slot dengan anda di WhatsApp ini.`;
    case "already_waiting":
      return `Hmm, anda dah ada satu permintaan yang menunggu pengesahan. Nak tukar tarikh? ${CLINIC_CONTACT}.`;
    case "invalid":
      return "Hmm, tarikh tu tak boleh ditempah. Pilih tarikh dari esok hingga setahun lagi ya.";
    case "error":
      return `Maaf, sistem tempahan tak dapat dihubungi. Sila ${CLINIC_CONTACT} atau klinikalfatihjohor.com/booking.html`;
  }
}

/** Fatih's news about a WhatsApp request: staff confirmed ("booked") or declined it. */
export interface AppointmentUpdate {
  appointmentId: number;
  status: "booked" | "declined";
  /** WhatsApp number, digits only. */
  phone: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM or null */
  time: string | null;
  branch: string | null;
  branchPhone: string | null;
  /** Fatih's branch number, when it sends one: picks the WhatsApp number the news goes out from. */
  branchId?: number;
}

/** Reads Fatih's update body, or null when it is not one. */
export function readAppointmentUpdate(body: unknown): AppointmentUpdate | null {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== "object") return null;
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  if (b.status !== "booked" && b.status !== "declined") return null;
  if (typeof b.appointment_id !== "number" || typeof b.phone !== "string" || !/^\d{7,15}$/.test(b.phone)) return null;
  if (typeof b.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(b.date)) return null;
  const time = typeof b.time === "string" && /^\d{2}:\d{2}$/.test(b.time) ? b.time : null;
  return { appointmentId: b.appointment_id, status: b.status, phone: b.phone, date: b.date, time, branch: text(b.branch), branchPhone: text(b.branch_phone),
    ...(typeof b.branch_id === "number" ? { branchId: b.branch_id } : {}) };
}

/** The WhatsApp message for an update (at most 20 words), and a short form for the approved template's second field. */
export function appointmentUpdateText(u: AppointmentUpdate): { text: string; short: string } {
  const when = `${dayLabel(u.date)}${u.time ? `, jam ${u.time}` : ""}`;
  const branch = u.branch ?? "klinik";
  if (u.status === "booked") {
    return {
      text: `Temujanji anda di ${branch} disahkan: ${when}.${u.branchPhone ? ` Tak dapat datang? Maklumkan ${u.branchPhone}.` : ""}`,
      short: `temujanji disahkan pada ${when}`,
    };
  }
  return {
    text: `Maaf, ${branch} tak dapat penuhi tarikh ${dayLabel(u.date)}. Balas sini untuk pilih tarikh lain ya.`,
    short: `tarikh ${dayLabel(u.date)} tidak dapat dipenuhi, sila pilih tarikh lain`,
  };
}
